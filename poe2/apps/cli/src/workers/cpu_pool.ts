// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { findUpDir, isRunningAsSea, resolveRealExecPath } from "@pob4agents/lua-bridge";
import {
  type WorkerCraftResult,
  type WorkerInitData,
  type WorkerOutMsg,
  WorkerOutMsgSchema,
  type WorkerPingResult,
  type WorkerRelicResult,
  type WorkerTaskRequest,
} from "./cpu_worker_protocol.js";

export interface CpuWorkerSpec {
  readonly scriptPath: string;
  readonly execArgv: readonly string[];
}

function resolveModuleDir(): string | null {
  if (typeof __dirname === "string" && __dirname.length > 0) {
    return __dirname;
  }
  try {
    const metaUrl = import.meta.url;
    if (typeof metaUrl === "string" && metaUrl.length > 0) {
      return path.dirname(fileURLToPath(metaUrl));
    }
  } catch {
    // Fallback when bundled as CJS without import.meta.url.
  }
  return null;
}

export function resolveCpuWorkerSpec(overrideScriptPath?: string | undefined): CpuWorkerSpec {
  if (overrideScriptPath) {
    return { scriptPath: path.resolve(overrideScriptPath), execArgv: [] };
  }

  const execDir = path.dirname(resolveRealExecPath());
  if (isRunningAsSea()) {
    const seaSibling = path.join(execDir, "cpu_worker.cjs");
    if (fs.existsSync(seaSibling)) {
      return { scriptPath: seaSibling, execArgv: [] };
    }
    const distRoot = findUpDir(path.join("dist", "sea", "cpu_worker.cjs"));
    if (distRoot) {
      return { scriptPath: path.join(distRoot, "dist", "sea", "cpu_worker.cjs"), execArgv: [] };
    }
    return { scriptPath: seaSibling, execArgv: [] };
  }

  const moduleDir = resolveModuleDir();
  if (moduleDir !== null) {
    const compiledSibling = path.join(moduleDir, "cpu_worker.js");
    if (fs.existsSync(compiledSibling)) {
      return { scriptPath: compiledSibling, execArgv: [] };
    }
    const cjsSibling = path.join(moduleDir, "cpu_worker.cjs");
    if (fs.existsSync(cjsSibling)) {
      return { scriptPath: cjsSibling, execArgv: [] };
    }
    return { scriptPath: compiledSibling, execArgv: [] };
  }

  const fallbackSea = path.join(execDir, "cpu_worker.cjs");
  return { scriptPath: fallbackSea, execArgv: [] };
}

interface QueuedTask {
  readonly req: WorkerTaskRequest;
  readonly resolvePing?: ((res: WorkerPingResult) => void) | undefined;
  readonly resolveCraft?: ((res: WorkerCraftResult) => void) | undefined;
  readonly resolveRelic?: ((res: WorkerRelicResult) => void) | undefined;
  readonly reject: (err: Error) => void;
}

interface WorkerSlot {
  readonly worker: Worker;
  ready: boolean;
  task: QueuedTask | null;
  timer: ReturnType<typeof setTimeout> | null;
  // Why the worker is going away, reported to its task when it exits. Once
  // set, the worker gets no more work and its messages are ignored.
  failure: Error | null;
}

export interface CpuWorkerPoolOptions {
  readonly workerScriptPath?: string | undefined;
  /** Per-task limit; a worker that overruns it is terminated and replaced. */
  readonly taskTimeoutMs?: number | undefined;
  /** Limit for a new worker to report ready (default 30 s). */
  readonly startTimeoutMs?: number | undefined;
}

const DEFAULT_TASK_TIMEOUT_MS = 120_000;
const DEFAULT_START_TIMEOUT_MS = 30_000;
// Workers that die before `ready` this many times in a row mean a broken
// worker script: stop respawning and fail the queue instead of looping.
const MAX_START_FAILURES = 3;

function workerError(message: string): AppError {
  return new AppError("POE2-WORKER-ERROR", "DaemonError", message, {
    exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
  });
}

