// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, isRecord, POB2_ENV_KEYS } from "@pob4agents/core";
import {
  type AuthMiddleware,
  createOAuthRuntime,
  loadMcpServerConfig,
  loadOAuthServerConfig,
  POE2_MCP_TOOL_NAMES,
  startMcpHttpServer,
} from "../src/index.js";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

const STATIC_BEARER_AUTH: AuthMiddleware = (request) => {
  if (request.headers.get("authorization") === "Bearer identity-test-token") {
    return { ok: true, auth: { userId: "identity-user", scopes: ["mcp:tools"] } };
  }
  return {
    ok: false,
    status: 401,
    error: "invalid_token",
    errorDescription: "Unauthorized",
  };
};

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${text.slice(0, 200)}`);
  return parsed;
}

async function reserveLoopbackPort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
  const addr = probe.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function startIdentityTestServer(env: Readonly<NodeJS.ProcessEnv>): Promise<{
  readonly baseUrl: string;
  readonly resource: string;
  closeAll(): Promise<void>;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-identity-"));
  const port = await reserveLoopbackPort();
  const publicUrl = `http://127.0.0.1:${port}`;
  const fullEnv: NodeJS.ProcessEnv = {
    ...env,
    POB2_MCP_PUBLIC_URL: publicUrl,
    POB2_MCP_GITHUB_CLIENT_ID: "gh-id-test",
    POB2_MCP_GITHUB_CLIENT_SECRET: "gh-secret-test",
  };

  const config = loadMcpServerConfig({ host: "127.0.0.1", port, dataDir: dir }, fullEnv);
  const oauthConfig = loadOAuthServerConfig({ allowHttpLoopback: true }, fullEnv);
  assert.ok(oauthConfig !== null);

  const oauthRuntime = createOAuthRuntime({ dataDir: dir, oauthConfig });
  const server = await startMcpHttpServer({
    config,
    authenticateRequest: STATIC_BEARER_AUTH,
    extraRoutes: oauthRuntime.extraRoutes,
  });

  return {
    baseUrl: server.url,
    resource: `${publicUrl}/mcp`,
    async closeAll() {
      await server.close();
      oauthRuntime.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function assertServerIdentityResponses(
  baseUrl: string,
  expectedResource: string,
  expectedName: string,
  expectedTitle: string,
): Promise<void> {
  // GET /health preserves existing service contract ("pob2-mcp").
  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  const healthBody = parseJsonRecord(await healthRes.text());
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.service, "pob2-mcp");

  // Both RFC 9728 Protected Resource Metadata endpoints expose resource_name while keeping exact resource URL.
  for (const prmPath of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ]) {
    const prmRes = await fetch(`${baseUrl}${prmPath}`);
    assert.equal(prmRes.status, 200);
    const prm = parseJsonRecord(await prmRes.text());
    assert.equal(prm.resource, expectedResource);
    assert.equal(prm.resource_name, expectedTitle);
  }

  // Legacy 2025-11-25 initialize exposes serverInfo.name and serverInfo.title.
  const initRes = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: "Bearer identity-test-token",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "identity-probe", version: "1.0.0" },
      },
    }),
  });
  assert.equal(initRes.status, 200);
  const initBody = parseJsonRecord(await initRes.text());
  assert.ok(isRecord(initBody.result) && isRecord(initBody.result.serverInfo));
  assert.equal(initBody.result.serverInfo.name, expectedName);
  assert.equal(initBody.result.serverInfo.title, expectedTitle);

  // Modern 2026-07-28 server/discover stamps serverInfo with matching name and title.
  const discoverRes = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: "Bearer identity-test-token",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "server/discover",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "server/discover",
      params: { _meta: MODERN_META },
    }),
  });
  assert.equal(discoverRes.status, 200);
  const discoverBody = parseJsonRecord(await discoverRes.text());
  assert.ok(isRecord(discoverBody.result) && isRecord(discoverBody.result._meta));
  const metaServerInfo = discoverBody.result._meta["io.modelcontextprotocol/serverInfo"];
  assert.ok(isRecord(metaServerInfo));
  assert.equal(metaServerInfo.name, expectedName);
  assert.equal(metaServerInfo.title, expectedTitle);

  // All 8 poe2_* tool names remain unchanged.
  const toolsRes = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: "Bearer identity-test-token",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
      params: { _meta: MODERN_META },
    }),
  });
  assert.equal(toolsRes.status, 200);
  const toolsBody = parseJsonRecord(await toolsRes.text());
  assert.ok(isRecord(toolsBody.result) && Array.isArray(toolsBody.result.tools));
  const toolNames = toolsBody.result.tools
    .filter((t): t is Record<string, unknown> => isRecord(t))
    .map((t) => String(t.name));
  assert.deepEqual(toolNames, [...POE2_MCP_TOOL_NAMES]);
}

