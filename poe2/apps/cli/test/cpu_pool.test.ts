// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { CpuWorkerPool } from "@pob4agents/pob2-cli";

// A worker that echoes pings, and crashes, hangs or sends garbage on request.
const UNRULY_WORKER = `
import { parentPort, threadId } from "node:worker_threads";
parentPort.postMessage({ type: "ready", workerId: threadId, loadedCases: [], loadedRelics: 0 });
parentPort.on("message", (req) => {
  if (req.payload === "crash") process.exit(3);
  if (req.payload === "hang") for (;;) {}
  if (req.payload === "garbage") return parentPort.postMessage({ nonsense: true });
  const reply = {
    type: "result", id: req.id, op: "ping", ok: true,
    result: { echo: req.payload, workerId: threadId },
  };
  if (req.payload === "twice") return parentPort.postMessage(reply), parentPort.postMessage(reply);
  if (req.payload === "garbage-then-ok") return parentPort.postMessage({}), parentPort.postMessage(reply);
  parentPort.postMessage({
    type: "result", id: req.id, op: "ping", ok: true,
    result: { echo: req.payload, workerId: threadId },
  });
});
`;

function withWorkerScript(source: string, fn: (scriptPath: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cpu-worker-"));
  const scriptPath = path.join(dir, "worker.mjs");
  fs.writeFileSync(scriptPath, source, "utf8");
  return fn(scriptPath).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function isWorkerError(pattern: RegExp): (err: unknown) => boolean {
  return (err: unknown) =>
    err instanceof AppError && err.code === "POE2-WORKER-ERROR" && pattern.test(err.message);
}

describe("@pob4agents/pob2-cli CpuWorkerPool", () => {
  it("replaces a worker that crashes, hangs or misbehaves and keeps serving", async () => {
    await withWorkerScript(UNRULY_WORKER, async (workerScriptPath) => {
      const pool = new CpuWorkerPool(1, {}, { workerScriptPath, taskTimeoutMs: 500 });
      await pool.init();
      try {
        const crash = pool.ping("crash");
        const queued = pool.ping("after-crash");
        await assert.rejects(crash, /exited \(code=3\)/);
        await assert.rejects(pool.ping("hang"), isWorkerError(/timed out after 500 ms/));
        await assert.rejects(pool.ping("garbage"), isWorkerError(/Invalid worker_threads message/));
        assert.equal((await pool.ping("ok")).echo, "ok");
        assert.equal((await queued).echo, "after-crash");
      } finally {
        await pool.close();
      }
    });
  });

  it("retires a worker that answers out of step and gives its work to no one else", async () => {
    await withWorkerScript(UNRULY_WORKER, async (workerScriptPath) => {
      const pool = new CpuWorkerPool(1, {}, { workerScriptPath, taskTimeoutMs: 2_000 });
      await pool.init();
      try {
        // The second answer belongs to no task: the worker is retired, failing
        // whatever it was running then, and every task still settles.
        assert.equal((await pool.ping("twice")).echo, "twice");
        const settled = await Promise.allSettled([pool.ping("x1"), pool.ping("x2")]);
        for (const r of settled) {
          assert.ok(
            r.status === "fulfilled" || isWorkerError(/was not running/)(r.reason),
            JSON.stringify(r),
          );
        }
        assert.equal((await pool.ping("x3")).echo, "x3");
        // A worker retired for garbage neither resolves its task nor takes the next one.
        const bad = pool.ping("garbage-then-ok");
        const next = pool.ping("next");
        await assert.rejects(bad, isWorkerError(/Invalid worker_threads message/));
        assert.equal((await next).echo, "next");
      } finally {
        await pool.close();
      }
    });
  });

  it("fails an invalid request without restarting the worker", async () => {
    const pool = new CpuWorkerPool(1, {});
    await pool.init();
    try {
      const before = (await pool.ping("a")).workerId;
      await assert.rejects(pool.runCraft(""), isWorkerError(/Invalid worker request/));
      assert.equal((await pool.ping("b")).workerId, before);
    } finally {
      await pool.close();
    }
  });

  it("fails queued tasks instead of respawning a worker that cannot start", async () => {
    await withWorkerScript('throw new Error("broken worker");\n', async (workerScriptPath) => {
      const pool = new CpuWorkerPool(1, {}, { workerScriptPath });
      try {
        await assert.rejects(pool.init(), /broken worker/);
        await assert.rejects(pool.ping("x"), /broken worker/);
      } finally {
        await pool.close();
      }
    });
  });

  it("dispatches concurrent ping tasks across worker_threads and propagates errors", async () => {
    const pool = new CpuWorkerPool(2, {});
    await pool.init();
    try {
      const payloads = ["a", "b", "c", "d", "e", "f"];
      const results = await Promise.all(payloads.map((p) => pool.ping(p)));
      assert.deepEqual(
        results.map((r) => r.echo),
        payloads,
      );
      assert.ok(results.every((r) => Number.isInteger(r.workerId) && r.workerId > 0));

      await assert.rejects(
        () => pool.runCraft("ring-t1-life"),
        (err: unknown) => {
          assert.ok(err instanceof AppError);
          assert.equal(err.code, "POE2-NOT-IMPLEMENTED");
          return true;
        },
      );
    } finally {
      await pool.close();
    }

    await assert.rejects(
      () => pool.ping("after-close"),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, "POE2-WORKER-ERROR");
        return true;
      },
    );
  });
});
