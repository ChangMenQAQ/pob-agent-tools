// SPDX-License-Identifier: GPL-3.0-only
import {
  createMcpHandler,
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  isJsonContentType,
  isLegacyRequest,
  type McpHandlerRequestOptions,
  type McpServerFactory,
  readRequestBody,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { extractAuthContextFromSdkAuthInfo } from "../auth.js";
import { McpGuardError } from "../security.js";
import { createPoe2McpServer } from "../tools/register.js";
import type { McpRuntimeServices } from "../tools/types.js";
import {
  extractRequestMcpHints,
  hasActiveMcpExchangeLogRecorder,
  inspectMcpResponsePayload,
  recordMcpExchangeLogMeta,
} from "./access_log.js";
import {
  classifyMcpHeaderOnlyRateLimitBucket,
  classifyMcpParsedBodyRateLimitBucket,
  type McpUserRateLimitBucket,
  type UserMcpRateLimiter,
} from "./rate_limit.js";

export interface DualEraMcpHandler {
  readonly fetch: (request: Request, options?: McpHandlerRequestOptions) => Promise<Response>;
  readonly close: () => Promise<void>;
}

export interface DualEraMcpHandlerOptions {
  readonly maxRequestBodySize?: number | undefined;
  readonly onerror?: ((error: Error) => void) | undefined;
  readonly userRateLimiter?: UserMcpRateLimiter | undefined;
}

const LEGACY_ALLOW_HEADER = "POST, OPTIONS" as const;
const SHUTDOWN_HEADERS: Readonly<Record<string, string>> = { Connection: "close" };

function jsonRpcErrorResponse(
  status: number,
  code: number,
  message: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      error: { code, message },
      id: null,
    },
    { status, headers: extraHeaders },
  );
}

function userRateLimitedResponse(retryAfterSec: number): Response {
  const serialized = JSON.stringify({
    ok: false,
    error: "user_rate_limit_exceeded",
    retry_after: retryAfterSec,
  });
  return new Response(serialized, {
    status: 429,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": String(retryAfterSec),
    },
  });
}

/**
 * Legacy 2025-era clients that send only `Accept: application/json`, only `Accept: text/event-stream`,
 * `* / *`, or omit `Accept` should still be served cleanly by the stateless JSON response transport
 * instead of receiving HTTP 406. Explicit unrelated media types (e.g. `image/png`) stay untouched.
 */
function normalizeLegacyAcceptRequest(request: Request, hasParsedBody: boolean): Request {
  const accept = request.headers.get("accept");
  const lower = accept?.toLowerCase() ?? "";
  if (lower.includes("application/json") && lower.includes("text/event-stream")) {
    return request;
  }
  const acceptsMcpMedia =
    accept === null ||
    accept.trim().length === 0 ||
    lower.includes("application/json") ||
    lower.includes("text/event-stream") ||
    lower.includes("*/*");
  if (!acceptsMcpMedia) {
    return request;
  }
  const headers = new Headers(request.headers);
  headers.set("accept", "application/json, text/event-stream");
  if (hasParsedBody) {
    return new Request(request.url, {
      method: request.method,
      headers,
      signal: request.signal,
    });
  }
  return new Request(request, { headers });
}

type SingleReadBodyResult =
  | { readonly kind: "not_applicable" }
  | { readonly kind: "too_large" }
  | { readonly kind: "parsed"; readonly value: unknown }
  | { readonly kind: "unparsed"; readonly rawText: string };

async function readAndParsePostJsonOnce(
  request: Request,
  preParsed: unknown,
  maxRequestBodySize: number,
): Promise<SingleReadBodyResult> {
  if (preParsed !== undefined) {
    return { kind: "parsed", value: preParsed };
  }
  if (request.method.toUpperCase() !== "POST") {
    return { kind: "not_applicable" };
  }
  if (!isJsonContentType(request.headers.get("content-type"))) {
    return { kind: "not_applicable" };
  }
  const read = await readRequestBody(request, maxRequestBodySize);
  if (read.tooLarge) {
    return { kind: "too_large" };
  }
  if (read.text.length === 0) {
    return { kind: "unparsed", rawText: "" };
  }
  try {
    return { kind: "parsed", value: JSON.parse(read.text) };
  } catch {
    return { kind: "unparsed", rawText: read.text };
  }
}

