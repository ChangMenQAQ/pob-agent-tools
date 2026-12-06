// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  BuildCacheStore,
  loadMcpServerConfig,
  type McpEngineWorker,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "../src/index.js";
import {
  buildResultCacheKey,
  canonicalizeJsonValue,
  ReadOnlyResultCache,
} from "../src/runtime/result_cache.js";
import {
  BUILD_A_XML,
  BUILD_B_XML,
  callModernTool,
  createStatefulTestWorker,
  STORM_BOW_TEXT,
  TENANT_A_ID,
  TENANT_B_ID,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

function createDeferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (err: Error) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface InstrumentedCacheServer {
  readonly dir: string;
  readonly server: RunningMcpHttpServer;
  readonly rpcCounts: Map<string, number>;
  failNextListItems: boolean;
  failNextEngineDiag: boolean;
  failNextNodePower: boolean;
  holdNotesGate: ReturnType<typeof createDeferred<void>> | null;
  notesEntered: ReturnType<typeof createDeferred<void>> | null;
  holdDiagnoseGate: ReturnType<typeof createDeferred<void>> | null;
  diagnoseEntered: ReturnType<typeof createDeferred<void>> | null;
}

async function startInstrumentedCacheServer(): Promise<InstrumentedCacheServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-result-cache-"));
  const rpcCounts = new Map<string, number>();
  const harness: {
    failNextListItems: boolean;
    failNextEngineDiag: boolean;
    failNextNodePower: boolean;
    holdNotesGate: ReturnType<typeof createDeferred<void>> | null;
    notesEntered: ReturnType<typeof createDeferred<void>> | null;
    holdDiagnoseGate: ReturnType<typeof createDeferred<void>> | null;
    diagnoseEntered: ReturnType<typeof createDeferred<void>> | null;
  } = {
    failNextListItems: false,
    failNextEngineDiag: false,
    failNextNodePower: false,
    holdNotesGate: null,
    notesEntered: null,
    holdDiagnoseGate: null,
    diagnoseEntered: null,
  };

  const config = loadMcpServerConfig({
    host: "127.0.0.1",
    port: 0,
    dataDir: path.join(dir, "data"),
    runtimeDir: path.join(dir, "runtime"),
    engineDir: "/fake/engine",
    poolSize: 1,
    maxQueueDepth: 4,
    requestTimeoutMs: 5_000,
    rateLimitMcpPerMin: 200,
    rateLimitUserPerMin: 200,
  });
  const buildCache = new BuildCacheStore({
    dataDir: config.dataDir,
    maxEntries: config.cacheMaxEntries,
    maxTotalBytes: config.cacheMaxTotalBytes,
    ttlMs: config.cacheTtlMs,
    maxLockQueueDepth: config.maxQueueDepth,
  });
  buildCache.put({
    userId: TENANT_A_ID,
    buildId: "shared-id",
    code: xmlToShareCode(BUILD_A_XML),
    xml: BUILD_A_XML,
    buildInfo: { level: 94, className: "Witch", ascendClassName: "Infernalist" },
    sourceKind: "xml",
    sourceLabel: "alice-xml",
  });
  buildCache.put({
    userId: TENANT_B_ID,
    buildId: "shared-id",
    code: xmlToShareCode(BUILD_B_XML),
    xml: BUILD_B_XML,
    buildInfo: { level: 95, className: "Monk", ascendClassName: "Invoker" },
    sourceKind: "xml",
    sourceLabel: "bob-xml",
  });

  const server = await startMcpHttpServer({
    config,
    cache: buildCache,
    authenticateRequest: tenantAuthMiddleware,
    workerFactory: (id): McpEngineWorker => {
      const base = createStatefulTestWorker(id);
      return {
        ...base,
        analyzerWorker: {
          ...base.analyzerWorker,
          async call(method, params, timeoutMs) {
            rpcCounts.set(method, (rpcCounts.get(method) ?? 0) + 1);
            if (method === "list_items" && harness.failNextListItems) {
              harness.failNextListItems = false;
              throw new Error("simulated list_items engine failure");
            }
            if (method === "get_engine_diagnostics" && harness.failNextEngineDiag) {
              harness.failNextEngineDiag = false;
              throw new Error("simulated diagnostics degraded failure");
            }
            if (method === "node_power" && harness.failNextNodePower) {
              harness.failNextNodePower = false;
              throw new Error("simulated node_power degraded failure");
            }
            if (method === "get_notes" && harness.holdNotesGate !== null) {
              harness.notesEntered?.resolve();
              await harness.holdNotesGate.promise;
            }
            if (method === "eval_honest_dehydration" && harness.holdDiagnoseGate !== null) {
              harness.diagnoseEntered?.resolve();
              await harness.holdDiagnoseGate.promise;
            }
            return base.analyzerWorker.call(method, params, timeoutMs);
          },
          async callBatch(calls, timeoutMs) {
            for (const c of calls) {
              rpcCounts.set(c.method, (rpcCounts.get(c.method) ?? 0) + 1);
            }
            if (base.analyzerWorker.callBatch !== undefined) {
              return base.analyzerWorker.callBatch(calls, timeoutMs);
            }
            const out: Record<string, unknown>[] = [];
            for (const c of calls) {
              out.push(await base.analyzerWorker.call(c.method, c.params ?? {}, timeoutMs));
            }
            return out;
          },
          async getEngineDiagnostics() {
            rpcCounts.set(
              "get_engine_diagnostics",
              (rpcCounts.get("get_engine_diagnostics") ?? 0) + 1,
            );
            if (harness.failNextEngineDiag) {
              harness.failNextEngineDiag = false;
              throw new Error("simulated diagnostics degraded failure");
            }
            return base.analyzerWorker.call("get_engine_diagnostics", {});
          },
        },
      };
    },
  });

  return {
    dir,
    server,
    rpcCounts,
    get failNextListItems() {
      return harness.failNextListItems;
    },
    set failNextListItems(v: boolean) {
      harness.failNextListItems = v;
    },
    get failNextEngineDiag() {
      return harness.failNextEngineDiag;
    },
    set failNextEngineDiag(v: boolean) {
      harness.failNextEngineDiag = v;
    },
    get failNextNodePower() {
      return harness.failNextNodePower;
    },
    set failNextNodePower(v: boolean) {
      harness.failNextNodePower = v;
    },
    get holdNotesGate() {
      return harness.holdNotesGate;
    },
    set holdNotesGate(v) {
      harness.holdNotesGate = v;
    },
    get notesEntered() {
      return harness.notesEntered;
    },
    set notesEntered(v) {
      harness.notesEntered = v;
    },
    get holdDiagnoseGate() {
      return harness.holdDiagnoseGate;
    },
    set holdDiagnoseGate(v) {
      harness.holdDiagnoseGate = v;
    },
    get diagnoseEntered() {
      return harness.diagnoseEntered;
    },
    set diagnoseEntered(v) {
      harness.diagnoseEntered = v;
    },
  };
}

