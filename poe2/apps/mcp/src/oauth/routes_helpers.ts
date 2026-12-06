// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isRecord } from "@pob4agents/core";
import { HTTP_SECURITY_HEADERS } from "../http/server.js";
import { timingSafeUtf8Equal } from "./store_types.js";
import type { UpstreamProviderName } from "./upstream.js";

export const OAUTH_BODY_MAX_BYTES = 64 * 1024;
export const LOGIN_BINDING_COOKIE_PREFIX = "pob2_mcp_oauth_bind_" as const;
const LOGIN_BINDING_COOKIE_HASH_DOMAIN = "pob2-mcp-oauth-bind-cookie:" as const;
const LOGIN_BINDING_COOKIE_NAME_RE = /^pob2_mcp_oauth_bind_[0-9a-f]{16}$/;

export type OAuthLoginErrorCode =
  | "oauth_login_invalid_body"
  | "oauth_login_missing_nonce"
  | "oauth_login_invalid_provider"
  | "oauth_login_missing_binding_cookie"
  | "oauth_login_session_not_found"
  | "oauth_login_session_expired"
  | "oauth_login_binding_cookie_mismatch";

export const OAUTH_CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept",
  "Access-Control-Max-Age": "600",
};

export class HttpBodyTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`Request body exceeded ${limitBytes} bytes.`);
    this.name = "HttpBodyTooLargeError";
  }
}

export function writeOAuthJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  const serialized = JSON.stringify(body);
  res.writeHead(status, {
    ...HTTP_SECURITY_HEADERS,
    ...OAUTH_CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(serialized, "utf8")),
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    ...extraHeaders,
  });
  res.end(serialized);
}

export function writeOAuthRedirect(
  res: ServerResponse,
  location: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  res.writeHead(302, {
    ...HTTP_SECURITY_HEADERS,
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    Location: location,
    ...extraHeaders,
  });
  res.end();
}