async function finalizeLoggedResponse(
  request: Request,
  parsedBody: unknown,
  response: Response,
): Promise<Response> {
  if (!hasActiveMcpExchangeLogRecorder()) {
    return response;
  }
  const hints = extractRequestMcpHints(request, parsedBody);
  const contentType = response.headers.get("content-type");
  if (response.body === null) {
    const inspected = inspectMcpResponsePayload(response.status, contentType, null);
    recordMcpExchangeLogMeta({
      ...hints,
      ...inspected,
      respBytes: 0,
    });
    return response;
  }
  if (contentType?.toLowerCase().includes("application/json") ?? false) {
    const buf = await response.arrayBuffer();
    const text = new TextDecoder().decode(buf);
    const inspected = inspectMcpResponsePayload(response.status, contentType, text);
    recordMcpExchangeLogMeta({
      ...hints,
      ...inspected,
      respBytes: buf.byteLength,
    });
    return new Response(buf, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }
  const inspected = inspectMcpResponsePayload(response.status, contentType, null);
  recordMcpExchangeLogMeta({
    ...hints,
    ...inspected,
    respBytes: 0,
  });
  return response;
}

type PreparedMcpRequest =
  | { readonly kind: "short_circuit"; readonly response: Response }
  | {
      readonly kind: "ready";
      readonly request: Request;
      readonly parsedBody: unknown;
      readonly options: McpHandlerRequestOptions;
    };

async function prepareInboundMcpRequest(
  request: Request,
  reqOptions: McpHandlerRequestOptions | undefined,
  maxRequestBodySize: number,
  userRateLimiter: UserMcpRateLimiter | undefined,
): Promise<PreparedMcpRequest> {
  if (request.signal.aborted) {
    return { kind: "short_circuit", response: new Response(null, { status: 499 }) };
  }
  const auth =
    userRateLimiter !== undefined ? extractAuthContextFromSdkAuthInfo(reqOptions?.authInfo) : null;
  const mcpMethodHeader = request.headers.get("mcp-method");

  let bucket: McpUserRateLimitBucket | null =
    userRateLimiter !== undefined && auth !== null
      ? classifyMcpHeaderOnlyRateLimitBucket(request.method, mcpMethodHeader)
      : null;
  if (bucket !== null && userRateLimiter !== undefined && auth !== null) {
    const decision = userRateLimiter.consume(auth.userId, bucket);
    if (!decision.allowed) {
      return {
        kind: "short_circuit",
        response: await finalizeLoggedResponse(
          request,
          reqOptions?.parsedBody,
          userRateLimitedResponse(decision.retryAfterSec),
        ),
      };
    }
  }

  const bodyResult = await readAndParsePostJsonOnce(
    request,
    reqOptions?.parsedBody,
    maxRequestBodySize,
  );
  if (bodyResult.kind === "too_large") {
    const tooLargeRes = jsonRpcErrorResponse(
      413,
      -32000,
      `Payload Too Large: Request body must not exceed ${maxRequestBodySize} bytes`,
      SHUTDOWN_HEADERS,
    );
    return {
      kind: "short_circuit",
      response: await finalizeLoggedResponse(request, undefined, tooLargeRes),
    };
  }

  const parsedBody = bodyResult.kind === "parsed" ? bodyResult.value : undefined;
  const effectiveRequest =
    bodyResult.kind === "unparsed"
      ? new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: bodyResult.rawText,
          signal: request.signal,
        })
      : request;

  if (bucket === null && userRateLimiter !== undefined && auth !== null) {
    bucket = classifyMcpParsedBodyRateLimitBucket(mcpMethodHeader, parsedBody);
    const decision = userRateLimiter.consume(auth.userId, bucket);
    if (!decision.allowed) {
      return {
        kind: "short_circuit",
        response: await finalizeLoggedResponse(
          effectiveRequest,
          parsedBody,
          userRateLimitedResponse(decision.retryAfterSec),
        ),
      };
    }
  }

  return {
    kind: "ready",
    request: effectiveRequest,
    parsedBody,
    options: {
      ...(reqOptions?.authInfo !== undefined ? { authInfo: reqOptions.authInfo } : {}),
      ...(parsedBody !== undefined ? { parsedBody } : {}),
    },
  };
}

/**
 * Dual-Era stateless Streamable HTTP handler:
 * - Modern `2026-07-28` traffic (per-request `_meta` envelope, `server/discover`,
 *   `Mcp-Method` / `Mcp-Name` / `MCP-Protocol-Version`) is served by SDK v2's `createMcpHandler`.
 * - Legacy `2025-11-25` / `2025-03-26` traffic is routed via `isLegacyRequest()` to a stateless
 *   `WebStandardStreamableHTTPServerTransport` with `enableJsonResponse: true` and Accept compatibility.
 */
