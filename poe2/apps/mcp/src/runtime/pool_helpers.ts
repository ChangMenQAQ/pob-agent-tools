// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  type BridgeLoadClient,
  createBridgeClientWorkerAdapter,
} from "@pob4agents/analyzer";
import { BridgeClient, type EngineCaller } from "@pob4agents/lua-bridge";
import { McpGuardError } from "../security.js";
import type { CachedBuildRecord } from "./build_cache.js";

export const MAX_AFFINITY_SKIPS = 2 as const;

export interface LiveBridgeWorkerConfig {
  readonly engineDir: string;
  readonly runtimeDir: string;
  readonly assetsDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

/**
 * Runtime engine worker abstraction consumed by `McpEnginePool`.
 * Production builds wrap a live `BridgeClient`; tests may inject a deterministic fake worker.
 */
export interface McpEngineWorker {
  readonly workerId: string;
  readonly analyzerWorker: AnalyzerWorker;
  readonly loadClient: BridgeLoadClient;
  readonly getWorkerPid?: (() => number | null) | undefined;
  isAlive(): boolean;
  close(): Promise<void>;
}

export type McpEngineWorkerFactory = (workerId: string) => McpEngineWorker;

export interface WorkerSlot {
  readonly workerId: string;
  readonly worker: McpEngineWorker;
  loadedBuildKey: string | null;
  busy: boolean;
  retired: boolean;
  lastUsedAt: number;
  rssCheckInFlight: boolean;
  rssRescanNeeded: boolean;
}

export interface PendingWaiter {
  readonly preferredBuildKey: string | undefined;
  readonly resolve: (slot: WorkerSlot) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
  settled: boolean;
  skippedCount: number;
}

export type IdleSlotSelection =
  | { readonly kind: "slot"; readonly slot: WorkerSlot }
  | { readonly kind: "spawn" }
  | { readonly kind: "none" };

/**
 * Choose an idle slot by 3-tier build-affinity priority:
 * 1. Exact `loadedBuildKey === preferredBuildKey` on a live worker (zero reload).
 * 2. Empty warm slot (`loadedBuildKey === null`) on a live worker.
 * 3. Spawn a fresh slot when under `poolSize` capacity (avoid evicting another warm build).
 * 4. Otherwise evict the least-recently-used (`lastUsedAt` minimal) idle slot.
 */
export function selectIdleSlot(
  slots: readonly WorkerSlot[],
  poolSize: number,
  preferredBuildKey: string | undefined,
  canSpawn = true,
): IdleSlotSelection {
  let emptySlot: WorkerSlot | null = null;
  let lruSlot: WorkerSlot | null = null;

  for (const slot of slots) {
    if (slot.busy || slot.retired) {
      continue;
    }
    const alive = slot.worker.isAlive();
    if (preferredBuildKey !== undefined && alive && slot.loadedBuildKey === preferredBuildKey) {
      return { kind: "slot", slot };
    }
    if (alive && slot.loadedBuildKey === null) {
      if (emptySlot === null || slot.lastUsedAt < emptySlot.lastUsedAt) {
        emptySlot = slot;
      }
    }
    if (lruSlot === null || slot.lastUsedAt < lruSlot.lastUsedAt) {
      lruSlot = slot;
    }
  }

  if (emptySlot !== null) {
    return { kind: "slot", slot: emptySlot };
  }
  if (canSpawn && slots.length < poolSize) {
    return { kind: "spawn" };
  }
  if (lruSlot !== null) {
    return { kind: "slot", slot: lruSlot };
  }
  return { kind: "none" };
}

/**
 * Select the next waiter when a live slot is released.
 * Prefers a waiter matching `loadedBuildKey` when the head waiter has been skipped fewer than
 * `MAX_AFFINITY_SKIPS` times, preventing starvation while preserving build affinity.
 */
export function takeNextWaiter(
  waiters: PendingWaiter[],
  loadedBuildKey: string | null,
): PendingWaiter | undefined {
  if (waiters.length === 0) {
    return undefined;
  }
  const head = waiters[0];
  if (
    loadedBuildKey !== null &&
    head !== undefined &&
    head.preferredBuildKey !== loadedBuildKey &&
    head.skippedCount < MAX_AFFINITY_SKIPS
  ) {
    for (let i = 1; i < waiters.length; i += 1) {
      const candidate = waiters[i];
      if (candidate !== undefined && candidate.preferredBuildKey === loadedBuildKey) {
        for (let j = 0; j < i; j += 1) {
          const skipped = waiters[j];
          if (skipped !== undefined) {
            skipped.skippedCount += 1;
          }
        }
        return waiters.splice(i, 1)[0];
      }
    }
  }
  return waiters.shift();
}

export function createLiveBridgeEngineWorker(
  workerId: string,
  clientOptions: LiveBridgeWorkerConfig,
): McpEngineWorker {
  const client = new BridgeClient({
    slotName: workerId,
    engineDir: clientOptions.engineDir,
    runtimeDir: clientOptions.runtimeDir,
    assetsDir: clientOptions.assetsDir,
    env: clientOptions.env,
  });
  const analyzerWorker = createBridgeClientWorkerAdapter(client, {
    engineDir: clientOptions.engineDir,
  });
  return {
    workerId,
    analyzerWorker,
    loadClient: client,
    getWorkerPid: () => client.getWorkerPid(),
    isAlive: () => client.isAlive(),
    close: () => client.close(),
  };
}

export function buildTenantBuildKey(cached: CachedBuildRecord): string {
  return `${cached.userId}\0${cached.buildId}\0${cached.revision}\0${cached.contentHash}`;
}

export function assertRemainingBudgetMs(
  deadlineMs: number,
  totalTimeoutMs: number,
  operationLabel = "PoE2 engine request",
): number {
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) {
    throw new McpGuardError(
      "POE2-REQUEST-TIMEOUT",
      `${operationLabel} timed out after ${totalTimeoutMs}ms while waiting in queue.`,
    );
  }
  return remainingMs;
}

