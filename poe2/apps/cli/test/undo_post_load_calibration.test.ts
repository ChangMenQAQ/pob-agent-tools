// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { httpPostRpc, startDaemonServer } from "@pob4agents/pob2-cli";
import { SummaryOutputSchema } from "@pob4agents/schema";

const INPUT_UNCALIBRATED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" mainSocketGroup="1" className="Mercenary" ascendClassName="Gemling Legionnaire"/>
  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="9" ascendClassId="2" nodes="50859"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config><ConfigSet id="1"><Input name="customMods" string=""/></ConfigSet></Config>
</PathOfBuilding2>`;

interface MockLuaState {
  mainSocketGroup: number;
  level: number;
}

function renderStateXml(state: MockLuaState): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="${state.level}" targetVersion="0_1" mainSocketGroup="${state.mainSocketGroup}" className="Mercenary" ascendClassName="Gemling Legionnaire"/>
  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="9" ascendClassId="2" nodes="50859"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config><ConfigSet id="1"><Input name="customMods" string=""/></ConfigSet></Config>
</PathOfBuilding2>`;
}

function parseStateFromCode(code: string, fallback: MockLuaState): MockLuaState {
  try {
    const xml = shareCodeToXml(code);
    const grp = /\bmainSocketGroup="(\d+)"/.exec(xml)?.[1];
    const lvl = /\blevel="(\d+)"/.exec(xml)?.[1];
    return {
      mainSocketGroup: grp !== undefined ? Number.parseInt(grp, 10) : fallback.mainSocketGroup,
      level: lvl !== undefined ? Number.parseInt(lvl, 10) : fallback.level,
    };
  } catch {
    return { ...fallback };
  }
}

function computeMockDps(state: MockLuaState): number {
  if (state.mainSocketGroup !== 7) {
    return 0;
  }
  return state.level === 90 ? 9843.18 : 8569.81;
}

function handleMockRpc(
  method: string,
  params: Readonly<Record<string, unknown>>,
  state: MockLuaState,
): Record<string, unknown> {
  switch (method) {
    case "version":
      return {
        pobVersion: "0.15.0-test",
        bridge: "2.0.0",
        caps: { deepAuditProbe: true },
      };
    case "import_code": {
      if (typeof params.code === "string") {
        const parsed = parseStateFromCode(params.code, state);
        state.mainSocketGroup = parsed.mainSocketGroup;
        state.level = parsed.level;
      }
      return { ok: true };
    }
    case "export_code":
      return { code: xmlToShareCode(renderStateXml(state)) };
    case "save_xml":
      return { xml: renderStateXml(state) };
    case "select_best_main_skill": {
      if (state.mainSocketGroup === 1) {
        if (params.apply !== false) {
          state.mainSocketGroup = 7;
        }
        return {
          changed: true,
          applied: params.apply !== false,
          beforeGroup: 1,
          afterGroup: 7,
          beforeStatSet: 1,
          afterStatSet: 1,
          skillName: "Glacial Bolt",
          statSetLabel: "Glacial Bolt",
          beforeDps: 0,
          afterDps: 9843.18,
        };
      }
      return { changed: false, applied: false };
    }
    case "get_build_info":
      return {
        level: state.level,
        classId: 9,
        className: "Mercenary",
        ascendClassName: "Gemling Legionnaire",
        treeVersion: "0_5",
        mainSocketGroup: state.mainSocketGroup,
      };
    case "get_tree_state":
      return { allocatedNodes: [50859], treeVersion: "0_5" };
    case "get_weapon_set_state":
      return { useSecondWeaponSet: false, skillWeaponSets: [] };
    case "list_skills":
      return {
        mainSocketGroup: state.mainSocketGroup,
        groups: [
          { index: 1, label: "Utility Aura", enabled: true, gems: [] },
          { index: 7, label: "Glacial Bolt", enabled: true, gems: [] },
        ],
      };
    case "list_items":
      return { slots: [], items: [] };
    case "get_notes":
      return { text: "" };
    case "set_build_field":
      if (params.field === "level" && typeof params.value === "number") {
        state.level = params.value;
      }
      return { ok: true, changed: true };
    case "get_stats": {
      const dps = computeMockDps(state);
      return {
        stats: {
          CombinedDPS: dps,
          FullDPS: 0,
          TotalEHP: 6550.47,
          Life: 2555,
          Spirit: 200,
          SpiritUnreserved: 14,
          FireResist: 75,
          ColdResist: 75,
          LightningResist: 75,
          ChaosResist: 0,
        },
      };
    }
    default:
      return { ok: true };
  }
}