describe("ReadOnlyResultCache LRU, TTL, canonical keys, prototype safety, and singleflight", () => {
  it("canonicalizes object key order, handles prototype keys safely, and enforces tenant/revision isolation", async () => {
    let fakeNow = 1_000;
    const cache = new ReadOnlyResultCache({
      maxEntries: 2,
      maxTotalBytes: 64 * 1024,
      ttlMs: 5_000,
      now: () => fakeNow,
    });

    assert.equal(
      canonicalizeJsonValue({ b: 2, a: 1, ignored: undefined }),
      canonicalizeJsonValue({ a: 1, b: 2 }),
    );
    const k1 = buildResultCacheKey({
      userId: "u1",
      buildId: "b1",
      revision: 1,
      contentHash: "hash1",
      toolName: "poe2_diagnose_build",
      params: { overcap: 15, chaos_floor: 20, node_power: undefined },
    });
    const k2 = buildResultCacheKey({
      userId: "u1",
      buildId: "b1",
      revision: 1,
      contentHash: "hash1",
      toolName: "poe2_diagnose_build",
      params: { chaos_floor: 20, overcap: 15 },
    });
    assert.equal(k1, k2);

    // Prototype-chain keys must never collide or throw.
    const protoKey = {
      userId: "__proto__",
      buildId: "constructor",
      revision: 1,
      contentHash: "toString",
      toolName: "poe2_inspect_build",
      params: { view: "summary", constructor: "safe" },
    };
    let protoComputes = 0;
    const first = await cache.getOrCompute(protoKey, async () => {
      protoComputes += 1;
      return { nested: { value: 1 } };
    });
    if (isRecord(first.nested)) {
      first.nested.value = 999;
    }
    const second = await cache.getOrCompute(protoKey, async () => {
      protoComputes += 1;
      return { nested: { value: 2 } };
    });
    assert.equal(protoComputes, 1);
    assert.deepEqual(second, { nested: { value: 1 } });

    // Tenant isolation & revision invalidation.
    const otherTenant = await cache.getOrCompute(
      { ...protoKey, userId: "other-user" },
      async () => ({ tenant: "other" }),
    );
    assert.deepEqual(otherTenant, { tenant: "other" });
    assert.equal(cache.stats().entries, 2);

    // LRU eviction when inserting 3rd entry.
    await cache.getOrCompute({ ...protoKey, revision: 2 }, async () => ({ rev: 2 }));
    assert.equal(cache.stats().entries, 2);
    assert.equal(cache.get(protoKey), null);
    assert.deepEqual(cache.get({ ...protoKey, userId: "other-user" }), { tenant: "other" });

    // Deterministic TTL expiration without wall-clock sleep.
    fakeNow += 5_001;
    assert.equal(cache.get({ ...protoKey, revision: 2 }), null);
    assert.equal(cache.get({ ...protoKey, userId: "other-user" }), null);
    assert.equal(cache.stats().entries, 0);
    assert.equal(cache.stats().totalBytes, 0);
  });

  it("coalesces concurrent singleflight callers, never caches failures, and ignores post-clear completions", async () => {
    const cache = new ReadOnlyResultCache({ maxEntries: 16, ttlMs: 60_000 });
    const key = {
      userId: "u1",
      buildId: "b1",
      revision: 1,
      contentHash: "h1",
      toolName: "poe2_inspect_build",
      params: { view: "notes" },
    };

    const gate = createDeferred<void>();
    let computeCount = 0;
    const leader = cache.getOrCompute(key, async () => {
      computeCount += 1;
      await gate.promise;
      return { payload: { items: ["a"] } };
    });
    const follower1 = cache.getOrCompute(key, async () => {
      computeCount += 1;
      return { payload: { items: ["unexpected"] } };
    });
    const follower2 = cache.getOrCompute(key, async () => {
      computeCount += 1;
      return { payload: { items: ["unexpected"] } };
    });
    assert.equal(cache.stats().inflight, 1);
    gate.resolve();
    const [r1, r2, r3] = await Promise.all([leader, follower1, follower2]);
    assert.equal(computeCount, 1);
    assert.equal(cache.stats().inflight, 0);
    assert.equal(cache.stats().entries, 1);
    assert.notEqual(r1, r2);
    assert.notEqual(r2, r3);
    assert.deepEqual(r1, { payload: { items: ["a"] } });
    assert.deepEqual(r2, { payload: { items: ["a"] } });
    assert.deepEqual(r3, { payload: { items: ["a"] } });

    // Failure rejects all singleflight waiters, cleans inflight, and is never cached.
    const failKey = { ...key, params: { view: "skills" } };
    const failGate = createDeferred<void>();
    let failAttempts = 0;
    const f1 = cache.getOrCompute(failKey, async () => {
      failAttempts += 1;
      await failGate.promise;
      throw new Error("transient engine failure");
    });
    const f2 = cache.getOrCompute(failKey, async () => {
      failAttempts += 1;
      return { ok: true };
    });
    failGate.resolve();
    await assert.rejects(() => f1, /transient engine failure/);
    await assert.rejects(() => f2, /transient engine failure/);
    assert.equal(failAttempts, 1);
    assert.equal(cache.stats().inflight, 0);
    assert.equal(cache.get(failKey), null);

    const recovered = await cache.getOrCompute(failKey, async () => {
      failAttempts += 1;
      return { recovered: true };
    });
    assert.equal(failAttempts, 2);
    assert.deepEqual(recovered, { recovered: true });

    // clear() mid-flight prevents stale completion from repopulating cache.
    const clearKey = { ...key, params: { view: "tree" } };
    const clearGate = createDeferred<void>();
    const inflightBeforeClear = cache.getOrCompute(clearKey, async () => {
      await clearGate.promise;
      return { stale: true };
    });
    cache.clear();
    clearGate.resolve();
    await inflightBeforeClear;
    assert.equal(cache.stats().entries, 0);
    assert.equal(cache.get(clearKey), null);
  });

  it("clears inflight on synchronous compute throws and guards circular params and BigInt values", async () => {
    const cache = new ReadOnlyResultCache({ maxEntries: 8, ttlMs: 60_000 });
    const syncKey = {
      userId: "u1",
      buildId: "b1",
      revision: 1,
      contentHash: "h1",
      toolName: "poe2_inspect_build",
      params: { view: "config" },
    };

    // Synchronous throw before returning a Promise must not leave a zombie inflight entry.
    let attempts = 0;
    await assert.rejects(
      () =>
        cache.getOrCompute(syncKey, () => {
          attempts += 1;
          throw new Error("sync boom");
        }),
      /sync boom/,
    );
    assert.equal(attempts, 1);
    assert.equal(cache.stats().inflight, 0);
    assert.equal(cache.get(syncKey), null);

    const recovered = await cache.getOrCompute(syncKey, async () => {
      attempts += 1;
      return { recovered: true };
    });
    assert.equal(attempts, 2);
    assert.deepEqual(recovered, { recovered: true });

    // Circular params canonicalize safely without RangeError.
    const cyclicObj: Record<string, unknown> = { label: "root" };
    cyclicObj.self = cyclicObj;
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    assert.equal(canonicalizeJsonValue(cyclicObj), '{"label":"root","self":"[Circular]"}');
    assert.equal(canonicalizeJsonValue(cyclicArr), '["[Circular]"]');

    // BigInt in computed payload does not crash putByKey; skips cache write cleanly.
    const bigIntKey = { ...syncKey, params: { view: "summary", cyclic: cyclicObj } };
    const bigRes = await cache.getOrCompute(bigIntKey, async () => ({ count: 42n }));
    assert.equal(bigRes.count, 42n);
    assert.equal(cache.get(bigIntKey), null);
  });
});