export function createLeaseAbortedError(poolClosed: boolean): McpGuardError {
  if (poolClosed) {
    return new McpGuardError(
      "POE2-ENGINE-UNAVAILABLE",
      "PoE2 engine pool is closed; subsequent RPCs on this lease are blocked.",
    );
  }
  return new McpGuardError(
    "POE2-REQUEST-TIMEOUT",
    "PoE2 engine lease was aborted after timeout; subsequent RPCs on this lease are blocked.",
  );
}

export function createLeasedAnalyzerWorker(
  raw: AnalyzerWorker,
  isAborted: () => boolean,
  getAbortError: () => McpGuardError,
): AnalyzerWorker {
  const assertActive = (): void => {
    if (isAborted()) {
      throw getAbortError();
    }
  };

  return {
    slotName: raw.slotName,
    get lastGoodCode() {
      return raw.lastGoodCode;
    },
    set lastGoodCode(val: string | null) {
      if (!isAborted()) {
        raw.lastGoodCode = val;
      }
    },
    get hasLoadedBuild() {
      return raw.hasLoadedBuild;
    },
    set hasLoadedBuild(val: boolean) {
      if (!isAborted()) {
        raw.hasLoadedBuild = val;
      }
    },
    get pobVersion() {
      return raw.pobVersion;
    },
    ...(raw.engineDir !== undefined ? { engineDir: raw.engineDir } : {}),
    ...(raw.slotHistory !== undefined ? { slotHistory: raw.slotHistory } : {}),
    isAlive() {
      return !isAborted() && raw.isAlive();
    },
    getGeneration() {
      return raw.getGeneration();
    },
    getRequestCount() {
      return raw.getRequestCount();
    },
    getCaps() {
      return raw.getCaps();
    },
    async call(method, params, timeoutMs) {
      assertActive();
      const res = await raw.call(method, params, timeoutMs);
      assertActive();
      return res;
    },
    ...(raw.callBatch !== undefined
      ? {
          callBatch: (async (calls, timeoutMs) => {
            assertActive();
            const res = await raw.callBatch?.(calls, timeoutMs);
            assertActive();
            return res ?? [];
          }) satisfies NonNullable<AnalyzerWorker["callBatch"]>,
        }
      : {}),
    ...(raw.getEngineDiagnostics !== undefined
      ? {
          async getEngineDiagnostics() {
            assertActive();
            const res = await raw.getEngineDiagnostics?.();
            assertActive();
            return res ?? {};
          },
        }
      : {}),
  };
}

export function createLeasedLoadClient(
  raw: BridgeLoadClient,
  isAborted: () => boolean,
  getAbortError: () => McpGuardError,
): BridgeLoadClient {
  const call: EngineCaller = async (method, params) => {
    if (isAborted()) {
      throw getAbortError();
    }
    const res = await raw.call(method, params);
    if (isAborted()) {
      throw getAbortError();
    }
    return res;
  };
  return {
    call,
    getCaps() {
      return raw.getCaps();
    },
    recordLoadedBuild(code) {
      if (!isAborted()) {
        raw.recordLoadedBuild(code);
      }
    },
  };
}