export class CpuWorkerPool {
  readonly size: number;
  private readonly initData: WorkerInitData;
  private readonly workerScriptPath: string | undefined;
  private readonly taskTimeoutMs: number;
  private readonly startTimeoutMs: number;
  private readonly workers = new Set<WorkerSlot>();
  private readonly idle: WorkerSlot[] = [];
  private readonly queue: QueuedTask[] = [];
  private nextId = 1;
  private startFailures = 0;
  private closed = false;
  loadedCases: string[] = [];
  loadedRelics = 0;

  constructor(size: number, initData: WorkerInitData = {}, options: CpuWorkerPoolOptions = {}) {
    this.size = Math.max(1, size);
    this.initData = initData;
    this.workerScriptPath = options.workerScriptPath;
    this.taskTimeoutMs = options.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
    this.startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  }

  /** Start the workers and wait until each is ready. */
  async init(): Promise<void> {
    if (this.closed) {
      throw workerError("CPU worker pool is closed");
    }
    const starts: Array<Promise<void>> = [];
    while (this.workers.size < this.size) {
      starts.push(this.startWorker());
    }
    await Promise.all(starts);
  }

  private startWorker(): Promise<void> {
    const spec = resolveCpuWorkerSpec(this.workerScriptPath);
    const worker = new Worker(spec.scriptPath, {
      workerData: this.initData,
      execArgv: [...spec.execArgv],
    });
    const slot: WorkerSlot = { worker, ready: false, task: null, timer: null, failure: null };
    this.workers.add(slot);
    slot.timer = setTimeout(() => {
      this.retire(slot, workerError(`CPU worker did not start within ${this.startTimeoutMs} ms`));
    }, this.startTimeoutMs);
    slot.timer.unref();
    return new Promise<void>((resolve, reject) => {
      worker.on("message", (raw: unknown) => {
        if (slot.failure !== null) {
          return;
        }
        const parsed = WorkerOutMsgSchema.safeParse(raw);
        if (!parsed.success) {
          this.retire(
            slot,
            workerError(
              `Invalid worker_threads message: ${parsed.error.issues.map((iss) => iss.message).join("; ")}`,
            ),
          );
          return;
        }
        const msg = parsed.data;
        if (msg.type === "ready") {
          if (!slot.ready) {
            this.clearTimer(slot);
            slot.ready = true;
            this.startFailures = 0;
            this.loadedCases = msg.loadedCases;
            this.loadedRelics = msg.loadedRelics;
            this.dispatch(slot);
            resolve();
          }
          return;
        }
        this.finishTask(slot, msg);
      });
      worker.on("error", (err: unknown) => {
        // The worker is exiting with an uncaught error: its exit handler fails the task with this.
        const detail = err instanceof Error ? err.message : String(err);
        this.retire(slot, workerError(`CPU worker failed: ${detail}`));
      });
      worker.on("exit", (code: number) => {
        const failure = slot.failure ?? workerError(`CPU worker exited (code=${code})`);
        this.onExit(slot, failure);
        if (!slot.ready) {
          reject(failure);
        }
      });
    });
  }

  private clearTimer(slot: WorkerSlot): void {
    if (slot.timer !== null) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
  }

  private removeIdle(slot: WorkerSlot): void {
    const idleAt = this.idle.indexOf(slot);
    if (idleAt >= 0) {
      this.idle.splice(idleAt, 1);
    }
  }

  /**
   * Terminate a worker. It takes no more work from now on, and its exit
   * handler fails its task and starts a replacement.
   */
  private retire(slot: WorkerSlot, failure: Error): void {
    if (slot.failure === null) {
      slot.failure = failure;
      this.removeIdle(slot);
      this.clearTimer(slot);
    }
    void slot.worker.terminate();
  }