describe("MCP HTTP read-only result caching, tenant isolation, commit invalidation, and singleflight", () => {
  it("hits cache with zero engine calls, bypasses a busy pool, isolates tenants, and skips caching errors", async () => {
    const h = await startInstrumentedCacheServer();
    try {
      // 1. Failure is never cached: first list_items fails, second succeeds, third hits cache.
      h.failNextListItems = true;
      const errItems = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "items",
      });
      assert.equal(errItems.isError, true);
      assert.equal(h.rpcCounts.get("list_items") ?? 0, 1);

      const okItems1 = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "items",
      });
      assert.equal(okItems1.isError, false);
      assert.ok(JSON.stringify(okItems1.payload).includes("Doom Bow"));
      assert.equal(h.rpcCounts.get("list_items") ?? 0, 2);

      const okItems2 = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "items",
      });
      assert.equal(okItems2.isError, false);
      assert.equal(h.rpcCounts.get("list_items") ?? 0, 2);

      const okNotes1 = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "notes",
      });
      assert.equal(okNotes1.isError, false);
      assert.equal(okNotes1.payload.text, "Tenant A baseline notes");
      assert.equal(h.rpcCounts.get("get_notes") ?? 0, 1);

      const diagFirst = await callModernTool(h.server, "token-alice", "poe2_diagnose_build", {
        build_id: "shared-id",
        overcap: 15,
      });
      assert.equal(diagFirst.isError, false);
      const diagCountAfterFirst = h.rpcCounts.get("eval_honest_dehydration") ?? 0;

      // 2. While Bob holds the single engine slot (poolSize=1), Alice's cached inspect & diagnose
      //    bypass both build lock and enginePool with zero engine calls.
      h.holdNotesGate = createDeferred<void>();
      h.notesEntered = createDeferred<void>();
      const bobHoldingSlot = callModernTool(h.server, "token-bob", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "notes",
      });
      await h.notesEntered.promise;
      assert.equal(h.server.services.enginePool.stats().active, 1);

      const notesBeforeBypass = h.rpcCounts.get("get_notes") ?? 0;
      const bypassNotes = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "notes",
      });
      const bypassDiag = await callModernTool(h.server, "token-alice", "poe2_diagnose_build", {
        build_id: "shared-id",
        overcap: 15,
      });
      assert.equal(bypassNotes.isError, false);
      assert.equal(bypassNotes.payload.text, "Tenant A baseline notes");
      assert.equal(bypassDiag.isError, false);
      assert.equal(h.rpcCounts.get("get_notes") ?? 0, notesBeforeBypass);
      assert.equal(h.rpcCounts.get("eval_honest_dehydration") ?? 0, diagCountAfterFirst);

      // 3. Cross-tenant isolation: Bob receives Bob's notes for the same build_id, never Alice's.
      h.holdNotesGate.resolve();
      const bobNotes = await bobHoldingSlot;
      h.holdNotesGate = null;
      h.notesEntered = null;
      assert.equal(bobNotes.isError, false);
      assert.equal(bobNotes.payload.text, "Tenant B baseline notes");
      assert.ok(h.server.services.resultCache.stats().entries >= 4);
    } finally {
      await h.server.close();
      assert.equal(h.server.services.resultCache.stats().entries, 0);
      assert.equal(h.server.services.resultCache.stats().inflight, 0);
      fs.rmSync(h.dir, { recursive: true, force: true });
    }
  });

  it("coalesces concurrent inspect/diagnose calls and invalidates cache after what_if commit", async () => {
    const h = await startInstrumentedCacheServer();
    try {
      // 1. Concurrent singleflight on poe2_inspect_build (4 identical calls -> 1 RPC).
      h.holdNotesGate = createDeferred<void>();
      h.notesEntered = createDeferred<void>();
      const burstInspect = [
        callModernTool(h.server, "token-alice", "poe2_inspect_build", {
          build_id: "shared-id",
          view: "notes",
        }),
        callModernTool(h.server, "token-alice", "poe2_inspect_build", {
          build_id: "shared-id",
          view: "notes",
        }),
        callModernTool(h.server, "token-alice", "poe2_inspect_build", {
          build_id: "shared-id",
          view: "notes",
        }),
        callModernTool(h.server, "token-alice", "poe2_inspect_build", {
          build_id: "shared-id",
          view: "notes",
        }),
      ];
      await h.notesEntered.promise;
      h.holdNotesGate.resolve();
      const burstInspectResults = await Promise.all(burstInspect);
      h.holdNotesGate = null;
      h.notesEntered = null;
      for (const res of burstInspectResults) {
        assert.equal(res.isError, false);
        assert.equal(res.payload.text, "Tenant A baseline notes");
      }
      assert.equal(h.rpcCounts.get("get_notes") ?? 0, 1);

      // 2. Concurrent singleflight on poe2_diagnose_build (2 identical calls -> 1 RPC).
      h.holdDiagnoseGate = createDeferred<void>();
      h.diagnoseEntered = createDeferred<void>();
      const diagBurst = [
        callModernTool(h.server, "token-alice", "poe2_diagnose_build", {
          build_id: "shared-id",
          overcap: 15,
        }),
        callModernTool(h.server, "token-alice", "poe2_diagnose_build", {
          build_id: "shared-id",
          overcap: 15,
        }),
      ] as const;
      await h.diagnoseEntered.promise;
      h.holdDiagnoseGate.resolve();
      const [diag1, diag2] = await Promise.all(diagBurst);
      h.holdDiagnoseGate = null;
      h.diagnoseEntered = null;
      assert.equal(diag1.isError, false);
      assert.equal(diag2.isError, false);
      assert.equal(h.rpcCounts.get("eval_honest_dehydration") ?? 0, 1);

      // 3. Auto-invalidation after poe2_what_if(commit: true) increments revision & contentHash.
      const itemsRev1 = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "items",
      });
      assert.equal(itemsRev1.isError, false);
      assert.ok(JSON.stringify(itemsRev1.payload).includes("Doom Bow"));
      const listItemsAfterRev1 = h.rpcCounts.get("list_items") ?? 0;

      const commitRes = await callModernTool(h.server, "token-alice", "poe2_what_if", {
        build_id: "shared-id",
        action: "equip",
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(commitRes.isError, false);
      assert.equal(commitRes.payload.committed, true);
      assert.equal(commitRes.payload.revision, 2);

      const itemsRev2 = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "items",
      });
      assert.equal(itemsRev2.isError, false);
      assert.ok(JSON.stringify(itemsRev2.payload).includes("Storm Bow"));
      assert.ok((h.rpcCounts.get("list_items") ?? 0) > listItemsAfterRev1);

      const diagRev2 = await callModernTool(h.server, "token-alice", "poe2_diagnose_build", {
        build_id: "shared-id",
        overcap: 15,
      });
      assert.equal(diagRev2.isError, false);
      assert.equal(h.rpcCounts.get("eval_honest_dehydration") ?? 0, 2);
      assert.ok(JSON.stringify(diagRev2.payload).includes("135000"));
    } finally {
      await h.server.close();
      assert.equal(h.server.services.resultCache.stats().entries, 0);
      fs.rmSync(h.dir, { recursive: true, force: true });
    }
  });

  it("skips caching transient [summary-degraded] and [diagnose-degraded] responses until recovery", async () => {
    const h = await startInstrumentedCacheServer();
    try {
      // 1. Transient get_engine_diagnostics failure -> [summary-degraded], not cached.
      h.failNextEngineDiag = true;
      const degSummary = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "summary",
      });
      assert.equal(degSummary.isError, false);
      assert.ok(JSON.stringify(degSummary.payload).includes("[summary-degraded]"));
      const statsCountAfterDeg = h.rpcCounts.get("get_stats") ?? 0;

      // Next summary call recomputes cleanly (no degraded warning) and caches.
      const healthySummary = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "summary",
      });
      assert.equal(healthySummary.isError, false);
      assert.ok(!JSON.stringify(healthySummary.payload).includes("[summary-degraded]"));
      const statsCountAfterHealthy = h.rpcCounts.get("get_stats") ?? 0;
      assert.ok(statsCountAfterHealthy > statsCountAfterDeg);

      // Third summary call hits cache (zero additional get_stats RPCs).
      const cachedSummary = await callModernTool(h.server, "token-alice", "poe2_inspect_build", {
        build_id: "shared-id",
        view: "summary",
      });
      assert.equal(cachedSummary.isError, false);
      assert.equal(h.rpcCounts.get("get_stats") ?? 0, statsCountAfterHealthy);

      // 2. Transient node_power failure -> [diagnose-degraded], not cached.
      h.failNextNodePower = true;
      const degDiag = await callModernTool(h.server, "token-alice", "poe2_diagnose_build", {
        build_id: "shared-id",
        node_power: true,
      });
      assert.equal(degDiag.isError, false);
      assert.ok(JSON.stringify(degDiag.payload).includes("[diagnose-degraded]"));
      const nodePowerAfterDeg = h.rpcCounts.get("node_power") ?? 0;
      assert.equal(nodePowerAfterDeg, 1);

      // Next diagnose call recomputes node_power cleanly and caches.
      const healthyDiag = await callModernTool(h.server, "token-alice", "poe2_diagnose_build", {
        build_id: "shared-id",
        node_power: true,
      });
      assert.equal(healthyDiag.isError, false);
      assert.ok(!JSON.stringify(healthyDiag.payload).includes("[diagnose-degraded]"));
      assert.equal(h.rpcCounts.get("node_power") ?? 0, 2);

      // Third diagnose call hits cache (zero additional node_power RPCs).
      const cachedDiag = await callModernTool(h.server, "token-alice", "poe2_diagnose_build", {
        build_id: "shared-id",
        node_power: true,
      });
      assert.equal(cachedDiag.isError, false);
      assert.equal(h.rpcCounts.get("node_power") ?? 0, 2);
    } finally {
      await h.server.close();
      assert.equal(h.server.services.resultCache.stats().entries, 0);
      fs.rmSync(h.dir, { recursive: true, force: true });
    }
  });
});