export function writeOAuthHtml(
  res: ServerResponse,
  status: number,
  html: string,
  formActionOrigins: readonly string[],
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  const uniqueOrigins = [...new Set(formActionOrigins.filter((o) => o.length > 0))].sort();
  const formActionValue = ["'self'", ...uniqueOrigins].join(" ");
  res.writeHead(status, {
    ...HTTP_SECURITY_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(html, "utf8")),
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${formActionValue}`,
    ...extraHeaders,
  });
  res.end(html);
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function deriveBindingCookieName(nonce: string): string {
  const trimmed = nonce.trim();
  if (trimmed.length === 0) {
    throw new Error("Cannot derive OAuth binding cookie name from an empty nonce.");
  }
  const digest = crypto
    .createHash("sha256")
    .update(`${LOGIN_BINDING_COOKIE_HASH_DOMAIN}${trimmed}`, "utf8")
    .digest("hex")
    .slice(0, 16);
  const cookieName = `${LOGIN_BINDING_COOKIE_PREFIX}${digest}`;
  if (!LOGIN_BINDING_COOKIE_NAME_RE.test(cookieName)) {
    throw new Error("Derived OAuth binding cookie name failed format validation.");
  }
  return cookieName;
}

export function buildBindingSetCookie(
  cookieName: string,
  cookieToken: string,
  isHttps: boolean,
  maxAgeSec = 600,
): string {
  if (!LOGIN_BINDING_COOKIE_NAME_RE.test(cookieName)) {
    throw new Error("Invalid OAuth binding cookie name.");
  }
  const parts = [
    `${cookieName}=${encodeURIComponent(cookieToken)}`,
    "Path=/oauth",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.trunc(maxAgeSec))}`,
  ];
  if (isHttps) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function clearBindingSetCookie(cookieName: string, isHttps: boolean): string {
  return buildBindingSetCookie(cookieName, "", isHttps, 0);
}

export function readCookieValue(req: IncomingMessage, name: string): string | null {
  const header = req.headers.cookie;
  if (header === undefined || header.length === 0) {
    return null;
  }
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) {
      continue;
    }
    const key = part.slice(0, eq).trim();
    if (key === name) {
      const raw = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

export async function readBoundedRequestBody(
  req: IncomingMessage,
  maxBytes: number = OAUTH_BODY_MAX_BYTES,
): Promise<string> {
  const contentLengthHeader = req.headers["content-length"];
  if (typeof contentLengthHeader === "string" && /^\d+$/.test(contentLengthHeader.trim())) {
    if (Number.parseInt(contentLengthHeader.trim(), 10) > maxBytes) {
      throw new HttpBodyTooLargeError(maxBytes);
    }
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new HttpBodyTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function parseFormOrJsonBody(
  req: IncomingMessage,
  maxBytes: number = OAUTH_BODY_MAX_BYTES,
): Promise<Map<string, string>> {
  const raw = await readBoundedRequestBody(req, maxBytes);
  const contentType = (req.headers["content-type"] ?? "").toLowerCase();
  const out = new Map<string, string>();
  if (contentType.includes("application/json")) {
    const parsed: unknown = JSON.parse(raw.length > 0 ? raw : "{}");
    if (!isRecord(parsed)) {
      throw new Error("Expected JSON object body.");
    }
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") {
        out.set(key, value);
      } else if (typeof value === "number" || typeof value === "boolean") {
        out.set(key, String(value));
      }
    }
    return out;
  }
  const params = new URLSearchParams(raw);
  for (const [key, value] of params.entries()) {
    out.set(key, value);
  }
  return out;
}

/**
 * Verify PKCE S256 (`BASE64URL(SHA256(ASCII(code_verifier))) === code_challenge`)
 * using constant-time comparison.
 */
export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (codeVerifier.length < 43 || codeVerifier.length > 128) {
    return false;
  }
  if (!/^[A-Za-z0-9._~-]+$/.test(codeVerifier)) {
    return false;
  }
  const computed = crypto.createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  return timingSafeUtf8Equal(computed, expectedChallenge);
}

export function isValidPkceChallenge(challenge: string): boolean {
  return challenge.length >= 43 && challenge.length <= 128 && /^[A-Za-z0-9_-]+$/.test(challenge);
}

/**
 * Validate optional RFC 8707 `resource` parameter against the server's canonical resource
 * (`<publicUrl>/mcp` or `<publicUrl>`), normalizing to `<publicUrl>/mcp`.
 */
export function normalizeAndValidateResource(
  rawResource: string | null,
  canonicalPublicUrl: string,
  canonicalResource: string,
): string | null {
  if (rawResource === null || rawResource.trim().length === 0) {
    return canonicalResource;
  }
  const cleaned = rawResource.trim().replace(/\/+$/, "");
  if (cleaned === canonicalResource || cleaned === canonicalPublicUrl) {
    return canonicalResource;
  }
  return null;
}

export function renderProviderSelectorPage(params: {
  readonly clientName: string;
  readonly clientId: string;
  readonly redirectOrigin: string;
  readonly nonce: string;
  readonly providers: readonly UpstreamProviderName[];
}): string {
  const safeClient = escapeHtml(params.clientName);
  const safeClientId = escapeHtml(params.clientId);
  const safeRedirectOrigin = escapeHtml(params.redirectOrigin);
  const safeNonce = escapeHtml(params.nonce);
  const buttons = params.providers
    .map((provider) => {
      const label = provider === "github" ? "Continue with GitHub" : "Continue with Google";
      return `<form method="POST" action="/oauth/login">
        <input type="hidden" name="nonce" value="${safeNonce}" />
        <input type="hidden" name="provider" value="${escapeHtml(provider)}" />
        <button type="submit">${escapeHtml(label)}</button>
      </form>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Authorize PoE2 MCP</title>
<style>
  body { font-family: system-ui, sans-serif; background: #111318; color: #f2f4f8; display: grid; place-items: center; min-height: 100vh; margin: 0; }
  main { background: #1a1e26; border: 1px solid #2d3340; border-radius: 10px; padding: 28px; width: min(420px, 90vw); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 14px; color: #b5bece; font-size: 14px; line-height: 1.5; }
  dl { margin: 0 0 18px; padding: 10px 12px; background: #131720; border: 1px solid #293040; border-radius: 8px; font-size: 12px; }
  dt { color: #8c96ab; margin-top: 6px; }
  dt:first-child { margin-top: 0; }
  dd { margin: 2px 0 0; color: #e6ebf5; word-break: break-all; font-family: ui-monospace, monospace; }
  form { margin-bottom: 12px; }
  button { width: 100%; padding: 11px 16px; border-radius: 8px; border: 1px solid #3c4557; background: #263042; color: #ffffff; font-size: 15px; cursor: pointer; }
  button:hover { background: #32405a; }
</style>
</head>
<body>
  <main>
    <h1>Authorize PoE2 MCP</h1>
    <p>Confirm you want to sign in and grant <strong>${safeClient}</strong> access to your isolated PoE2 build analysis workspace.</p>
    <dl>
      <dt>Client ID</dt>
      <dd>${safeClientId}</dd>
      <dt>Redirect Origin</dt>
      <dd>${safeRedirectOrigin}</dd>
    </dl>
    ${buttons}
  </main>
</body>
</html>`;
}

interface OAuthLoginErrorMeta {
  readonly description: string;
  readonly zhDetail: string;
  readonly enDetail: string;
}

function getOAuthLoginErrorMeta(errorCode: OAuthLoginErrorCode): OAuthLoginErrorMeta {
  switch (errorCode) {
    case "oauth_login_invalid_body":
      return {
        description: "Malformed login request body.",
        zhDetail: "提交的授权表单数据格式无效。",
        enDetail: "The submitted authorization form data was malformed.",
      };
    case "oauth_login_missing_nonce":
      return {
        description: "Missing OAuth login nonce.",
        zhDetail: "缺少本次授权流程的会话标识，授权页可能已失效。",
        enDetail: "Missing authorization flow identifier; this login page is no longer valid.",
      };
    case "oauth_login_invalid_provider":
      return {
        description: "Invalid or disabled OAuth login provider.",
        zhDetail: "所选登录方式无效或当前服务器未启用。",
        enDetail: "The selected sign-in provider is invalid or not enabled on this server.",
      };
    case "oauth_login_missing_binding_cookie":
      return {
        description: "Missing browser binding cookie for this OAuth login flow.",
        zhDetail:
          "缺少本次授权页对应的浏览器安全绑定 Cookie（可能已在其他步骤完成、已过期，或浏览器禁用了 Cookie）。",
        enDetail:
          "Missing browser security binding cookie for this sign-in flow (it may already be completed, expired, or blocked by browser cookie settings).",
      };
    case "oauth_login_session_not_found":
      return {
        description: "OAuth login session was not found or has already been completed.",
        zhDetail: "本次授权会话不存在或已完成，无法重复提交。",
        enDetail: "This authorization session was not found or has already been completed.",
      };
    case "oauth_login_session_expired":
      return {
        description: "OAuth login session has expired.",
        zhDetail: "本次授权会话已超过有效期，请重新发起连接。",
        enDetail: "This authorization session has expired. Please start a new sign-in.",
      };
    case "oauth_login_binding_cookie_mismatch":
      return {
        description: "Browser binding cookie did not match this OAuth login session.",
        zhDetail: "浏览器安全绑定校验未通过，当前授权页已失效。",
        enDetail:
          "Browser security binding verification failed; this authorization page is no longer valid.",
      };
  }
}

export function shouldReturnHtmlForLoginError(req: IncomingMessage): boolean {
  const contentType = (req.headers["content-type"] ?? "").toLowerCase();
  if (contentType.includes("application/json")) {
    return false;
  }
  const accept = (req.headers.accept ?? "").toLowerCase();
  if (accept.includes("application/json") && !accept.includes("text/html")) {
    return false;
  }
  if (contentType.includes("application/x-www-form-urlencoded")) {
    return true;
  }
  return accept.includes("text/html");
}

export function renderLoginErrorPage(errorCode: OAuthLoginErrorCode): string {
  const meta = getOAuthLoginErrorMeta(errorCode);
  const safeCode = escapeHtml(errorCode);
  const safeZhDetail = escapeHtml(meta.zhDetail);
  const safeEnDetail = escapeHtml(meta.enDetail);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>授权页面已失效 · Authorization Expired - PoE2 MCP</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #111318; color: #f2f4f8; display: grid; place-items: center; min-height: 100vh; margin: 0; }
  main { background: #1a1e26; border: 1px solid #2d3340; border-radius: 10px; padding: 28px; width: min(460px, 90vw); }
  h1 { margin: 0 0 10px; font-size: 20px; }
  p { margin: 0 0 12px; color: #c7cfde; font-size: 14px; line-height: 1.6; }
  .en { color: #96a1b5; font-size: 13px; }
  .reason { padding: 10px 12px; background: #131720; border: 1px solid #293040; border-radius: 8px; margin: 14px 0; }
  .reason p { margin: 0 0 6px; font-size: 13px; }
  .reason p:last-child { margin-bottom: 0; }
  dl { margin: 14px 0 0; padding: 10px 12px; background: #131720; border: 1px solid #293040; border-radius: 8px; font-size: 12px; }
  dt { color: #8c96ab; }
  dd { margin: 4px 0 0; color: #f5b4b4; font-family: ui-monospace, monospace; word-break: break-all; }
</style>
</head>
<body>
  <main>
    <h1>本次授权页面已失效</h1>
    <p>当前授权页已失效、已过期或已完成授权。请关闭此标签页，然后回到您的 MCP 客户端重新发起连接。</p>
    <p class="en">This authorization page is invalid, expired, or already completed. Please close this tab and restart the connection from your MCP client.</p>
    <div class="reason">
      <p>${safeZhDetail}</p>
      <p class="en">${safeEnDetail}</p>
    </div>
    <dl>
      <dt>错误码 / Error Code</dt>
      <dd><code>${safeCode}</code></dd>
    </dl>
  </main>
</body>
</html>`;
}

export function writeOAuthLoginError(
  req: IncomingMessage,
  res: ServerResponse,
  errorCode: OAuthLoginErrorCode,
  setErrorCode: (code: string) => void,
): void {
  setErrorCode(errorCode);
  if (shouldReturnHtmlForLoginError(req)) {
    writeOAuthHtml(res, 400, renderLoginErrorPage(errorCode), []);
    return;
  }
  const meta = getOAuthLoginErrorMeta(errorCode);
  writeOAuthJson(res, 400, {
    error: "invalid_request",
    error_code: errorCode,
    error_description: meta.description,
  });
}
