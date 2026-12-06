// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import {
  type AccessLogEntry,
  formatAccessLogLine,
  inspectMcpResponsePayload,
} from "../src/http/access_log.js";
import {
  formatToolSuccess,
  loadMcpServerConfig,
  type McpEngineWorker,
  startMcpHttpServer,
} from "../src/index.js";
import { formatToolError } from "../src/security.js";
import {
  BUILD_A_XML,
  callModernTool,
  createStatefulTestWorker,
  STORM_BOW_TEXT,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

function createLatch(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolveFn!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

describe("Access-log sink resilience, legacy shutdown settlement, log allowlists, and truncation fidelity", () => {
  it("guards throwing onAccessLog sinks without crashing or dropping HTTP responses", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-sink-guard-"));
    const errors: string[] = [];
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);

    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
      onAccessLog: () => {
        throw new Error("sink exploded");
      },
      onError: (err) => errors.push(err.message),
    });

    try {
      const res = await callModernTool(server, "token-alice", "poe2_ground", {
        query: "Spirit",
        limit: 1,
      });
      assert.equal(res.isError, false);
      assert.ok(errors.some((m) => m.includes("sink exploded")));
      assert.equal(rejections.length, 0);
    } finally {
      process.off("unhandledRejection", onRejection);
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("settles in-flight blocked legacy tool calls promptly on server.close() without hanging", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-legacy-close-"));
    const toolStarted = createLatch();
    const releaseTool = createLatch();
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id): McpEngineWorker => {
        const base = createStatefulTestWorker(id);
        return {
          ...base,
          loadClient: {
            ...base.loadClient,
            async call(method, params) {
              if (method === "import_code") {
                toolStarted.resolve();
                await releaseTool.promise;
              }
              return base.loadClient.call(method, params);
            },
          },
        };
      },
    });

    try {
      const inflightReq = fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer token-alice",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "poe2_import_build", arguments: { source: BUILD_A_XML } },
        }),
      });
      await toolStarted.promise;

      const closePromise = server.close();
      const res = await inflightReq;
      assert.equal(res.status, 503);
      releaseTool.resolve();
      await closePromise;
    } finally {
      releaseTool.resolve();
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces path/protocol/method/tool allowlists, normalizes SyntaxError, and inspects batch JSON-RPC arrays", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-allowlist-"));
    const logs: AccessLogEntry[] = [];
    const errors: string[] = [];
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
      onAccessLog: (entry) => logs.push(entry),
      onError: (err) => errors.push(err.message),
    });

    try {
      // Unmatched 404 path must log "<unmatched>" and never leak path segments.
      const res404 = await fetch(`${server.url}/secret-token-xyz/probe`);
      assert.equal(res404.status, 404);
      const log404 = logs.at(-1);
      assert.ok(log404 !== undefined);
      assert.equal(log404.path, "<unmatched>");

      // Modern 2026-07-28 server/discover logs rpcMethod="server/discover" (never "<unknown>").
      const discoverRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer token-alice",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "server/discover",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "server/discover",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      });
      assert.equal(discoverRes.status, 200);
      const discoverLog = logs.at(-1);
      assert.ok(discoverLog !== undefined);
      assert.equal(discoverLog.protocolVersion, "2026-07-28");
      assert.equal(discoverLog.rpcMethod, "server/discover");
      assert.equal(discoverLog.isError, false);

      // Unknown protocolVersion, rpcMethod, and toolName normalize to "<unknown>".
      const unknownCall = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer token-alice",
          "mcp-protocol-version": "9999-99-99-secret",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "custom/secret_method",
          params: {},
        }),
      });
      assert.equal(unknownCall.status, 400);
      const unknownMethodLog = logs.at(-1);
      assert.ok(unknownMethodLog !== undefined);
      assert.equal(unknownMethodLog.protocolVersion, "<unknown>");
      assert.equal(unknownMethodLog.rpcMethod, "<unknown>");

      const unknownTool = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer token-alice",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "evil_secret_tool_name", arguments: {} },
        }),
      });
      assert.equal(unknownTool.status, 200);
      const unknownToolLog = logs.at(-1);
      assert.ok(unknownToolLog !== undefined);
      assert.equal(unknownToolLog.rpcMethod, "tools/call");
      assert.equal(unknownToolLog.toolName, "<unknown>");

      // Malformed JSON in legacy POST normalizes SyntaxError without echoing body fragment.
      const malformedRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer token-alice",
        },
        body: '{"malformed_secret_fragment":',
      });
      assert.equal(malformedRes.status, 400);
      assert.ok(errors.some((m) => m === "Invalid JSON request body"));
      assert.ok(errors.every((m) => !m.includes("malformed_secret_fragment")));

      const allLogText = logs.map((e) => formatAccessLogLine(e)).join("\n");
      for (const secret of [
        "secret-token-xyz",
        "9999-99-99-secret",
        "secret_method",
        "evil_secret_tool_name",
      ]) {
        assert.ok(!allLogText.includes(secret), `Access log leaked '${secret}'`);
      }

      // Batch JSON-RPC response inspection flags any error element and passes all-ok arrays.
      const batchOk = inspectMcpResponsePayload(
        200,
        "application/json",
        JSON.stringify([
          { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }] } },
          { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "{}" }] } },
        ]),
      );
      assert.deepEqual(batchOk, { isError: false, errorCode: null });

      const batchErr = inspectMcpResponsePayload(
        200,
        "application/json",
        JSON.stringify([
          { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }] } },
          {
            jsonrpc: "2.0",
            id: 2,
            result: {
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    ok: false,
                    error: { code: "POE2-INVALID-ARGS", message: "bad" },
                  }),
                },
              ],
            },
          },
        ]),
      );
      assert.deepEqual(batchErr, { isError: true, errorCode: "POE2-INVALID-ARGS" });
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("omits oversized tradeUrl intact, preserves committed:true on tight fallback, and trims escaped errors in one pass", async () => {
    const longUrl = `https://www.pathofexile.com/trade2/search/poe2/Standard?q=${"a".repeat(260)}`;
    const truncSmall = formatToolSuccess(
      { ok: true, tradeUrl: longUrl, extra: "x".repeat(600) },
      220,
    );
    const smallBlock = truncSmall.content[0];
    assert.ok(smallBlock !== undefined && smallBlock.type === "text");
    assert.ok(Buffer.byteLength(smallBlock.text, "utf8") <= 220);
    const parsedSmall: unknown = JSON.parse(smallBlock.text);
    assert.ok(isRecord(parsedSmall));
    assert.equal(parsedSmall.tradeUrl, undefined);

    const truncLarge = formatToolSuccess(
      { ok: true, tradeUrl: longUrl, extra: "x".repeat(2000) },
      1024,
    );
    const largeBlock = truncLarge.content[0];
    assert.ok(largeBlock !== undefined && largeBlock.type === "text");
    assert.ok(Buffer.byteLength(largeBlock.text, "utf8") <= 1024);
    const parsedLarge: unknown = JSON.parse(largeBlock.text);
    assert.ok(isRecord(parsedLarge));
    assert.equal(parsedLarge.tradeUrl, longUrl);

    // Single-pass escaped error trimming fits strictly within tight byte limit.
    const escapedErr = formatToolError(new Error(`"\\`.repeat(200)), 128);
    const errBlock = escapedErr.content[0];
    assert.ok(errBlock !== undefined && errBlock.type === "text");
    assert.ok(Buffer.byteLength(errBlock.text, "utf8") <= 128);
    assert.ok(isRecord(JSON.parse(errBlock.text)));

    // Tight commit fallback preserves committed: true while staying <= limit.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-commit-flag-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config: { ...config, maxResponseBytes: 170 },
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });
    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const cacheFiles = fs.readdirSync(path.join(dir, "builds"));
      const rawCache: unknown = JSON.parse(
        fs.readFileSync(path.join(dir, "builds", cacheFiles[0] ?? ""), "utf8"),
      );
      assert.ok(isRecord(rawCache));
      const buildId = String(rawCache.buildId ?? "");

      const committed = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(committed.isError, false);
      assert.equal(committed.payload.truncated, true);
      assert.equal(committed.payload.committed, true);
      const rpcResult = committed.rawRpc.result;
      assert.ok(isRecord(rpcResult) && Array.isArray(rpcResult.content));
      const block = rpcResult.content[0];
      assert.ok(isRecord(block) && typeof block.text === "string");
      assert.ok(Buffer.byteLength(block.text, "utf8") <= 170);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
