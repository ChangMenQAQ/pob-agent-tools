// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import {
  DEFAULT_MCP_RATE_LIMIT_PER_MIN,
  DEFAULT_MCP_RATE_LIMIT_USER_PER_MIN,
} from "../src/config.js";
import type { AccessLogEntry } from "../src/http/access_log.js";
import {
  classifyMcpHeaderOnlyRateLimitBucket,
  classifyMcpParsedBodyRateLimitBucket,
  computeUserHandshakeRateLimit,
} from "../src/http/rate_limit.js";
import { loadMcpServerConfig, startMcpHttpServer } from "../src/index.js";
import {
  callModernTool,
  createStatefulTestWorker,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

async function postJsonMcp(
  url: string,
  token: string,
  body: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<Response> {
  return fetch(`${url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token}`,
      ...extraHeaders,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("Per-user dual-bucket MCP rate limiting and default limits", () => {
  it("uses updated 240/600 default rate limits, supports >=1000/2000 bounds, and computes handshake bucket", () => {
    assert.equal(DEFAULT_MCP_RATE_LIMIT_USER_PER_MIN, 240);
    assert.equal(DEFAULT_MCP_RATE_LIMIT_PER_MIN, 600);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-rl-cfg-"));
    try {
      const defaults = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
      assert.equal(defaults.rateLimitUserPerMin, 240);
      assert.equal(defaults.rateLimitMcpPerMin, 600);

      const high = loadMcpServerConfig(
        { host: "127.0.0.1", port: 0, dataDir: dir },
        {
          POB2_MCP_RATE_LIMIT_USER_PER_MIN: "1000",
          POB2_MCP_RATE_LIMIT_MCP_PER_MIN: "2000",
        },
      );
      assert.equal(high.rateLimitUserPerMin, 1000);
      assert.equal(high.rateLimitMcpPerMin, 2000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    assert.equal(computeUserHandshakeRateLimit(2), 300);
    assert.equal(computeUserHandshakeRateLimit(5), 300);
    assert.equal(computeUserHandshakeRateLimit(60), 360);
    assert.equal(computeUserHandshakeRateLimit(240), 1440);

    // Pure classifier checks for header fast-path and spoofing/batch/unparseable fail-closed rules.
    assert.equal(classifyMcpHeaderOnlyRateLimitBucket("GET", null), "handshake");
    assert.equal(classifyMcpHeaderOnlyRateLimitBucket("DELETE", null), "handshake");
    assert.equal(classifyMcpHeaderOnlyRateLimitBucket("POST", "tools/call"), "tool_call");
    assert.equal(classifyMcpHeaderOnlyRateLimitBucket("POST", "tools/list"), null);
    assert.equal(classifyMcpHeaderOnlyRateLimitBucket("POST", null), null);
    assert.equal(
      classifyMcpParsedBodyRateLimitBucket("tools/list", {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
      }),
      "tool_call",
    );
    assert.equal(
      classifyMcpParsedBodyRateLimitBucket(null, [
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { jsonrpc: "2.0", id: 2, method: "tools/call" },
      ]),
      "tool_call",
    );
    assert.equal(classifyMcpParsedBodyRateLimitBucket(null, undefined), "tool_call");
  });

  it("handles 30+ stateless Gemini handshakes interleaved with real tools/call without 429 under tight user limit", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-gemini-burst-"));
    const config = loadMcpServerConfig(
      {
        host: "127.0.0.1",
        port: 0,
        dataDir: dir,
        rateLimitMcpPerMin: 600,
        rateLimitUserPerMin: 5,
      },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      // Simulate 5 tool turns where stateless Gemini emits 6+ handshake/probe calls per turn (32+ total).
      for (let turn = 0; turn < 5; turn += 1) {
        const initRes = await postJsonMcp(server.url, "token-alice", {
          jsonrpc: "2.0",
          id: turn * 10 + 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "gemini-stateless", version: "1.0" },
          },
        });
        assert.equal(initRes.status, 200);

        const notifRes = await postJsonMcp(server.url, "token-alice", {
          jsonrpc: "2.0",
          method: "notifications/initialized",
        });
        assert.equal(notifRes.status, 202);

        const getProbe = await fetch(`${server.url}/mcp`, {
          method: "GET",
          headers: { authorization: "Bearer token-alice" },
        });
        assert.equal(getProbe.status, 405);

        const deleteProbe = await fetch(`${server.url}/mcp`, {
          method: "DELETE",
          headers: { authorization: "Bearer token-alice" },
        });
        assert.equal(deleteProbe.status, 405);

        const listRes = await postJsonMcp(server.url, "token-alice", {
          jsonrpc: "2.0",
          id: turn * 10 + 2,
          method: "tools/list",
          params: {},
        });
        assert.equal(listRes.status, 200);

        const pingRes = await postJsonMcp(server.url, "token-alice", {
          jsonrpc: "2.0",
          id: turn * 10 + 3,
          method: "ping",
          params: {},
        });
        assert.equal(pingRes.status, 200);

        const discoverRes = await postJsonMcp(
          server.url,
          "token-alice",
          {
            jsonrpc: "2.0",
            id: turn * 10 + 4,
            method: "server/discover",
            params: { _meta: MODERN_META },
          },
          {
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "server/discover",
          },
        );
        assert.equal(discoverRes.status, 200);

        // Interleaved real tools/call (5 total, matching rateLimitUserPerMin=5).
        const toolRes = await callModernTool(server, "token-alice", "poe2_ground", {
          query: "Spirit",
          limit: 1,
        });
        assert.equal(toolRes.isError, false);
      }
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces tight user tool_call limit on tools/call, batches, spoofed headers, and unparseable POSTs while keeping handshakes isolated", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-tool-limit-"));
    const logs: AccessLogEntry[] = [];
    const customOrigin = "https://gemini.google.com";
    const config = loadMcpServerConfig(
      {
        host: "127.0.0.1",
        port: 0,
        dataDir: dir,
        corsOrigin: customOrigin,
        rateLimitMcpPerMin: 600,
        rateLimitUserPerMin: 2,
      },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
      onAccessLog: (entry) => logs.push(entry),
    });

    try {
      // Alice: 2 real tools/call succeed; 3rd returns 429 user_rate_limit_exceeded.
      const call1 = await callModernTool(server, "token-alice", "poe2_ground", {
        query: "Spirit",
        limit: 1,
      });
      assert.equal(call1.isError, false);

      const call2 = await postJsonMcp(server.url, "token-alice", {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "poe2_ground", arguments: { query: "Spirit", limit: 1 } },
      });
      assert.equal(call2.status, 200);

      const call3 = await postJsonMcp(
        server.url,
        "token-alice",
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "poe2_ground",
            arguments: { query: "Spirit", limit: 1 },
            _meta: MODERN_META,
          },
        },
        {
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "poe2_ground",
        },
      );
      assert.equal(call3.status, 429);
      assert.equal(call3.headers.get("access-control-allow-origin"), customOrigin);
      assert.ok(Number.parseInt(call3.headers.get("retry-after") ?? "0", 10) >= 1);
      const call3Body: unknown = JSON.parse(await call3.text());
      assert.ok(isRecord(call3Body));
      assert.equal(call3Body.error, "user_rate_limit_exceeded");
      const limitedLog = logs.at(-1);
      assert.ok(limitedLog !== undefined);
      assert.equal(limitedLog.status, 429);
      assert.equal(limitedLog.errorCode, "user_rate_limit_exceeded");
      assert.equal(limitedLog.rpcMethod, "tools/call");

      // Spoofed Mcp-Method: tools/list carrying a tools/call body cannot bypass the exhausted tool_call bucket.
      const spoofed = await postJsonMcp(
        server.url,
        "token-alice",
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "poe2_ground", arguments: { query: "Spirit", limit: 1 } },
        },
        { "mcp-method": "tools/list" },
      );
      assert.equal(spoofed.status, 429);

      // JSON-RPC batch containing tools/call is also blocked once tool_call bucket is exhausted.
      const batch = await postJsonMcp(server.url, "token-alice", [
        { jsonrpc: "2.0", id: 5, method: "tools/list", params: {} },
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "poe2_ground", arguments: { query: "Spirit", limit: 1 } },
        },
      ]);
      assert.equal(batch.status, 429);

      // Unparseable POST also fails closed to the exhausted tool_call bucket.
      const unparseable = await postJsonMcp(server.url, "token-alice", "{broken_json");
      assert.equal(unparseable.status, 429);

      // Alice's handshake bucket remains unaffected even while her tool_call bucket is exhausted.
      const listAfterExhaust = await postJsonMcp(server.url, "token-alice", {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/list",
        params: {},
      });
      assert.equal(listAfterExhaust.status, 200);

      // Bob's tool_call bucket is isolated from Alice.
      const bobCall = await callModernTool(server, "token-bob", "poe2_ground", {
        query: "Spirit",
        limit: 1,
      });
      assert.equal(bobCall.isError, false);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks handshake floods exceeding the per-user handshake bucket with 429 user_rate_limit_exceeded", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-handshake-flood-"));
    const config = loadMcpServerConfig(
      {
        host: "127.0.0.1",
        port: 0,
        dataDir: dir,
        rateLimitMcpPerMin: 1000,
        rateLimitUserPerMin: 2,
      },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const handshakeCap = computeUserHandshakeRateLimit(config.rateLimitUserPerMin);
      assert.equal(handshakeCap, 300);

      // Consume all 300 handshake slots in small concurrent waves to keep the test fast and deterministic.
      let completed = 0;
      while (completed < handshakeCap) {
        const batchSize = Math.min(25, handshakeCap - completed);
        const statuses = await Promise.all(
          Array.from({ length: batchSize }, () =>
            fetch(`${server.url}/mcp`, {
              method: "GET",
              headers: { authorization: "Bearer token-alice" },
            }).then((r) => r.status),
          ),
        );
        for (const status of statuses) {
          assert.equal(status, 405);
        }
        completed += batchSize;
      }

      // Request #301 exceeds the handshake flood cap -> 429 user_rate_limit_exceeded.
      const flooded = await fetch(`${server.url}/mcp`, {
        method: "GET",
        headers: { authorization: "Bearer token-alice" },
      });
      assert.equal(flooded.status, 429);
      assert.ok(Number.parseInt(flooded.headers.get("retry-after") ?? "0", 10) >= 1);
      const body: unknown = JSON.parse(await flooded.text());
      assert.ok(isRecord(body));
      assert.equal(body.error, "user_rate_limit_exceeded");
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
