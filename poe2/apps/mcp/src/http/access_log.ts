// SPDX-License-Identifier: GPL-3.0-only
import { AsyncLocalStorage } from "node:async_hooks";
import type { ServerResponse } from "node:http";
import { isRecord, readOptionalString } from "@pob4agents/core";

export interface AccessLogEntry {
  readonly ts: string;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly durationMs: number;
  readonly clientIp: string;
  readonly accept: string | null;
  readonly protocolVersion: string | null;
  readonly rpcMethod: string | null;
  readonly toolName: string | null;
  readonly isError: boolean;
  readonly errorCode: string | null;
  readonly respBytes: number;
}

export interface McpExchangeLogMeta {
  readonly protocolVersion: string | null;
  readonly rpcMethod: string | null;
  readonly toolName: string | null;
  readonly isError: boolean;
  readonly errorCode: string | null;
  readonly respBytes: number;
}

export type AccessLogSink = (entry: AccessLogEntry) => void;

type McpExchangeLogRecorder = (meta: McpExchangeLogMeta) => void;
const mcpExchangeLogStorage = new AsyncLocalStorage<McpExchangeLogRecorder>();

export function runWithMcpExchangeLogRecorder<T>(
  recorder: McpExchangeLogRecorder,
  fn: () => Promise<T>,
): Promise<T> {
  return mcpExchangeLogStorage.run(recorder, fn);
}

export function recordMcpExchangeLogMeta(meta: McpExchangeLogMeta): void {
  mcpExchangeLogStorage.getStore()?.(meta);
}

const MAX_LOG_TOKEN_CHARS = 128;

export function sanitizeLogToken(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  let buf = "";
  let prevSpace = false;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const isCtrl =
      code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
    if (isCtrl) {
      if (!prevSpace) {
        buf += " ";
        prevSpace = true;
      }
    } else {
      buf += raw[i] ?? "";
      prevSpace = false;
    }
  }
  const cleaned = buf.trim();
  if (cleaned.length === 0) {
    return null;
  }
  return cleaned.length <= MAX_LOG_TOKEN_CHARS
    ? cleaned
    : `${cleaned.slice(0, MAX_LOG_TOKEN_CHARS - 3)}...`;
}

function byteLengthOfChunk(chunk: unknown, encoding?: unknown): number {
  if (typeof chunk === "string") {
    const enc: BufferEncoding =
      typeof encoding === "string" && Buffer.isEncoding(encoding) ? encoding : "utf8";
    return Buffer.byteLength(chunk, enc);
  }
  if (chunk instanceof Uint8Array) {
    return chunk.byteLength;
  }
  return 0;
}

/**
 * Wrap `res.write` and `res.end` on a single `ServerResponse` to count actual payload bytes
 * written (including chunked 413 and adapter-level 500 fallback responses).
 */
export function attachResponseByteCounter(res: ServerResponse): () => number {
  let totalBytes = 0;
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  function countedWrite(chunk: unknown, cb?: (error: Error | null | undefined) => void): boolean;
  function countedWrite(
    chunk: unknown,
    encoding: BufferEncoding,
    cb?: (error: Error | null | undefined) => void,
  ): boolean;
  function countedWrite(
    chunk: unknown,
    encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
    cb?: (error: Error | null | undefined) => void,
  ): boolean {
    totalBytes += byteLengthOfChunk(chunk, encodingOrCb);
    if (typeof encodingOrCb === "function") {
      return origWrite(chunk, encodingOrCb);
    }
    if (encodingOrCb !== undefined) {
      return origWrite(chunk, encodingOrCb, cb);
    }
    return origWrite(chunk);
  }

  function countedEnd(cb?: () => void): ServerResponse;
  function countedEnd(chunk: unknown, cb?: () => void): ServerResponse;
  function countedEnd(chunk: unknown, encoding: BufferEncoding, cb?: () => void): ServerResponse;
  function countedEnd(
    chunkOrCb?: unknown,
    encodingOrCb?: BufferEncoding | (() => void),
    cb?: () => void,
  ): ServerResponse {
    if (typeof chunkOrCb === "function") {
      return origEnd(chunkOrCb);
    }
    if (chunkOrCb !== undefined) {
      totalBytes += byteLengthOfChunk(chunkOrCb, encodingOrCb);
      if (typeof encodingOrCb === "function") {
        return origEnd(chunkOrCb, encodingOrCb);
      }
      if (encodingOrCb !== undefined) {
        return origEnd(chunkOrCb, encodingOrCb, cb);
      }
      return origEnd(chunkOrCb);
    }
    return origEnd();
  }

  res.write = countedWrite;
  res.end = countedEnd;
  return () => totalBytes;
}

