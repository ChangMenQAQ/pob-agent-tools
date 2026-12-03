// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import {
  type BridgeChildProcess,
  BridgeClient,
  type EngineLaunchSpec,
} from "@pob4agents/lua-bridge";

const CJK_NEEDLE = "这也意味着你的近期有击中。";
const REPLACEMENT_CHAR = "\ufffd";

class ChunkedUtf8Child extends EventEmitter implements BridgeChildProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 9001;
  exitCode: number | null = null;
  killed = false;

  private readonly stdinDecoder = new StringDecoder("utf8");
  private stdinBuf = "";
  private readonly onRpc: (req: {
    id: number;
    method: string;
    params: Record<string, unknown>;
  }) => void;

  constructor(
    onRpc: (req: { id: number; method: string; params: Record<string, unknown> }) => void,
  ) {
    super();
    this.onRpc = onRpc;
    this.stdin.on("data", (chunk: Buffer | string) => {
      this.stdinBuf += typeof chunk === "string" ? chunk : this.stdinDecoder.write(chunk);
      let nl = this.stdinBuf.indexOf("\n");
      while (nl >= 0) {
        const line = this.stdinBuf.slice(0, nl).trim();
        this.stdinBuf = this.stdinBuf.slice(nl + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (typeof parsed === "object" && parsed !== null) {
            const idVal = "id" in parsed && typeof parsed.id === "number" ? parsed.id : -1;
            const methodVal =
              "method" in parsed && typeof parsed.method === "string" ? parsed.method : "";
            const rawParams =
              "params" in parsed && typeof parsed.params === "object" && parsed.params !== null
                ? parsed.params
                : {};
            const paramsObj: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(rawParams)) {
              paramsObj[k] = v;
            }
            this.onRpc({ id: idVal, method: methodVal, params: paramsObj });
          }
        }
        nl = this.stdinBuf.indexOf("\n");
      }
    });
  }

  emitLine(obj: Record<string, unknown>): void {
    this.stdout.write(Buffer.from(`${JSON.stringify(obj)}\n`, "utf8"));
  }

  kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    return true;
  }
}

function makeFakeLaunchSpec(): EngineLaunchSpec {
  const tmp = os.tmpdir();
  return {
    exe: "mock-lua",
    args: ["_lua-host"],
    cwd: tmp,
    env: { POB_GAME: "poe2" },
    gameDir: tmp,
    dataRoot: tmp,
    bridgeLua: path.join(tmp, "bridge.lua"),
    runnerLua: path.join(tmp, "headless_runner.lua"),
    backend: "win-lua-host",
  };
}

function buildLargeConfigPayload(): Record<string, unknown> {
  const entries: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 650; i += 1) {
    entries.push({
      var: `conditionHitRecently_${i}`,
      label: `近期击中配置项 #${i}`,
      tooltipZh: `${CJK_NEEDLE}（第 ${i} 条配置说明，验证跨块 UTF-8 边界无断字）`,
      type: "check",
      value: i % 2 === 0,
    });
  }
  return {
    tooltipZh: CJK_NEEDLE,
    entries,
  };
}