function createCalibrationMockFactory(runtimeDir: string): BridgeClientFactory {
  return (slotName) => {
    const spawner: BridgeChildSpawner = () => {
      const state: MockLuaState = { mainSocketGroup: 1, level: 90 };
      const emitter = new EventEmitter();
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const decoder = new StringDecoder("utf8");
      let buf = "";
      let killed = false;
      let exitCode: number | null = null;

      stdin.on("data", (chunk: Buffer | string) => {
        buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line.length > 0) {
            const parsed: unknown = JSON.parse(line);
            if (
              isRecord(parsed) &&
              typeof parsed.id === "number" &&
              typeof parsed.method === "string"
            ) {
              const p = isRecord(parsed.params) ? parsed.params : {};
              const result = handleMockRpc(parsed.method, p, state);
              stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
            }
          }
          idx = buf.indexOf("\n");
        }
      });

      queueMicrotask(() => {
        stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
        stdout.write(
          `${JSON.stringify({
            event: "hello",
            data: {
              pobVersion: "0.15.0-test",
              bridge: "2.0.0",
              capabilities: { deepAuditProbe: true },
            },
          })}\n`,
        );
      });

      const child: BridgeChildProcess = Object.assign(emitter, {
        stdin,
        stdout,
        stderr,
        pid: 88991,
        get killed() {
          return killed;
        },
        get exitCode() {
          return exitCode;
        },
        kill() {
          if (!killed) {
            killed = true;
            exitCode = 0;
            emitter.emit("exit", 0, null);
          }
          return true;
        },
      });
      return child;
    };

    return new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock-luajit",
        args: [],
        cwd: runtimeDir,
        env: {},
        gameDir: runtimeDir,
        dataRoot: runtimeDir,
        bridgeLua: path.join(runtimeDir, "bridge.lua"),
        runnerLua: path.join(runtimeDir, "runner.lua"),
        backend: "custom-cmd",
      },
    });
  };
}

describe("pob2 undo post-load mainSocketGroup calibration & summary rev parity", () => {
  it("preserves calibrated mainSocketGroup=7 and DPS across --apply -> undo -> redo and emits top-level rev in summary", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-undo-cal-"));
    const runtimeDir = path.join(tmpDir, "rt");
    fs.mkdirSync(runtimeDir, { recursive: true });

    const server = await startDaemonServer({
      runtimeDir,
      engineDir: runtimeDir,
      disableGlobalIdle: true,
      offline: true,
      bridgeClientFactory: createCalibrationMockFactory(runtimeDir),
    });

    try {
      const rpc = async (
        action: string,
        params: Record<string, unknown> = {},
      ): Promise<Record<string, unknown>> => {
        const reply = await httpPostRpc(server.state.host, server.state.port, server.state.token, {
          action,
          params,
        });
        assert.equal(reply.statusCode, 200, `${action} failed: ${JSON.stringify(reply.body)}`);
        return isRecord(reply.body.result) ? reply.body.result : reply.body;
      };

      const loadRes = await rpc("load", { target: "u1", xml: INPUT_UNCALIBRATED_XML });
      assert.equal(loadRes.rev, 1);

      const sum1 = SummaryOutputSchema.parse(await rpc("summary", { target: "u1" }));
      assert.equal(sum1.rev, 1);
      assert.equal(sum1.primaryDps, 9843.18);

      const applyRes = await rpc("what_if", {
        target: "u1",
        level: 85,
        apply: true,
      });
      assert.equal(applyRes.rev, 2);

      const sum2 = SummaryOutputSchema.parse(await rpc("summary", { target: "u1" }));
      assert.equal(sum2.rev, 2);
      assert.equal(sum2.primaryDps, 8569.81);

      const undoRes = await rpc("undo", { target: "u1" });
      assert.equal(undoRes.rev, 3);
      assert.equal(undoRes.undoDepth, 0);
      assert.equal(undoRes.redoDepth, 1);

      const skillsAfterUndo = await rpc("skills", { target: "u1" });
      assert.equal(skillsAfterUndo.mainSocketGroup, 7);

      const sum3 = SummaryOutputSchema.parse(await rpc("summary", { target: "u1" }));
      assert.equal(sum3.rev, 3);
      assert.equal(sum3.primaryDps, 9843.18);

      const redoRes = await rpc("redo", { target: "u1" });
      assert.equal(redoRes.rev, 4);
      assert.equal(redoRes.undoDepth, 1);
      assert.equal(redoRes.redoDepth, 0);

      const sum4 = SummaryOutputSchema.parse(await rpc("summary", { target: "u1" }));
      assert.equal(sum4.rev, 4);
      assert.equal(sum4.primaryDps, 8569.81);
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
