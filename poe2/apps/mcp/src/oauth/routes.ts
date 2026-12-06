// SPDX-License-Identifier: GPL-3.0-only
import type { IncomingMessage, ServerResponse } from "node:http";
import { SlidingWindowRateLimiter } from "../http/rate_limit.js";
import { type ExtraHttpRouteHandler, HTTP_SECURITY_HEADERS } from "../http/server.js";
import {
  CimdError,
  isCimdClientId,
  type ResolveCimdClientOptions,
  resolveCimdClient,
} from "./cimd.js";
import type { OAuthServerConfig } from "./config.js";
import {
  buildBindingSetCookie,
  clearBindingSetCookie,
  deriveBindingCookieName,
  HttpBodyTooLargeError,
  isValidPkceChallenge,
  normalizeAndValidateResource,
  OAUTH_BODY_MAX_BYTES,
  OAUTH_CORS_HEADERS,
  parseFormOrJsonBody,
  readCookieValue,
  renderProviderSelectorPage,
  writeOAuthHtml,
  writeOAuthJson,
  writeOAuthLoginError,
  writeOAuthRedirect,
} from "./routes_helpers.js";
import { handleDcrRegister, handleRevokeEndpoint, handleTokenEndpoint } from "./routes_token.js";
import { MAX_OAUTH_STATE_LENGTH, type OAuthClientRecord, type OAuthStore } from "./store.js";
import {
  extractNormalizedIdentityKeys,
  generatePkcePair,
  isAllowedUpstreamUser,
  type UpstreamIdentity,
  type UpstreamOAuthProvider,
  type UpstreamProviderName,
} from "./upstream.js";

export interface OAuthRouteDependencies {
  readonly config: OAuthServerConfig;
  readonly store: OAuthStore;
  readonly providers: ReadonlyMap<UpstreamProviderName, UpstreamOAuthProvider>;
  readonly cimdOptions?: Omit<ResolveCimdClientOptions, "store"> | undefined;
  readonly nowProvider?: (() => number) | undefined;
}

const ONE_MINUTE_MS = 60 * 1_000;
const ONE_HOUR_MS = 60 * 60 * 1_000;

function writeCorsPreflight(res: ServerResponse): void {
  res.writeHead(204, { ...HTTP_SECURITY_HEADERS, ...OAUTH_CORS_HEADERS });
  res.end();
}

function writeRateLimited(
  res: ServerResponse,
  retryAfterSec: number,
  setErrorCode: (code: string) => void,
): void {
  setErrorCode("rate_limit_exceeded");
  writeOAuthJson(
    res,
    429,
    { error: "rate_limit_exceeded", error_description: "Too many requests." },
    { "Retry-After": String(retryAfterSec) },
  );
}

function buildClientRedirectUrl(
  redirectUri: string,
  params: Readonly<Record<string, string>>,
): string {
  const target = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    target.searchParams.set(k, v);
  }
  return target.toString();
}

async function resolveClientRecord(
  clientId: string,
  deps: OAuthRouteDependencies,
  nowMs: number,
): Promise<OAuthClientRecord | null> {
  const existing = deps.store.getClient(clientId, nowMs);
  if (existing !== null) {
    return existing;
  }
  if (!isCimdClientId(clientId)) {
    return null;
  }
  try {
    return await resolveCimdClient(clientId, {
      ...deps.cimdOptions,
      store: deps.store,
      nowMs,
    });
  } catch (err) {
    if (err instanceof CimdError) {
      return null;
    }
    throw err;
  }
}

