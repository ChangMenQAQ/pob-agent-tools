// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, isRecord } from "@pob4agents/core";
import { type AccessLogEntry, formatAccessLogLine } from "../src/http/access_log.js";
import {
  createOAuthRuntime,
  loadMcpServerConfig,
  loadOAuthServerConfig,
  type RunningMcpHttpServer,
  startMcpHttpServer,
  validateOAuthPublicUrl,
} from "../src/index.js";
import {
  buildBindingSetCookie,
  deriveBindingCookieName,
  type OAuthLoginErrorCode,
} from "../src/oauth/routes_helpers.js";

function makePkce(): { readonly verifier: string; readonly challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

function extractHiddenInput(html: string, name: string): string {
  const re = new RegExp(`name="${name}"\\s+value="([^"]+)"`);
  const m = re.exec(html);
  assert.ok(m?.[1] !== undefined, `Missing hidden input ${name}`);
  return m[1];
}

function parseSetCookieAttributes(setCookieHeader: string): {
  readonly name: string;
  readonly value: string;
  readonly attrs: readonly string[];
} {
  const parts = setCookieHeader
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const first = parts[0] ?? "";
  const eq = first.indexOf("=");
  assert.ok(eq > 0, `Malformed Set-Cookie header: ${setCookieHeader}`);
  return {
    name: first.slice(0, eq),
    value: first.slice(eq + 1),
    attrs: parts.slice(1),
  };
}

async function assertHtmlLoginError(
  res: Response,
  logs: readonly AccessLogEntry[],
  expectedCode: OAuthLoginErrorCode,
  forbiddenEcho?: string,
): Promise<void> {
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.ok(csp.includes("default-src 'none'"));
  assert.ok(csp.includes("form-action 'self'"));
  assert.ok(!csp.includes("*"));
  const body = await res.text();
  assert.ok(body.includes("本次授权页面已失效"));
  assert.ok(body.includes("请关闭此标签页"));
  assert.ok(body.includes("Please close this tab"));
  assert.ok(body.includes(`<code>${expectedCode}</code>`));
  if (forbiddenEcho !== undefined) {
    assert.ok(!body.includes(forbiddenEcho), `HTML echoed raw input '${forbiddenEcho}'`);
  }
  const logEntry = logs.at(-1);
  assert.ok(logEntry !== undefined);
  assert.equal(logEntry.path, "/oauth/login");
  assert.equal(logEntry.status, 400);
  assert.equal(logEntry.isError, true);
  assert.equal(logEntry.errorCode, expectedCode);
}

async function assertJsonLoginError(
  res: Response,
  logs: readonly AccessLogEntry[],
  expectedCode: OAuthLoginErrorCode,
): Promise<void> {
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  const parsed: unknown = await res.json();
  assert.ok(isRecord(parsed));
  assert.equal(parsed.error, "invalid_request");
  assert.equal(parsed.error_code, expectedCode);
  assert.equal(typeof parsed.error_description, "string");
  assert.ok(String(parsed.error_description).length > 0);
  const logEntry = logs.at(-1);
  assert.ok(logEntry !== undefined);
  assert.equal(logEntry.path, "/oauth/login");
  assert.equal(logEntry.status, 400);
  assert.equal(logEntry.isError, true);
  assert.equal(logEntry.errorCode, expectedCode);
}

async function startMockGitHubIdP(): Promise<{ readonly url: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && reqUrl.pathname === "/github/token") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access_token: "gho_binding_test_secret", token_type: "bearer" }));
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/github/user") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: 7777, login: "exile-concurrent", email: "exile@example.com" }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startTestOAuthServer(params: {
  readonly dataDir: string;
  readonly idpUrl: string;
  readonly publicUrl?: string | undefined;
  readonly nowProvider?: (() => number) | undefined;
  readonly onAccessLog?: ((entry: AccessLogEntry) => void) | undefined;
}): Promise<{
  readonly server: RunningMcpHttpServer;
  readonly publicUrl: string;
  readonly clientId: string;
  readonly redirectUri: string;
  closeAll(): Promise<void>;
}> {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
  const addr = probe.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  const publicUrl = params.publicUrl ?? `http://127.0.0.1:${port}`;
  const isHttps = publicUrl.startsWith("https://");
  const config = loadMcpServerConfig(
    {
      host: "127.0.0.1",
      port,
      publicUrl,
      dataDir: params.dataDir,
      rateLimitOAuthPerMin: 500,
    },
    {},
  );
  const oauthConfig = loadOAuthServerConfig(
    {
      publicUrl,
      allowHttpLoopback: !isHttps,
      github: { clientId: "gh-id", clientSecret: "gh-secret-never-log" },
      rateLimitOAuthPerMin: 500,
    },
    {},
  );
  assert.ok(oauthConfig !== null);

  const oauthRuntime = createOAuthRuntime({
    dataDir: params.dataDir,
    oauthConfig,
    nowProvider: params.nowProvider,
    githubOverrides: {
      authorizeUrl: `${params.idpUrl}/github/authorize`,
      tokenUrl: `${params.idpUrl}/github/token`,
      userInfoUrl: `${params.idpUrl}/github/user`,
    },
  });

  const redirectUri = "https://client.example.com/oauth/cb";
  const dcr = oauthRuntime.store.registerDcrClient({
    clientName: "Concurrent Test Client",
    redirectUris: [redirectUri],
    nowMs: params.nowProvider?.() ?? Date.now(),
  });

  const server = await startMcpHttpServer({
    config,
    authenticateRequest: oauthRuntime.authenticateRequest,
    extraRoutes: oauthRuntime.extraRoutes,
    onAccessLog: params.onAccessLog,
  });

  return {
    server,
    publicUrl,
    clientId: dcr.clientId,
    redirectUri,
    async closeAll() {
      await server.close();
      oauthRuntime.close();
    },
  };
}

