// SPDX-License-Identifier: GPL-3.0-only
import {
  createMcpHandler,
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  isJsonContentType,
  isLegacyRequest,
  type McpHandlerRequestOptions,
  type McpServerFactory,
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

export interface DualEraMcpHandler {
  readonly fetch: (request: Request, options?: McpHandlerRequestOptions) => Promise<Response>;
  readonly close: () => Promise<void>;
}

export interface DualEraMcpHandlerOptions {
  readonly maxRequestBodySize?: number | undefined;
  readonly onerror?: ((error: Error) => void) | undefined;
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

/**
 * Legacy 2025-era clients that send only `Accept: application/json`, only `Accept: text/event-stream`,
 * `* / *`, or omit `Accept` should still be served cleanly by the stateless JSON response transport
 * instead of receiving HTTP 406. Explicit unrelated media types (e.g. `image/png`) stay untouched.
 */
function normalizeLegacyAcceptRequest(request: Request): Request {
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
  return new Request(request, { headers });
}

async function peekJsonBodyForLog(request: Request, parsedBody?: unknown): Promise<unknown> {
  if (!hasActiveMcpExchangeLogRecorder()) {
    return undefined;
  }
  if (parsedBody !== undefined) {
    return parsedBody;
  }
  if (request.method.toUpperCase() !== "POST") {
    return undefined;
  }
  if (!isJsonContentType(request.headers.get("content-type"))) {
    return undefined;
  }
  try {
    const text = await request.clone().text();
    if (text.length === 0) {
      return undefined;
    }
    return JSON.parse(text);
  } catch {
    return undefined;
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
    const normalizedReq = normalizeLegacyAcceptRequest(request);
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
      const parsedForLog = await peekJsonBodyForLog(request, reqOptions?.parsedBody);
      const legacy = await isLegacyRequest(request, reqOptions?.parsedBody, {
        maxRequestBodySize,
      });
      const response = legacy
        ? await handleLegacy(request, reqOptions)
        : await modernHandler.fetch(request, reqOptions);
      return finalizeLoggedResponse(request, parsedForLog, response);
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