export function createDualEraMcpHandler(
  services: McpRuntimeServices,
  options: DualEraMcpHandlerOptions = {},
): DualEraMcpHandler {
  const maxRequestBodySize = options.maxRequestBodySize ?? DEFAULT_MAX_REQUEST_BODY_SIZE;
  const factory: McpServerFactory = (reqCtx) => {
    const auth = extractAuthContextFromSdkAuthInfo(reqCtx.authInfo);
    if (auth === null) {
      throw new McpGuardError("POE2-INVALID-ARGS", "Missing authenticated principal.");
    }
    return createPoe2McpServer(services, auth);
  };

  const modernHandler = createMcpHandler(factory, {
    legacy: "reject",
    maxRequestBodySize,
    ...(options.onerror !== undefined ? { onerror: options.onerror } : {}),
  });
  const inflightLegacy = new Set<() => Promise<void>>();
  const closingController = new AbortController();
  let closing = false;

  const handleLegacy = async (
    request: Request,
    reqOptions?: McpHandlerRequestOptions,
  ): Promise<Response> => {
    if (closing) {
      return jsonRpcErrorResponse(503, -32000, "Server is shutting down.", SHUTDOWN_HEADERS);
    }
    if (request.method.toUpperCase() !== "POST") {
      return jsonRpcErrorResponse(405, -32000, "Method not allowed.", {
        Allow: LEGACY_ALLOW_HEADER,
      });
    }
    if (!isJsonContentType(request.headers.get("content-type"))) {
      return jsonRpcErrorResponse(
        415,
        -32000,
        "Unsupported Media Type: Content-Type must be application/json",
      );
    }
    const normalizedReq = normalizeLegacyAcceptRequest(
      request,
      reqOptions?.parsedBody !== undefined,
    );
    const signal = normalizedReq.signal;
    if (signal.aborted) {
      return new Response(null, { status: 499 });
    }

    const server = await factory({
      era: "legacy",
      ...(reqOptions?.authInfo !== undefined ? { authInfo: reqOptions.authInfo } : {}),
      requestInfo: normalizedReq,
    });
    if (closing) {
      await server.close().catch(() => {});
      return jsonRpcErrorResponse(503, -32000, "Server is shutting down.", SHUTDOWN_HEADERS);
    }
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize,
    });
    if (options.onerror !== undefined) {
      const reportError = options.onerror;
      transport.onerror = (err) => {
        reportError(err instanceof SyntaxError ? new Error("Invalid JSON request body") : err);
      };
    }

    let teardownPromise: Promise<void> | null = null;
    const teardown = (): Promise<void> => {
      if (teardownPromise !== null) {
        return teardownPromise;
      }
      inflightLegacy.delete(teardown);
      teardownPromise = Promise.allSettled([transport.close(), server.close()]).then(() => {});
      return teardownPromise;
    };
    inflightLegacy.add(teardown);

    let onClientAbort: (() => void) | null = null;
    let onClosingAbort: (() => void) | null = null;
    const abortPromise = new Promise<Response>((resolve) => {
      onClientAbort = () => {
        void teardown();
        resolve(new Response(null, { status: 499 }));
      };
      onClosingAbort = () => {
        void teardown();
        resolve(jsonRpcErrorResponse(503, -32000, "Server is shutting down.", SHUTDOWN_HEADERS));
      };
      signal.addEventListener("abort", onClientAbort, { once: true });
      closingController.signal.addEventListener("abort", onClosingAbort, { once: true });
    });

    try {
      if (closing) {
        return jsonRpcErrorResponse(503, -32000, "Server is shutting down.");
      }
      if (signal.aborted) {
        return new Response(null, { status: 499 });
      }
      await server.connect(transport);
      if (closing) {
        return jsonRpcErrorResponse(503, -32000, "Server is shutting down.");
      }
      if (signal.aborted) {
        return new Response(null, { status: 499 });
      }
      const handlePromise = transport.handleRequest(normalizedReq, {
        ...(reqOptions?.authInfo !== undefined ? { authInfo: reqOptions.authInfo } : {}),
        ...(reqOptions?.parsedBody !== undefined ? { parsedBody: reqOptions.parsedBody } : {}),
      });
      handlePromise.catch(() => {});
      return await Promise.race([handlePromise, abortPromise]);
    } finally {
      if (onClientAbort !== null) {
        signal.removeEventListener("abort", onClientAbort);
      }
      if (onClosingAbort !== null) {
        closingController.signal.removeEventListener("abort", onClosingAbort);
      }
      await teardown();
    }
  };

  return {
    async fetch(request: Request, reqOptions?: McpHandlerRequestOptions): Promise<Response> {
      const prepared = await prepareInboundMcpRequest(
        request,
        reqOptions,
        maxRequestBodySize,
        options.userRateLimiter,
      );
      if (prepared.kind === "short_circuit") {
        return prepared.response;
      }
      const legacy = await isLegacyRequest(prepared.request, prepared.parsedBody, {
        maxRequestBodySize,
      });
      const response = legacy
        ? await handleLegacy(prepared.request, prepared.options)
        : await modernHandler.fetch(prepared.request, prepared.options);
      return finalizeLoggedResponse(prepared.request, prepared.parsedBody, response);
    },
    close: async () => {
      if (!closing) {
        closing = true;
        closingController.abort();
      }
      const legacyClosers = [...inflightLegacy].map((fn) => fn().catch(() => {}));
      inflightLegacy.clear();
      await Promise.allSettled([modernHandler.close(), ...legacyClosers]);
    },
  };
}