describe("@pob4agents/lua-bridge UTF-8 multi-byte NDJSON framing (P2-1 / GT-41)", () => {
  it("preserves >64KB CJK NDJSON payloads split right inside 3-byte UTF-8 sequences across 20 runs", async () => {
    const payload = buildLargeConfigPayload();
    const yiBytes = Buffer.from([0xe6, 0x84, 0x8f]); // '意' in "这也意味着你的近期有击中。"
    let runIdx = 0;

    const client = new BridgeClient({
      slotName: "utf8-test",
      engineDir: os.tmpdir(),
      runtimeDir: os.tmpdir(),
      launchSpecOverride: makeFakeLaunchSpec(),
      skipVersionProbe: true,
      spawnChild: () => {
        const child = new ChunkedUtf8Child((req) => {
          if (req.method !== "get_config") {
            child.emitLine({ id: req.id, result: { ok: true } });
            return;
          }
          const rawLine = Buffer.from(
            `${JSON.stringify({ id: req.id, result: payload })}\n`,
            "utf8",
          );
          assert.ok(rawLine.length > 65_536, `Expected >64KB payload, got ${rawLine.length} bytes`);

          // Find exact byte index of '意' (\xe6\x84\x8f) inside rawLine and split right inside it!
          const firstYiIdx = rawLine.indexOf(yiBytes);
          assert.ok(firstYiIdx >= 0, "Expected UTF-8 bytes for '意' in NDJSON buffer");

          const currentRun = runIdx;
          runIdx += 1;

          if (currentRun < 2) {
            // Byte-by-byte / tiny prime-sized chunks around the CJK needle, plus larger slices
            const headSplit = firstYiIdx + (currentRun === 0 ? 1 : 2);
            child.stdout.write(rawLine.subarray(0, headSplit));
            for (let b = headSplit; b < Math.min(headSplit + 64, rawLine.length); b += 1) {
              child.stdout.write(rawLine.subarray(b, b + 1));
            }
            let cursor = Math.min(headSplit + 64, rawLine.length);
            const step = 4099; // prime step that lands mid-character across CJK payloads
            while (cursor < rawLine.length) {
              const next = Math.min(cursor + step, rawLine.length);
              child.stdout.write(rawLine.subarray(cursor, next));
              cursor = next;
            }
          } else {
            // Explicitly cut inside multiple occurrences of \xe6\x84\x8f at byte +1 or +2
            const cutOffsets: number[] = [];
            let searchFrom = 0;
            while (searchFrom < rawLine.length) {
              const hit = rawLine.indexOf(yiBytes, searchFrom);
              if (hit < 0) {
                break;
              }
              const intraOffset = (currentRun + cutOffsets.length) % 2 === 0 ? 1 : 2;
              cutOffsets.push(hit + intraOffset);
              searchFrom = hit + 4096;
            }
            assert.ok(cutOffsets.length >= 10, "Expected >=10 mid-CJK cut points across >64KB");

            let prev = 0;
            for (const cut of cutOffsets) {
              child.stdout.write(rawLine.subarray(prev, cut));
              prev = cut;
            }
            if (prev < rawLine.length) {
              child.stdout.write(rawLine.subarray(prev));
            }
          }
        });

        queueMicrotask(() => {
          child.emitLine({ event: "gate_result", data: { ok: true } });
          child.emitLine({ event: "hello", data: { pobVersion: "0.5.5" } });
        });
        return child;
      },
    });

    await client.start();
    const expectedJson = JSON.stringify(payload);
    for (let i = 0; i < 20; i += 1) {
      const res = await client.callRaw("get_config", {});
      const serialized = JSON.stringify(res);
      assert.equal(
        serialized.includes(REPLACEMENT_CHAR),
        false,
        `Run #${i + 1}: found U+FFFD replacement character in decoded NDJSON response`,
      );
      assert.equal(res.tooltipZh, CJK_NEEDLE);
      assert.equal(
        serialized,
        expectedJson,
        `Run #${i + 1}: payload mismatch after chunk reassembly`,
      );
    }
    await client.close();
  });

  it("decodes multi-byte CJK stderr chunks split across byte boundaries without U+FFFD", async () => {
    let activeChild: ChunkedUtf8Child | null = null;
    const client = new BridgeClient({
      slotName: "utf8-stderr",
      engineDir: os.tmpdir(),
      runtimeDir: os.tmpdir(),
      launchSpecOverride: makeFakeLaunchSpec(),
      skipVersionProbe: true,
      spawnChild: () => {
        const child = new ChunkedUtf8Child((req) => {
          child.emitLine({ id: req.id, result: { ok: true } });
        });
        activeChild = child;
        queueMicrotask(() => {
          child.emitLine({ event: "gate_result", data: { ok: true } });
          child.emitLine({ event: "hello", data: { pobVersion: "0.5.5" } });
        });
        return child;
      },
    });

    await client.start();
    assert.ok(activeChild !== null);
    const stderrBuf = Buffer.from(`警告: ${CJK_NEEDLE}\n`, "utf8");
    const splitIdx = stderrBuf.indexOf(Buffer.from([0xe6, 0x84, 0x8f])) + 1;
    assert.ok(splitIdx > 0);
    const childRef: ChunkedUtf8Child = activeChild;
    childRef.stderr.write(stderrBuf.subarray(0, splitIdx));
    childRef.stderr.write(stderrBuf.subarray(splitIdx));

    // Allow stream events to flush
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    const combinedStderr = client.getStderrTail().join("");
    assert.equal(combinedStderr.includes(REPLACEMENT_CHAR), false);
    assert.ok(combinedStderr.includes(CJK_NEEDLE), `Unexpected stderr tail: ${combinedStderr}`);
    await client.close();
  });
});
