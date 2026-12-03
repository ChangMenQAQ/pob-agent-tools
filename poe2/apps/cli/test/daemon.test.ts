// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { TOKEN_HEADER } from "@pob4agents/core";
import { httpPostRpc, readDaemonState, startDaemonServer } from "@pob4agents/pob2-cli";
import {
  CliErrorEnvelopeSchema,
  DaemonStateFileSchema,
  DaemonStatusOutputSchema,
  StopOutputSchema,
} from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

function rawHttpPost(
  host: string,
  port: number,
  urlPath: string,
  headers: Readonly<Record<string, string>>,
  bodyText: string,
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const buf = Buffer.from(bodyText, "utf8");
    const req = http.request(
      {
        hostname: host,
        port,
        path: urlPath,
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": String(buf.length),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer | string) => {
          chunks.push(typeof c === "string" ? Buffer.from(c, "utf8") : c);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const parsed: unknown = JSON.parse(text);
          resolve({
            statusCode: res.statusCode ?? 0,
            body: typeof parsed === "object" && parsed !== null ? Object(parsed) : {},
          });
        });
      },
    );
    req.on("error", reject);
    req.write(buf);
    req.end();
  });
}

describe("Gate 1 Loopback Daemon (serve, status, stop, auth, slots, protocol poison)", () => {
  it("runs full loopback lifecycle with X-PoB2-Token auth, cross-game guards, undo/redo, and CLI status/stop", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-test-"));
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    try {
      // 1. status --no-start when stopped returns structured alive=false and exits 5 (daemon stopped)
      const stoppedStatus = await captureCli(["status", "--no-start", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(stoppedStatus.code, 5, stoppedStatus.stdout);
      const parsedStopped = DaemonStatusOutputSchema.parse(JSON.parse(stoppedStatus.stdout));
      assert.equal(parsedStopped.alive, false);
      assert.equal(parsedStopped.pid, null);

      // 2. Start daemon server on 127.0.0.1:0
      const running = await startDaemonServer({
        runtimeDir,
        disableGlobalIdle: true,
        offline: true,
        env,
      });

      try {
        // State file written and schema-valid
        const diskState = readDaemonState(runtimeDir);
        assert.notEqual(diskState, null);
        const validState = DaemonStateFileSchema.parse(diskState);
        assert.equal(validState.game, "poe2");
        assert.equal(validState.host, "127.0.0.1");
        assert.equal(validState.port, running.port);
        assert.equal(validState.pid, process.pid);

        // 3. Auth checks: missing token -> 401 POE2-UNAUTHORIZED; X-PoB-Token -> 403 POE2-CROSS-GAME-HEADER
        const unauth = await rawHttpPost(
          running.host,
          running.port,
          "/rpc",
          {},
          JSON.stringify({ action: "ping", params: {} }),
        );
        assert.equal(unauth.statusCode, 401);
        assert.equal(unauth.body.code, "POE2-UNAUTHORIZED");

        const crossHeader = await rawHttpPost(
          running.host,
          running.port,
          "/rpc",
          { "X-PoB-Token": "poe1-token" },
          JSON.stringify({ action: "ping", params: {} }),
        );
        assert.equal(crossHeader.statusCode, 403);
        assert.equal(crossHeader.body.code, "POE2-CROSS-GAME-HEADER");

        // 4. Protocol poison: NUL byte -> 400 POE2-PROTOCOL-NUL-BYTE; depth > 32 -> 400 POE2-PROTOCOL-MAX-DEPTH
        const nulResp = await rawHttpPost(
          running.host,
          running.port,
          "/rpc",
          { [TOKEN_HEADER]: running.token },
          '{"action":"ping","params":{"x":"bad\u0000byte"}}',
        );
        assert.equal(nulResp.statusCode, 400);
        assert.equal(nulResp.body.code, "POE2-PROTOCOL-NUL-BYTE");

        let deepObj: Record<string, unknown> = { leaf: 1 };
        for (let i = 0; i < 36; i += 1) {
          deepObj = { nested: deepObj };
        }
        const depthResp = await rawHttpPost(
          running.host,
          running.port,
          "/rpc",
          { [TOKEN_HEADER]: running.token },
          JSON.stringify({ action: "ping", params: deepObj }),
        );
        assert.equal(depthResp.statusCode, 400);
        assert.equal(depthResp.body.code, "POE2-PROTOCOL-MAX-DEPTH");

        // 5. Supports both { method } (Workload S3B) and { action } (Python Oracle)
        const pingReply = await httpPostRpc(running.host, running.port, running.token, {
          method: "ping",
          params: {},
        });
        assert.equal(pingReply.statusCode, 200);
        assert.equal(pingReply.body.ok, true);

        // 6. Named slots (main, compare), PoE1 XML cross-game block, undo/redo stacks
        const poe1Load = await httpPostRpc(running.host, running.port, running.token, {
          action: "load",
          params: {
            target: "main",
            xml: '<PathOfBuilding><Build level="92"/></PathOfBuilding>',
            sourceLabel: "poe1.xml",
          },
        });
        assert.equal(poe1Load.statusCode, 400);
        assert.equal(poe1Load.body.code, "POE2-CROSS-GAME-BLOCK");

        const load1 = await httpPostRpc(running.host, running.port, running.token, {
          action: "load",
          params: {
            target: "main",
            xml: '<PathOfBuilding2><Build level="90" className="Mercenary"/></PathOfBuilding2>',
            sourceLabel: "v1.xml",
          },
        });
        assert.equal(load1.statusCode, 200);
        const load2 = await httpPostRpc(running.host, running.port, running.token, {
          action: "load",
          params: {
            target: "main",
            xml: '<PathOfBuilding2><Build level="92" className="Mercenary"/></PathOfBuilding2>',
            sourceLabel: "v2.xml",
          },
        });
        assert.equal(load2.statusCode, 200);

        const undoRes = await httpPostRpc(running.host, running.port, running.token, {
          action: "undo",
          params: { target: "main" },
        });
        assert.equal(undoRes.statusCode, 200);
        assert.equal(Reflect.get(Object(undoRes.body.result), "sourceLabel"), "v1.xml");

        const redoRes = await httpPostRpc(running.host, running.port, running.token, {
          action: "redo",
          params: { target: "main" },
        });
        assert.equal(redoRes.statusCode, 200);
        assert.equal(Reflect.get(Object(redoRes.body.result), "sourceLabel"), "v2.xml");

        // 7. CLI `status --no-start --json` against live daemon
        const liveStatus = await captureCli(["status", "--no-start", "--json"], {
          runtimeDir,
          env,
        });
        assert.equal(liveStatus.code, 0, liveStatus.stdout);
        const parsedLive = DaemonStatusOutputSchema.parse(JSON.parse(liveStatus.stdout));
        assert.equal(parsedLive.alive, true);
        assert.equal(parsedLive.pid, process.pid);
        assert.equal(parsedLive.main?.hasLoadedBuild, true);

        // 8. CLI `stop --json` shuts down daemon cleanly
        const stopCli = await captureCli(["stop", "--json"], { runtimeDir, env });
        assert.equal(stopCli.code, 0, stopCli.stdout);
        const parsedStop = StopOutputSchema.parse(JSON.parse(stopCli.stdout));
        assert.equal(parsedStop.stopped, true);
      } finally {
        await running.stop();
      }

      // 9. Foreign PoE1 state file in runtimeDir is non-destructively blocked
      const foreignStatePath = path.join(runtimeDir, "daemon_poe2.json");
      fs.writeFileSync(
        foreignStatePath,
        JSON.stringify({
          game: "poe1",
          pid: process.pid,
          host: "127.0.0.1",
          port: 12345,
          token: "tok",
          started_at: "2026-01-01T00:00:00Z",
          pob_dir: "/tmp",
        }),
        "utf8",
      );
      const foreignRes = await captureCli(["status", "--no-start", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(foreignRes.code, 1);
      assert.equal(
        CliErrorEnvelopeSchema.parse(JSON.parse(foreignRes.stdout)).code,
        "POE2-CROSS-GAME-BLOCK",
      );
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("auto-starts hidden background daemon via spawnHiddenDaemon and stops it cleanly", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-spawn-"));
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };
    let spawnedPid: number | null = null;
    try {
      const startRes = await captureCli(["status", "--json"], { runtimeDir, env });
      assert.equal(startRes.code, 0, startRes.stdout + startRes.stderr);
      const parsedStatus = DaemonStatusOutputSchema.parse(JSON.parse(startRes.stdout));
      assert.equal(parsedStatus.alive, true);
      assert.ok(typeof parsedStatus.pid === "number" && parsedStatus.pid > 0);
      assert.notEqual(parsedStatus.pid, process.pid, "must spawn an independent hidden child PID");
      spawnedPid = parsedStatus.pid;

      const stopRes = await captureCli(["stop", "--json"], { runtimeDir, env });
      assert.equal(stopRes.code, 0, stopRes.stdout + stopRes.stderr);
      const parsedStop = StopOutputSchema.parse(JSON.parse(stopRes.stdout));
      assert.equal(parsedStop.stopped, true);
      spawnedPid = null;
    } finally {
      if (spawnedPid !== null) {
        try {
          process.kill(spawnedPid);
        } catch {
          // Process already stopped.
        }
      }
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("enforces host.offline (serve --offline) and per-request offline flag on load/diagnose RPCs", async () => {
    const rtOffline = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-offline-"));
    const rtOnline = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-online-"));
    const ninjaUrl =
      "https://poe.ninja/poe2/profile/jarovva-5539/forbiddenrites/character/demonszkieletor";
    try {
      const offlineServer = await startDaemonServer({
        runtimeDir: rtOffline,
        env: { POB2_RUNTIME_DIR: rtOffline },
        offline: true,
      });
      try {
        const res = await httpPostRpc(offlineServer.host, offlineServer.port, offlineServer.token, {
          action: "load",
          params: { target: "main", source: ninjaUrl },
        });
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, "POE2-OFFLINE-BLOCKED");
      } finally {
        await offlineServer.stop();
      }

      const onlineServer = await startDaemonServer({
        runtimeDir: rtOnline,
        env: { POB2_RUNTIME_DIR: rtOnline },
        offline: false,
      });
      try {
        const loadRes = await httpPostRpc(
          onlineServer.host,
          onlineServer.port,
          onlineServer.token,
          {
            action: "load",
            params: { target: "main", source: ninjaUrl, offline: true },
          },
        );
        assert.equal(loadRes.statusCode, 400);
        assert.equal(loadRes.body.code, "POE2-OFFLINE-BLOCKED");

        const diagRes = await httpPostRpc(
          onlineServer.host,
          onlineServer.port,
          onlineServer.token,
          {
            action: "diagnose",
            params: { target: "main", source: ninjaUrl, offline: true },
          },
        );
        assert.equal(diagRes.statusCode, 400);
        assert.equal(diagRes.body.code, "POE2-OFFLINE-BLOCKED");
      } finally {
        await onlineServer.stop();
      }
    } finally {
      fs.rmSync(rtOffline, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      fs.rmSync(rtOnline, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