describe("MCP server identity configuration (POB2_MCP_SERVER_NAME / POB2_MCP_SERVER_TITLE)", () => {
  it("defaults serverName, serverTitle, and OAuth resourceName to p4a2 and handles env overrides and whitespace", () => {
    const baseOAuthEnv: NodeJS.ProcessEnv = {
      POB2_MCP_PUBLIC_URL: "https://mcp.example.com",
      POB2_MCP_GITHUB_CLIENT_ID: "gh-id",
      POB2_MCP_GITHUB_CLIENT_SECRET: "gh-secret",
    };

    const defCfg = loadMcpServerConfig({}, {});
    assert.equal(defCfg.serverName, "p4a2");
    assert.equal(defCfg.serverTitle, "p4a2");
    const defOAuth = loadOAuthServerConfig({}, baseOAuthEnv);
    assert.equal(defOAuth?.resourceName, "p4a2");

    // Blank / whitespace env values fall back cleanly to defaults and resolved serverName.
    const blankCfg = loadMcpServerConfig(
      {},
      {
        [POB2_ENV_KEYS.MCP_SERVER_NAME]: "   ",
        [POB2_ENV_KEYS.MCP_SERVER_TITLE]: "",
      },
    );
    assert.equal(blankCfg.serverName, "p4a2");
    assert.equal(blankCfg.serverTitle, "p4a2");

    // Only POB2_MCP_SERVER_NAME set -> serverTitle and OAuth resourceName inherit it.
    const nameOnlyEnv: NodeJS.ProcessEnv = {
      ...baseOAuthEnv,
      [POB2_ENV_KEYS.MCP_SERVER_NAME]: "  poe2-staging  ",
      [POB2_ENV_KEYS.MCP_SERVER_TITLE]: "   ",
    };
    const nameOnlyCfg = loadMcpServerConfig({}, nameOnlyEnv);
    assert.equal(nameOnlyCfg.serverName, "poe2-staging");
    assert.equal(nameOnlyCfg.serverTitle, "poe2-staging");
    assert.equal(loadOAuthServerConfig({}, nameOnlyEnv)?.resourceName, "poe2-staging");

    // Both POB2_MCP_SERVER_NAME and POB2_MCP_SERVER_TITLE set -> distinct trimmed values.
    const bothEnv: NodeJS.ProcessEnv = {
      ...baseOAuthEnv,
      [POB2_ENV_KEYS.MCP_SERVER_NAME]: "p4a2",
      [POB2_ENV_KEYS.MCP_SERVER_TITLE]: "  PoE2 Build Assistant  ",
    };
    const bothCfg = loadMcpServerConfig({}, bothEnv);
    assert.equal(bothCfg.serverName, "p4a2");
    assert.equal(bothCfg.serverTitle, "PoE2 Build Assistant");
    assert.equal(loadOAuthServerConfig({}, bothEnv)?.resourceName, "PoE2 Build Assistant");

    // Only POB2_MCP_SERVER_TITLE set -> serverName defaults to p4a2 while serverTitle/resourceName use title.
    const titleOnlyEnv: NodeJS.ProcessEnv = {
      ...baseOAuthEnv,
      [POB2_ENV_KEYS.MCP_SERVER_TITLE]: "PoE2 Display Only",
    };
    const titleOnlyCfg = loadMcpServerConfig({}, titleOnlyEnv);
    assert.equal(titleOnlyCfg.serverName, "p4a2");
    assert.equal(titleOnlyCfg.serverTitle, "PoE2 Display Only");
    assert.equal(loadOAuthServerConfig({}, titleOnlyEnv)?.resourceName, "PoE2 Display Only");

    // Explicit overrides.resourceName is decoupled from unrelated bad env POB2_MCP_SERVER_NAME.
    const decoupledOAuth = loadOAuthServerConfig(
      { resourceName: "Explicit" },
      {
        ...baseOAuthEnv,
        [POB2_ENV_KEYS.MCP_SERVER_NAME]: "bad name",
      },
    );
    assert.equal(decoupledOAuth?.resourceName, "Explicit");

    // Max-length boundaries (64 for serverName, 128 for serverTitle) succeed.
    const maxName = "a".repeat(64);
    const maxTitle = "T".repeat(128);
    const maxCfg = loadMcpServerConfig(
      {},
      {
        [POB2_ENV_KEYS.MCP_SERVER_NAME]: maxName,
        [POB2_ENV_KEYS.MCP_SERVER_TITLE]: maxTitle,
      },
    );
    assert.equal(maxCfg.serverName, maxName);
    assert.equal(maxCfg.serverTitle, maxTitle);
  });

  it("rejects illegal control characters, whitespace in serverName, and oversized names or titles", () => {
    const baseOAuthEnv: NodeJS.ProcessEnv = {
      POB2_MCP_PUBLIC_URL: "https://mcp.example.com",
      POB2_MCP_GITHUB_CLIENT_ID: "gh-id",
      POB2_MCP_GITHUB_CLIENT_SECRET: "gh-secret",
    };

    for (const badName of [
      "bad name",
      "bad\tname",
      "\n",
      "\r\n",
      "\t",
      "p4a2\n",
      "p4a2\r\nX-Inject: 1",
      "p4a2\u0000",
      "p4a2\u009b",
      "p4a2\u2028line",
      "a".repeat(65),
    ]) {
      assert.throws(
        () => loadMcpServerConfig({}, { [POB2_ENV_KEYS.MCP_SERVER_NAME]: badName }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
        `Expected POE2-INVALID-ARGS for serverName=${JSON.stringify(badName)}`,
      );
      assert.throws(
        () => loadMcpServerConfig({ serverName: badName }, {}),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
    }

    for (const badTitle of [
      "\n",
      "\r\n",
      "\t",
      "Title\nInject",
      "Title\r\nX-Inject: 1",
      "Title\u0000Null",
      "Title\u009bCsi",
      "Title\u2029Sep",
      "t".repeat(129),
    ]) {
      assert.throws(
        () => loadMcpServerConfig({}, { [POB2_ENV_KEYS.MCP_SERVER_TITLE]: badTitle }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
        `Expected POE2-INVALID-ARGS for serverTitle=${JSON.stringify(badTitle)}`,
      );
      assert.throws(
        () => loadOAuthServerConfig({ resourceName: badTitle }, baseOAuthEnv),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.message.includes("resourceName") &&
          !err.message.includes(POB2_ENV_KEYS.MCP_SERVER_TITLE),
      );
    }

    for (const blankResourceName of ["", "   "]) {
      assert.throws(
        () => loadOAuthServerConfig({ resourceName: blankResourceName }, baseOAuthEnv),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.message.includes("resourceName") &&
          !err.message.includes(POB2_ENV_KEYS.MCP_SERVER_TITLE),
      );
    }
  });

  it("serves default p4a2 and env-overridden serverInfo and RFC 9728 resource_name end-to-end", async () => {
    const cases: readonly {
      readonly env: Readonly<NodeJS.ProcessEnv>;
      readonly expectedName: string;
      readonly expectedTitle: string;
    }[] = [
      { env: {}, expectedName: "p4a2", expectedTitle: "p4a2" },
      {
        env: { [POB2_ENV_KEYS.MCP_SERVER_NAME]: "p4a2-beta" },
        expectedName: "p4a2-beta",
        expectedTitle: "p4a2-beta",
      },
      {
        env: {
          [POB2_ENV_KEYS.MCP_SERVER_NAME]: "p4a2-custom",
          [POB2_ENV_KEYS.MCP_SERVER_TITLE]: "PoE2 Custom App",
        },
        expectedName: "p4a2-custom",
        expectedTitle: "PoE2 Custom App",
      },
    ];

    for (const testCase of cases) {
      const running = await startIdentityTestServer(testCase.env);
      try {
        await assertServerIdentityResponses(
          running.baseUrl,
          running.resource,
          testCase.expectedName,
          testCase.expectedTitle,
        );
      } finally {
        await running.closeAll();
      }
    }
  });
});