async function handleAuthorize(
  req: IncomingMessage,
  res: ServerResponse,
  deps: OAuthRouteDependencies,
  nowMs: number,
  setErrorCode: (code: string) => void,
): Promise<void> {
  const url = new URL(req.url ?? "/oauth/authorize", deps.config.publicUrl);
  const q = url.searchParams;
  const responseType = q.get("response_type") ?? "";
  const clientId = (q.get("client_id") ?? "").trim();
  const redirectUri = (q.get("redirect_uri") ?? "").trim();
  const codeChallenge = (q.get("code_challenge") ?? "").trim();
  const codeChallengeMethod = (q.get("code_challenge_method") ?? "").trim();
  const state = q.get("state") ?? "";
  const scope = (q.get("scope") ?? "mcp:tools").trim() || "mcp:tools";
  const resource = normalizeAndValidateResource(
    q.get("resource"),
    deps.config.publicUrl,
    deps.config.resource,
  );

  if (clientId.length === 0 || redirectUri.length === 0) {
    setErrorCode("oauth_authorize_missing_params");
    writeOAuthJson(res, 400, {
      error: "invalid_request",
      error_description: "client_id and redirect_uri are required.",
    });
    return;
  }

  const client = await resolveClientRecord(clientId, deps, nowMs);
  if (client === null || !client.redirectUris.includes(redirectUri)) {
    setErrorCode("oauth_authorize_invalid_client");
    writeOAuthJson(res, 400, {
      error: "invalid_client",
      error_description: "Unknown client_id or unregistered redirect_uri.",
    });
    return;
  }

  const failRedirect = (error: string, description: string): void => {
    const params: Record<string, string> = {
      error,
      error_description: description,
      iss: deps.config.issuer,
    };
    if (state.length > 0 && state.length <= MAX_OAUTH_STATE_LENGTH) {
      params.state = state;
    }
    writeOAuthRedirect(res, buildClientRedirectUrl(redirectUri, params));
  };

  if (responseType !== "code") {
    failRedirect("unsupported_response_type", "Only response_type=code is supported.");
    return;
  }
  if (codeChallengeMethod !== "S256" || !isValidPkceChallenge(codeChallenge)) {
    failRedirect("invalid_request", "PKCE S256 code_challenge is required.");
    return;
  }
  if (state.length > MAX_OAUTH_STATE_LENGTH) {
    failRedirect("invalid_request", `state exceeds ${MAX_OAUTH_STATE_LENGTH} characters.`);
    return;
  }
  if (resource === null) {
    failRedirect("invalid_target", "Requested resource does not match this MCP server.");
    return;
  }

  const providerList = [...deps.providers.values()];
  const isHttps = deps.config.publicUrl.startsWith("https://");
  const redirectOrigin = new URL(redirectUri).origin;

  const session = deps.store.createUpstreamSession({
    provider: "pending",
    clientId: client.clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    resource,
    scope,
    state,
    nowMs,
  });
  const html = renderProviderSelectorPage({
    clientName: client.clientName,
    clientId: client.clientId,
    redirectOrigin,
    nonce: session.nonce,
    providers: providerList.map((p) => p.name),
  });
  const cookieName = deriveBindingCookieName(session.nonce);
  writeOAuthHtml(
    res,
    200,
    html,
    providerList.map((p) => p.authorizeOrigin),
    {
      "Set-Cookie": buildBindingSetCookie(cookieName, session.cookieToken, isHttps),
    },
  );
}

async function handleProviderLogin(
  req: IncomingMessage,
  res: ServerResponse,
  deps: OAuthRouteDependencies,
  nowFn: () => number,
  setErrorCode: (code: string) => void,
): Promise<void> {
  let nonce = "";
  let providerNameRaw = "";
  try {
    const form = await parseFormOrJsonBody(req, OAUTH_BODY_MAX_BYTES);
    nonce = (form.get("nonce") ?? "").trim();
    providerNameRaw = (form.get("provider") ?? "").trim().toLowerCase();
  } catch (err) {
    if (err instanceof HttpBodyTooLargeError) {
      setErrorCode("oauth_login_payload_too_large");
      writeOAuthJson(res, 413, {
        error: "invalid_request",
        error_code: "oauth_login_payload_too_large",
      });
      return;
    }
    writeOAuthLoginError(req, res, "oauth_login_invalid_body", setErrorCode);
    return;
  }
  const nowMs = nowFn();

  if (nonce.length === 0) {
    writeOAuthLoginError(req, res, "oauth_login_missing_nonce", setErrorCode);
    return;
  }

  const provider =
    providerNameRaw === "github" || providerNameRaw === "google"
      ? deps.providers.get(providerNameRaw)
      : undefined;
  if (provider === undefined) {
    writeOAuthLoginError(req, res, "oauth_login_invalid_provider", setErrorCode);
    return;
  }

  const cookieName = deriveBindingCookieName(nonce);
  const cookieToken = readCookieValue(req, cookieName);
  if (cookieToken === null || cookieToken.length === 0) {
    writeOAuthLoginError(req, res, "oauth_login_missing_binding_cookie", setErrorCode);
    return;
  }

  const pkce = provider.requiresPkce ? generatePkcePair() : null;
  const updated = deps.store.updateUpstreamSessionProvider(
    nonce,
    cookieToken,
    provider.name,
    pkce !== null ? pkce.verifier : null,
    nowMs,
  );
  if (!updated.ok) {
    const errorCode =
      updated.reason === "session_expired"
        ? "oauth_login_session_expired"
        : updated.reason === "binding_cookie_mismatch"
          ? "oauth_login_binding_cookie_mismatch"
          : "oauth_login_session_not_found";
    writeOAuthLoginError(req, res, errorCode, setErrorCode);
    return;
  }

  const upstreamUrl = provider.buildAuthorizationUrl({
    state: nonce,
    redirectUri: `${deps.config.publicUrl}/oauth/callback/${provider.name}`,
    ...(pkce !== null ? { codeChallenge: pkce.challenge } : {}),
  });
  writeOAuthRedirect(res, upstreamUrl);
}