async function startAuthorizeFlow(
  serverUrl: string,
  clientId: string,
  redirectUri: string,
  state: string,
): Promise<{
  readonly nonce: string;
  readonly cookieName: string;
  readonly cookieValue: string;
  readonly cookiePair: string;
  readonly rawSetCookie: string;
}> {
  const pkce = makePkce();
  const authUrl = new URL("/oauth/authorize", serverUrl);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("code_challenge", pkce.challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);

  const res = await fetch(authUrl, { redirect: "manual" });
  assert.equal(res.status, 200);
  const rawSetCookie = res.headers.get("set-cookie") ?? "";
  const parsed = parseSetCookieAttributes(rawSetCookie);
  const html = await res.text();
  const nonce = extractHiddenInput(html, "nonce");
  return {
    nonce,
    cookieName: parsed.name,
    cookieValue: parsed.value,
    cookiePair: `${parsed.name}=${parsed.value}`,
    rawSetCookie,
  };
}

describe("OAuth per-flow binding cookies, HTML error pages, observability, and publicUrl root check", () => {
  it("hardens validateOAuthPublicUrl to allow only root origins and reject subpaths", () => {
    assert.equal(
      validateOAuthPublicUrl("https://mcp.example.com", false),
      "https://mcp.example.com",
    );
    assert.equal(
      validateOAuthPublicUrl("https://mcp.example.com/", false),
      "https://mcp.example.com",
    );
    assert.equal(
      validateOAuthPublicUrl("https://mcp.example.com:8443/", false),
      "https://mcp.example.com:8443",
    );
    assert.equal(validateOAuthPublicUrl("http://127.0.0.1:38420", true), "http://127.0.0.1:38420");
    assert.equal(validateOAuthPublicUrl("http://127.0.0.1:38420/", true), "http://127.0.0.1:38420");

    for (const badUrl of [
      "https://mcp.example.com/subpath",
      "https://mcp.example.com/subpath/",
      "https://mcp.example.com/oauth",
      "https://mcp.example.com//",
    ]) {
      assert.throws(
        () => validateOAuthPublicUrl(badUrl, false),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.message.includes("subpath"),
        `Expected subpath rejection for ${badUrl}`,
      );
    }
    assert.throws(
      () => validateOAuthPublicUrl("http://127.0.0.1:38420/subpath", true),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
  });

  it("derives injection-safe fixed-length per-flow cookie names and rejects legacy or malformed names", () => {
    assert.throws(() => deriveBindingCookieName(""));
    assert.throws(() => deriveBindingCookieName("   "));

    const safeFromInjection = deriveBindingCookieName("bad; Path=/\r\nSet-Cookie: evil=1");
    assert.match(safeFromInjection, /^pob2_mcp_oauth_bind_[0-9a-f]{16}$/);

    // Legacy single cookie name and injected names are strictly rejected.
    assert.throws(() => buildBindingSetCookie("pob2_mcp_oauth_bind", "tok", true));
    assert.throws(() => buildBindingSetCookie("pob2_mcp_oauth_bind_xyz", "tok", true));
    assert.throws(() =>
      buildBindingSetCookie("pob2_mcp_oauth_bind_0123456789abcdef; Evil=1", "tok", true),
    );
  });

  it("sets full HTTPS Secure attributes, isolates concurrent flows A & B, and clears only the completed flow cookie", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-oauth-concurrent-"));
    const idp = await startMockGitHubIdP();
    const wired = await startTestOAuthServer({
      dataDir: dir,
      idpUrl: idp.url,
      publicUrl: "https://mcp.example.com",
    });

    try {
      const flowA = await startAuthorizeFlow(
        wired.server.url,
        wired.clientId,
        wired.redirectUri,
        "state-flow-a",
      );
      const flowB = await startAuthorizeFlow(
        wired.server.url,
        wired.clientId,
        wired.redirectUri,
        "state-flow-b",
      );

      assert.match(flowA.cookieName, /^pob2_mcp_oauth_bind_[0-9a-f]{16}$/);
      assert.match(flowB.cookieName, /^pob2_mcp_oauth_bind_[0-9a-f]{16}$/);
      assert.notEqual(flowA.cookieName, flowB.cookieName);
      assert.equal(flowA.cookieName, deriveBindingCookieName(flowA.nonce));
      assert.equal(flowB.cookieName, deriveBindingCookieName(flowB.nonce));

      // Verify full Set-Cookie attributes on HTTPS publicUrl.
      const parsedA = parseSetCookieAttributes(flowA.rawSetCookie);
      assert.ok(parsedA.value.length >= 32);
      assert.deepEqual(parsedA.attrs, [
        "Path=/oauth",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=600",
        "Secure",
      ]);

      // Browser jar carries both flow cookies concurrently.
      const bothCookies = `${flowA.cookiePair}; ${flowB.cookiePair}`;

      // Complete Flow A login & callback.
      const loginA = await fetch(`${wired.server.url}/oauth/login`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: bothCookies,
        },
        body: new URLSearchParams({ nonce: flowA.nonce, provider: "github" }).toString(),
      });
      assert.equal(loginA.status, 302);

      // Invalid/unknown callback state must NOT emit any Set-Cookie clear header.
      const unknownStateCb = await fetch(
        `${wired.server.url}/oauth/callback/github?code=ok&state=unknown-flow-state`,
        { redirect: "manual", headers: { cookie: bothCookies } },
      );
      assert.equal(unknownStateCb.status, 400);
      assert.equal(unknownStateCb.headers.get("set-cookie"), null);

      const cbA = await fetch(
        `${wired.server.url}/oauth/callback/github?code=upstream_a&state=${encodeURIComponent(flowA.nonce)}`,
        { redirect: "manual", headers: { cookie: bothCookies } },
      );
      assert.equal(cbA.status, 302);
      const parsedClearA = parseSetCookieAttributes(cbA.headers.get("set-cookie") ?? "");
      assert.equal(parsedClearA.name, flowA.cookieName);
      assert.equal(parsedClearA.value, "");
      assert.deepEqual(parsedClearA.attrs, [
        "Path=/oauth",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=0",
        "Secure",
      ]);

      // Flow B still holds its untouched cookie and completes login + callback cleanly.
      const loginB = await fetch(`${wired.server.url}/oauth/login`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: flowB.cookiePair,
        },
        body: new URLSearchParams({ nonce: flowB.nonce, provider: "github" }).toString(),
      });
      assert.equal(loginB.status, 302);

      const cbB = await fetch(
        `${wired.server.url}/oauth/callback/github?code=upstream_b&state=${encodeURIComponent(flowB.nonce)}`,
        { redirect: "manual", headers: { cookie: flowB.cookiePair } },
      );
      assert.equal(cbB.status, 302);
      const locB = new URL(cbB.headers.get("location") ?? "");
      assert.equal(locB.searchParams.get("state"), "state-flow-b");
      assert.ok((locB.searchParams.get("code") ?? "").length >= 32);

      const parsedClearB = parseSetCookieAttributes(cbB.headers.get("set-cookie") ?? "");
      assert.equal(parsedClearB.name, flowB.cookieName);
      assert.equal(parsedClearB.value, "");
      assert.deepEqual(parsedClearB.attrs, [
        "Path=/oauth",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=0",
        "Secure",
      ]);
    } finally {
      await wired.closeAll();
      await idp.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns HTML for browser forms and JSON for API requests on validation/cookie login errors", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-oauth-login-err-"));
    const idp = await startMockGitHubIdP();
    const logs: AccessLogEntry[] = [];
    const wired = await startTestOAuthServer({
      dataDir: dir,
      idpUrl: idp.url,
      onAccessLog: (entry) => logs.push(entry),
    });

    try {
      // Loopback HTTP omits Secure attribute on Set-Cookie while preserving all other attributes.
      const flow = await startAuthorizeFlow(
        wired.server.url,
        wired.clientId,
        wired.redirectUri,
        "state-validation",
      );
      const parsedHttpCookie = parseSetCookieAttributes(flow.rawSetCookie);
      assert.deepEqual(parsedHttpCookie.attrs, [
        "Path=/oauth",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=600",
      ]);

      const xssProbe = "<script>alert(1)</script>";

      // 1. Missing nonce (HTML form + pure JSON)
      await assertHtmlLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "text/html,application/xhtml+xml,*/*;q=0.8",
            cookie: flow.cookiePair,
          },
          body: new URLSearchParams({ nonce: "", provider: "github" }).toString(),
        }),
        logs,
        "oauth_login_missing_nonce",
      );
      await assertJsonLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            cookie: flow.cookiePair,
          },
          body: JSON.stringify({ nonce: "", provider: "github" }),
        }),
        logs,
        "oauth_login_missing_nonce",
      );

      // 2. Invalid/disabled provider (HTML form with XSS payload + pure JSON via Accept header)
      await assertHtmlLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            cookie: flow.cookiePair,
          },
          body: new URLSearchParams({ nonce: flow.nonce, provider: xssProbe }).toString(),
        }),
        logs,
        "oauth_login_invalid_provider",
        xssProbe,
      );
      await assertJsonLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
            cookie: flow.cookiePair,
          },
          body: new URLSearchParams({ nonce: flow.nonce, provider: "google" }).toString(),
        }),
        logs,
        "oauth_login_invalid_provider",
      );

      // 3. Missing binding cookie (also confirms legacy single cookie name is ignored)
      await assertHtmlLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            cookie: `pob2_mcp_oauth_bind=${flow.cookieValue}`,
          },
          body: new URLSearchParams({ nonce: flow.nonce, provider: "github" }).toString(),
        }),
        logs,
        "oauth_login_missing_binding_cookie",
        flow.cookieValue,
      );
      await assertJsonLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ nonce: flow.nonce, provider: "github" }),
        }),
        logs,
        "oauth_login_missing_binding_cookie",
      );

      // 4. Binding cookie mismatch (HTML form + pure JSON)
      const wrongSecret = "wrong_binding_token_secret_9876543210";
      await assertHtmlLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            cookie: `${flow.cookieName}=${wrongSecret}`,
          },
          body: new URLSearchParams({ nonce: flow.nonce, provider: "github" }).toString(),
        }),
        logs,
        "oauth_login_binding_cookie_mismatch",
        wrongSecret,
      );
      await assertJsonLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `${flow.cookieName}=${wrongSecret}`,
          },
          body: JSON.stringify({ nonce: flow.nonce, provider: "github" }),
        }),
        logs,
        "oauth_login_binding_cookie_mismatch",
      );

      // 5. Malformed JSON body -> oauth_login_invalid_body
      await assertJsonLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"broken_secret_json":',
        }),
        logs,
        "oauth_login_invalid_body",
      );

      const serializedLogs = logs.map((entry) => formatAccessLogLine(entry)).join("\n");
      for (const secret of [
        flow.nonce,
        flow.cookieValue,
        wrongSecret,
        "gh-secret-never-log",
        "broken_secret_json",
      ]) {
        assert.ok(
          !serializedLogs.includes(secret),
          `Access log leaked sensitive value '${secret}'`,
        );
      }
      assert.ok(!logs.some((e) => e.path === "/oauth/login" && e.errorCode === "http:400"));
    } finally {
      await wired.closeAll();
      await idp.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("distinguishes consumed vs expired login sessions and logs granular callback errorCodes without leaking secrets", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-oauth-session-err-"));
    const idp = await startMockGitHubIdP();
    let nowMs = 1_700_000_000_000;
    const logs: AccessLogEntry[] = [];
    const wired = await startTestOAuthServer({
      dataDir: dir,
      idpUrl: idp.url,
      nowProvider: () => nowMs,
      onAccessLog: (entry) => logs.push(entry),
    });

    try {
      const flowConsumed = await startAuthorizeFlow(
        wired.server.url,
        wired.clientId,
        wired.redirectUri,
        "state-consumed",
      );
      const flowExpiring = await startAuthorizeFlow(
        wired.server.url,
        wired.clientId,
        wired.redirectUri,
        "state-expiring",
      );

      // Complete flowConsumed end-to-end.
      const loginOk = await fetch(`${wired.server.url}/oauth/login`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: flowConsumed.cookiePair,
        },
        body: new URLSearchParams({ nonce: flowConsumed.nonce, provider: "github" }).toString(),
      });
      assert.equal(loginOk.status, 302);

      // Callback with mismatched cookie fails without emitting Set-Cookie and logs granular errorCode.
      const cbMismatch = await fetch(
        `${wired.server.url}/oauth/callback/github?code=ok&state=${encodeURIComponent(flowConsumed.nonce)}`,
        {
          redirect: "manual",
          headers: { cookie: `${flowConsumed.cookieName}=forged_cb_token_secret` },
        },
      );
      assert.equal(cbMismatch.status, 400);
      assert.equal(cbMismatch.headers.get("set-cookie"), null);
      assert.equal(logs.at(-1)?.errorCode, "oauth_callback_binding_cookie_mismatch");

      // Valid callback completes flowConsumed and clears only flowConsumed's cookie.
      const cbOk = await fetch(
        `${wired.server.url}/oauth/callback/github?code=ok&state=${encodeURIComponent(flowConsumed.nonce)}`,
        { redirect: "manual", headers: { cookie: flowConsumed.cookiePair } },
      );
      assert.equal(cbOk.status, 302);

      // Re-submitting consumed session returns session_not_found (HTML + JSON).
      await assertHtmlLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            cookie: flowConsumed.cookiePair,
          },
          body: new URLSearchParams({ nonce: flowConsumed.nonce, provider: "github" }).toString(),
        }),
        logs,
        "oauth_login_session_not_found",
        flowConsumed.nonce,
      );
      await assertJsonLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: flowConsumed.cookiePair,
          },
          body: JSON.stringify({ nonce: flowConsumed.nonce, provider: "github" }),
        }),
        logs,
        "oauth_login_session_not_found",
      );

      // Advance clock past 10-minute session TTL -> session_expired (HTML + JSON).
      nowMs += 11 * 60 * 1_000;
      await assertHtmlLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            cookie: flowExpiring.cookiePair,
          },
          body: new URLSearchParams({ nonce: flowExpiring.nonce, provider: "github" }).toString(),
        }),
        logs,
        "oauth_login_session_expired",
        flowExpiring.nonce,
      );
      await assertJsonLoginError(
        await fetch(`${wired.server.url}/oauth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: flowExpiring.cookiePair,
          },
          body: JSON.stringify({ nonce: flowExpiring.nonce, provider: "github" }),
        }),
        logs,
        "oauth_login_session_expired",
      );

      // Callback missing state logs oauth_callback_missing_state without Set-Cookie.
      const cbMissingState = await fetch(`${wired.server.url}/oauth/callback/github?code=ok`, {
        redirect: "manual",
      });
      assert.equal(cbMissingState.status, 400);
      assert.equal(cbMissingState.headers.get("set-cookie"), null);
      assert.equal(logs.at(-1)?.errorCode, "oauth_callback_missing_state");

      const serializedLogs = logs.map((entry) => formatAccessLogLine(entry)).join("\n");
      for (const secret of [
        flowConsumed.nonce,
        flowConsumed.cookieValue,
        flowExpiring.nonce,
        flowExpiring.cookieValue,
        "forged_cb_token_secret",
        "gh-secret-never-log",
      ]) {
        assert.ok(
          !serializedLogs.includes(secret),
          `Access log leaked sensitive value '${secret}'`,
        );
      }
      assert.ok(
        !logs.some(
          (e) =>
            (e.path === "/oauth/login" || e.path === "/oauth/callback/github") &&
            e.errorCode === "http:400",
        ),
      );
    } finally {
      await wired.closeAll();
      await idp.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