export function extractRequestMcpHints(
  request: Request,
  parsedBody?: unknown,
): {
  readonly protocolVersion: string | null;
  readonly rpcMethod: string | null;
  readonly toolName: string | null;
} {
  let protocolVersion = sanitizeLogToken(request.headers.get("mcp-protocol-version"));
  let rpcMethod = sanitizeLogToken(request.headers.get("mcp-method"));
  let toolName = sanitizeLogToken(request.headers.get("mcp-name"));

  if (isRecord(parsedBody)) {
    const bodyMethod = readOptionalString(parsedBody, "method");
    if (rpcMethod === null && bodyMethod !== undefined) {
      rpcMethod = sanitizeLogToken(bodyMethod);
    }
    const params = isRecord(parsedBody.params) ? parsedBody.params : null;
    if (params !== null) {
      if (toolName === null && rpcMethod === "tools/call") {
        const name = readOptionalString(params, "name");
        if (name !== undefined) {
          toolName = sanitizeLogToken(name);
        }
      }
      if (protocolVersion === null) {
        const initVer = readOptionalString(params, "protocolVersion");
        if (initVer !== undefined) {
          protocolVersion = sanitizeLogToken(initVer);
        } else if (isRecord(params._meta)) {
          const metaVer = readOptionalString(
            params._meta,
            "io.modelcontextprotocol/protocolVersion",
          );
          if (metaVer !== undefined) {
            protocolVersion = sanitizeLogToken(metaVer);
          }
        }
      }
    }
  }

  return { protocolVersion, rpcMethod, toolName };
}

function extractToolErrorCodeFromText(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed) && isRecord(parsed.error)) {
      const code = readOptionalString(parsed.error, "code");
      if (code !== undefined) {
        return sanitizeLogToken(code);
      }
    }
  } catch {
    // Non-JSON tool error text; fall back to generic tool_error code.
  }
  return "tool_error";
}

export function inspectMcpResponsePayload(
  status: number,
  contentType: string | null,
  bodyText: string | null,
): { readonly isError: boolean; readonly errorCode: string | null } {
  const httpError = status >= 400;
  if (
    bodyText === null ||
    bodyText.length === 0 ||
    !(contentType?.toLowerCase().includes("application/json") ?? false)
  ) {
    return {
      isError: httpError,
      errorCode: httpError ? `http:${status}` : null,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return {
      isError: httpError,
      errorCode: httpError ? `http:${status}` : null,
    };
  }

  if (!isRecord(parsed)) {
    return {
      isError: httpError,
      errorCode: httpError ? `http:${status}` : null,
    };
  }

  if (isRecord(parsed.error)) {
    const numCode = typeof parsed.error.code === "number" ? parsed.error.code : null;
    const strCode = readOptionalString(parsed.error, "code");
    const code =
      numCode !== null
        ? `jsonrpc:${numCode}`
        : strCode !== undefined
          ? sanitizeLogToken(strCode)
          : `http:${status}`;
    return { isError: true, errorCode: code };
  }

  if (isRecord(parsed.result) && parsed.result.isError === true) {
    const content = Array.isArray(parsed.result.content) ? parsed.result.content : [];
    const first = content[0];
    if (isRecord(first) && typeof first.text === "string") {
      return {
        isError: true,
        errorCode: extractToolErrorCodeFromText(first.text),
      };
    }
    return { isError: true, errorCode: "tool_error" };
  }

  if (httpError) {
    const errField = readOptionalString(parsed, "error");
    return {
      isError: true,
      errorCode: errField !== undefined ? sanitizeLogToken(errField) : `http:${status}`,
    };
  }

  return { isError: false, errorCode: null };
}

export function formatAccessLogLine(entry: AccessLogEntry): string {
  return JSON.stringify(entry);
}