  private onExit(slot: WorkerSlot, failure: Error): void {
    this.workers.delete(slot);
    this.removeIdle(slot);
    this.clearTimer(slot);
    const task = slot.task;
    slot.task = null;
    task?.reject(failure);
    if (this.closed) {
      return;
    }
    if (!slot.ready) {
      this.startFailures += 1;
    }
    if (this.startFailures >= MAX_START_FAILURES) {
      this.failQueue(failure);
      return;
    }
    if (this.workers.size < this.size) {
      this.startWorker().catch(() => undefined);
    }
  }

  private failQueue(err: Error): void {
    for (const task of this.queue.splice(0)) {
      task.reject(err);
    }
  }

  private dispatch(slot: WorkerSlot): void {
    if (this.closed || !slot.ready || slot.task !== null || slot.failure !== null) {
      return;
    }
    const task = this.queue.shift();
    if (task === undefined) {
      if (!this.idle.includes(slot)) {
        this.idle.push(slot);
      }
      return;
    }
    slot.task = task;
    const op = task.req.op;
    slot.timer = setTimeout(() => {
      this.retire(
        slot,
        workerError(
          `CPU worker task '${op}' timed out after ${this.taskTimeoutMs} ms; the worker was restarted.`,
        ),
      );
    }, this.taskTimeoutMs);
    slot.timer.unref();
    slot.worker.postMessage(task.req);
  }

  private finishTask(slot: WorkerSlot, msg: Exclude<WorkerOutMsg, { type: "ready" }>): void {
    const task = slot.task;
    if (task === null || msg.id !== task.req.id) {
      // A reply to nothing it was asked: the worker is out of step.
      this.retire(
        slot,
        workerError(`CPU worker sent a result for task ${msg.id} it was not running`),
      );
      return;
    }
    this.clearTimer(slot);
    slot.task = null;
    if (!msg.ok) {
      const code =
        msg.code === "POE2-NOT-IMPLEMENTED" ? "POE2-NOT-IMPLEMENTED" : "POE2-WORKER-ERROR";
      const category = code === "POE2-NOT-IMPLEMENTED" ? "NotImplemented" : "InvalidArgs";
      task.reject(new AppError(code, category, msg.error, { exitCode: EXIT_CODES.INVALID_ARGS }));
    } else if (msg.op === "ping" && task.resolvePing !== undefined) {
      task.resolvePing(msg.result);
    } else if (msg.op === "craft_mdp" && task.resolveCraft !== undefined) {
      task.resolveCraft(msg.result);
    } else if (msg.op === "relic_2d" && task.resolveRelic !== undefined) {
      task.resolveRelic(msg.result);
    } else {
      task.reject(workerError("Worker response op mismatch"));
    }
    this.dispatch(slot);
  }

  private enqueue(task: QueuedTask): void {
    if (this.closed) {
      task.reject(workerError("CPU worker pool is closed"));
      return;
    }
    this.queue.push(task);
    const slot = this.idle.pop();
    if (slot !== undefined) {
      this.dispatch(slot);
      return;
    }
    if (this.workers.size === 0) {
      // Every worker died and respawning stopped: try once more for this task.
      this.startFailures = 0;
      this.startWorker().catch(() => undefined);
    }
  }

  ping(payload: string): Promise<WorkerPingResult> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<WorkerPingResult>((resolve, reject) => {
      this.enqueue({ req: { id, op: "ping", payload }, resolvePing: resolve, reject });
    });
  }

  runCraft(caseId: string): Promise<WorkerCraftResult> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<WorkerCraftResult>((resolve, reject) => {
      this.enqueue({ req: { id, op: "craft_mdp", caseId }, resolveCraft: resolve, reject });
    });
  }

  runRelic(): Promise<WorkerRelicResult> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<WorkerRelicResult>((resolve, reject) => {
      this.enqueue({ req: { id, op: "relic_2d" }, resolveRelic: resolve, reject });
    });
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const shutDown = workerError("CPU worker pool shut down");
    this.failQueue(shutDown);
    const terms: Array<Promise<number>> = [];
    for (const slot of this.workers) {
      slot.failure ??= shutDown;
      terms.push(slot.worker.terminate());
    }
    this.idle.length = 0;
    await Promise.allSettled(terms);
  }
}