async function handleUpstreamCallback(
  req: IncomingMessage,
  res: ServerResponse,
  deps: OAuthRouteDependencies,
  providerName: UpstreamProviderName,
  nowMs: number,
  setErrorCode: (code: string) => void,
): Promise<void> {
  const provider = deps.providers.get(providerName);
  const isHttps = deps.config.publicUrl.startsWith("https://");
  if (provider === undefined) {
    setErrorCode("oauth_callback_provider_not_found");
    writeOAuthJson(res, 404, {
      error: "not_found",
      error_code: "oauth_callback_provider_not_found",
    });
    return;
  }

  const url = new URL(req.url ?? "/", deps.config.publicUrl);
  const nonce = (url.searchParams.get("state") ?? "").trim();
  const upstreamCode = (url.searchParams.get("code") ?? "").trim();
  const upstreamErr = (url.searchParams.get("error") ?? "").trim();

  if (nonce.length === 0) {
    setErrorCode("oauth_callback_missing_state");
    writeOAuthJson(res, 400, {
      error: "invalid_request",
      error_code: "oauth_callback_missing_state",
      error_description: "Missing OAuth callback state parameter.",
    });
    return;
  }

  const cookieName = deriveBindingCookieName(nonce);
  const cookieToken = readCookieValue(req, cookieName);
  if (cookieToken === null || cookieToken.length === 0) {
    setErrorCode("oauth_callback_missing_binding_cookie");
    writeOAuthJson(res, 400, {
      error: "invalid_request",
      error_code: "oauth_callback_missing_binding_cookie",
      error_description: "Missing browser binding cookie for this OAuth callback.",
    });
    return;
  }

  const consumed = deps.store.consumeUpstreamSession(nonce, cookieToken, providerName, nowMs);
  if (!consumed.ok) {
    const failure =
      consumed.reason === "session_expired"
        ? {
            code: "oauth_callback_session_expired",
            description: "OAuth session has expired.",
          }
        : consumed.reason === "provider_mismatch"
          ? {
              code: "oauth_callback_provider_mismatch",
              description: "OAuth callback provider did not match login session.",
            }
          : consumed.reason === "binding_cookie_mismatch"
            ? {
                code: "oauth_callback_binding_cookie_mismatch",
                description: "Browser binding cookie failed CSRF check.",
              }
            : {
                code: "oauth_callback_session_not_found",
                description: "OAuth session was not found or has already been used.",
              };
    setErrorCode(failure.code);
    writeOAuthJson(res, 400, {
      error: "invalid_request",
      error_code: failure.code,
      error_description: failure.description,
    });
    return;
  }

  const session = consumed.session;
  const clearCookie = { "Set-Cookie": clearBindingSetCookie(cookieName, isHttps) };

  const redirectErr = (error: string, desc: string): void => {
    const params: Record<string, string> = {
      error,
      error_description: desc,
      iss: deps.config.issuer,
    };
    if (session.state.length > 0) {
      params.state = session.state;
    }
    writeOAuthRedirect(res, buildClientRedirectUrl(session.redirectUri, params), clearCookie);
  };

  if (upstreamErr.length > 0 || upstreamCode.length === 0) {
    redirectErr("access_denied", "Upstream identity provider denied authorization.");
    return;
  }

  let identity: UpstreamIdentity;
  try {
    identity = await provider.exchangeCodeForIdentity({
      code: upstreamCode,
      redirectUri: `${deps.config.publicUrl}/oauth/callback/${provider.name}`,
      ...(session.pkceVerifier !== null ? { codeVerifier: session.pkceVerifier } : {}),
    });
  } catch {
    redirectErr("server_error", "Failed to verify identity with upstream provider.");
    return;
  }

  if (!isAllowedUpstreamUser(identity, deps.config.allowedUsers)) {
    setErrorCode("oauth_callback_user_not_allowed");
    writeOAuthJson(
      res,
      403,
      {
        error: "access_denied",
        error_code: "oauth_callback_user_not_allowed",
        error_description: "User account is not permitted on this MCP server.",
      },
      clearCookie,
    );
    return;
  }

  const localCode = deps.store.createAuthorizationCode({
    userId: identity.userId,
    identityKeys: extractNormalizedIdentityKeys(identity),
    clientId: session.clientId,
    redirectUri: session.redirectUri,
    codeChallenge: session.codeChallenge,
    codeChallengeMethod: session.codeChallengeMethod,
    resource: session.resource,
    scope: session.scope,
    nowMs: deps.nowProvider !== undefined ? deps.nowProvider() : Date.now(),
  });

  const redirectParams: Record<string, string> = {
    code: localCode,
    iss: deps.config.issuer,
  };
  if (session.state.length > 0) {
    redirectParams.state = session.state;
  }
  writeOAuthRedirect(res, buildClientRedirectUrl(session.redirectUri, redirectParams), clearCookie);
}

/**
 * Create the `ExtraHttpRouteHandler` implementing RFC 9728, RFC 8414, RFC 7591 DCR,
 * CIMD, PKCE S256 OAuth 2.1 authorization, GitHub/Google callbacks, token rotation, and revocation.
 */
export function createOAuthRouteHandler(deps: OAuthRouteDependencies): ExtraHttpRouteHandler {
  const dcrLimiter = new SlidingWindowRateLimiter({
    limit: deps.config.rateLimitDcrPerHour,
    windowMs: ONE_HOUR_MS,
  });
  const oauthLimiter = new SlidingWindowRateLimiter({
    limit: deps.config.rateLimitOAuthPerMin,
    windowMs: ONE_MINUTE_MS,
  });
  const nowFn = deps.nowProvider ?? (() => Date.now());

  return async (req, res, { pathname, method, clientIp, setErrorCode }): Promise<boolean> => {
    const nowMs = nowFn();

    if (
      pathname === "/.well-known/oauth-protected-resource" ||
      pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "GET") {
        setErrorCode("method_not_allowed");
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, OPTIONS" });
        return true;
      }
      writeOAuthJson(res, 200, {
        resource: deps.config.resource,
        resource_name: deps.config.resourceName,
        authorization_servers: [deps.config.issuer],
        scopes_supported: ["mcp:tools"],
        bearer_methods_supported: ["header"],
      });
      return true;
    }

    if (pathname === "/.well-known/oauth-authorization-server") {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "GET") {
        setErrorCode("method_not_allowed");
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, OPTIONS" });
        return true;
      }
      writeOAuthJson(res, 200, {
        issuer: deps.config.issuer,
        authorization_endpoint: `${deps.config.publicUrl}/oauth/authorize`,
        token_endpoint: `${deps.config.publicUrl}/oauth/token`,
        registration_endpoint: `${deps.config.publicUrl}/oauth/register`,
        revocation_endpoint: `${deps.config.publicUrl}/oauth/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: ["mcp:tools"],
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true,
      });
      return true;
    }

    if (pathname === "/oauth/register") {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "POST") {
        setErrorCode("method_not_allowed");
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST, OPTIONS" });
        return true;
      }
      const dcrLimit = dcrLimiter.consume(clientIp, nowMs);
      if (!dcrLimit.allowed) {
        writeRateLimited(res, dcrLimit.retryAfterSec, setErrorCode);
        return true;
      }
      await handleDcrRegister(req, res, deps, nowFn);
      return true;
    }

    if (pathname === "/oauth/authorize") {
      if (method !== "GET") {
        setErrorCode("method_not_allowed");
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec, setErrorCode);
        return true;
      }
      await handleAuthorize(req, res, deps, nowMs, setErrorCode);
      return true;
    }

    if (pathname === "/oauth/login") {
      if (method !== "POST") {
        setErrorCode("method_not_allowed");
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec, setErrorCode);
        return true;
      }
      await handleProviderLogin(req, res, deps, nowFn, setErrorCode);
      return true;
    }

    if (pathname === "/oauth/callback/github" || pathname === "/oauth/callback/google") {
      if (method !== "GET") {
        setErrorCode("method_not_allowed");
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec, setErrorCode);
        return true;
      }
      const providerName: UpstreamProviderName =
        pathname === "/oauth/callback/github" ? "github" : "google";
      await handleUpstreamCallback(req, res, deps, providerName, nowMs, setErrorCode);
      return true;
    }

    if (pathname === "/oauth/token") {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "POST") {
        setErrorCode("method_not_allowed");
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST, OPTIONS" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec, setErrorCode);
        return true;
      }
      await handleTokenEndpoint(req, res, deps, nowFn);
      return true;
    }

    if (pathname === "/oauth/revoke") {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "POST") {
        setErrorCode("method_not_allowed");
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST, OPTIONS" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec, setErrorCode);
        return true;
      }
      await handleRevokeEndpoint(req, res, deps, nowFn);
      return true;
    }

    return false;
  };
}
