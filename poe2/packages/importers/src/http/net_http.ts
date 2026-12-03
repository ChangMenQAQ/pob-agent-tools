// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";
import {
  AppError,
  EXIT_CODES,
  echoUrl,
  isTruthyEnv,
  readOptionalNumber,
  redactSecrets,
} from "@pob4agents/core";
import {
  atomicWriteFile,
  createProxyAgents,
  isLoopbackUrl,
  PROXY_TUNNEL_SIGNAL,
  resolveCacheDir,
  resolveProxy,
  shouldBypassProxy,
  USER_AGENT,
  validateProxyUrl,
} from "@pob4agents/updater";
import { isRecord } from "../shared/guards.js";

export interface HttpRequestSpec {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: string | Uint8Array | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxBytes?: number | undefined;
}

export interface HttpResponsePayload {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

export type HttpTransport = (req: HttpRequestSpec) => Promise<HttpResponsePayload>;

export interface NetHttpClientOptions {
  readonly transport?: HttpTransport | undefined;
  readonly proxy?: string | null | undefined;
  readonly offline?: boolean | undefined;
  readonly cacheDir?: string | undefined;
  readonly defaultTimeoutMs?: number | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly extraSecretsToRedact?: readonly string[] | undefined;
}

export interface CachedJsonResult<T = unknown> {
  readonly data: T;
  readonly fromCache: boolean;
  readonly stale: boolean;
  readonly staleReason?: string | undefined;
  readonly cachedAtMs: number;
}

export function isOfflineEnv(env: Readonly<NodeJS.ProcessEnv> = process.env): boolean {
  return isTruthyEnv(env.POB2_OFFLINE);
}

export function assertNotOffline(
  client: Pick<NetHttpClient, "offline" | "redact">,
  targetUrl: string,
): void {
  if (client.offline && !isLoopbackUrl(targetUrl)) {
    throw new AppError(
      "POE2-OFFLINE-BLOCKED",
      "OfflineBlocked",
      `Network request blocked because POB2_OFFLINE is enabled: ${echoUrl(client.redact(targetUrl))}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
}

function normalizeHeaders(raw: http.IncomingHttpHeaders): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") {
      out[k.toLowerCase()] = v;
    } else if (Array.isArray(v)) {
      out[k.toLowerCase()] = v.join(", ");
    }
  }
  return out;
}

function decompressBody(raw: Buffer, contentEncoding: string | undefined): Buffer {
  const enc = (contentEncoding ?? "").trim().toLowerCase();
  if (enc === "" || enc === "identity") {
    return raw;
  }
  if (enc === "gzip") {
    return zlib.gunzipSync(raw);
  }
  if (enc === "deflate") {
    return zlib.inflateSync(raw);
  }
  if (enc === "br") {
    return zlib.brotliDecompressSync(raw);
  }
  return raw;
}

function dispatchHttpRequest(
  reqOpts: http.RequestOptions,
  useHttps: boolean,
  bodyBuf: Buffer | undefined,
  maxBytes: number,
  timeoutMs: number,
  resolve: (value: HttpResponsePayload) => void,
  reject: (reason?: unknown) => void,
): void {
  const mod = useHttps ? https : http;
  let deadline: NodeJS.Timeout | undefined;
  // Closes a proxy tunnel that never reached the request (see PROXY_TUNNEL_SIGNAL).
  const tunnel = new AbortController();
  const options = { ...reqOpts, [PROXY_TUNNEL_SIGNAL]: tunnel.signal };
  const clientReq = mod.request(options, (res) => {
    clearTimeout(deadline);
    const chunks: Buffer[] = [];
    let total = 0;
    res.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      total += buf.length;
      if (total > maxBytes) {
        res.destroy(new Error(`Response exceeded max size (${maxBytes} bytes).`));
        return;
      }
      chunks.push(buf);
    });
    res.on("end", () => {
      const normHeaders = normalizeHeaders(res.headers);
      try {
        const decoded = decompressBody(Buffer.concat(chunks), normHeaders["content-encoding"]);
        resolve({ status: res.statusCode ?? 0, headers: normHeaders, body: decoded });
      } catch (err) {
        reject(err);
      }
    });
    res.on("error", reject);
  });
  clientReq.on("timeout", () => {
    clientReq.destroy(new Error(`HTTP request timed out after ${timeoutMs}ms`));
  });
  clientReq.on("error", reject);
  // A deadline for the response to start: the request's own (idle) timeout starts only once the
  // agent hands over a socket, so a proxy that accepts CONNECT and then stalls the TLS handshake
  // would hang forever. Once the response starts, the idle timeout alone governs the body. Set
  // after mod.request, which can throw (an invalid header) before any request exists.
  deadline = setTimeout(() => {
    const err = new Error(`HTTP request timed out after ${timeoutMs}ms`);
    clientReq.destroy(err);
    tunnel.abort();
    reject(err);
  }, timeoutMs);
  clientReq.on("close", () => clearTimeout(deadline));
  if (bodyBuf !== undefined) {
    clientReq.write(bodyBuf);
  }
  clientReq.end();
}

export function createNodeHttpTransport(
  proxyUrl: string | null = null,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): HttpTransport {
  const proxyProtocol = proxyUrl !== null ? new URL(proxyUrl).protocol : null;
  const proxied =
    proxyUrl !== null && (proxyProtocol === "http:" || proxyProtocol === "https:")
      ? createProxyAgents(proxyUrl)
      : null;
  return (req: HttpRequestSpec): Promise<HttpResponsePayload> =>
    new Promise((resolve, reject) => {
      let parsed: URL;
      try {
        parsed = new URL(req.url);
      } catch (err) {
        reject(new Error(`Invalid HTTP URL '${redactSecrets(req.url)}'`, { cause: err }));
        return;
      }
      const isHttps = parsed.protocol === "https:";
      const bodyBuf =
        req.body === undefined
          ? undefined
          : typeof req.body === "string"
            ? Buffer.from(req.body, "utf8")
            : Buffer.from(req.body);

      const headers: Record<string, string> = {
        "User-Agent": USER_AGENT,
        Accept: "application/json, text/plain;q=0.9, */*;q=0.8",
        "Accept-Encoding": "gzip, deflate",
        ...(req.headers ?? {}),
      };
      if (bodyBuf !== undefined && headers["Content-Length"] === undefined) {
        headers["Content-Length"] = String(bodyBuf.length);
      }

      const maxBytes = req.maxBytes ?? 32 * 1024 * 1024;
      const timeoutMs = req.timeoutMs ?? 15_000;
      const targetPort = parsed.port ? Number.parseInt(parsed.port, 10) : isHttps ? 443 : 80;
      // Node's agents tunnel HTTPS with CONNECT and send the proxy URL's credentials.
      const agents = proxied !== null && !shouldBypassProxy(req.url, env) ? proxied : null;
      const agent = agents === null ? undefined : isHttps ? agents.https : agents.http;

      dispatchHttpRequest(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: targetPort,
          path: `${parsed.pathname}${parsed.search}`,
          method: req.method,
          headers,
          timeout: timeoutMs,
          ...(agent !== undefined ? { agent } : {}),
        },
        isHttps,
        bodyBuf,
        maxBytes,
        timeoutMs,
        resolve,
        reject,
      );
    });
}

/** Atomic cache write; a cache is not the runtime dir, so permission errors stay raw. */
export function writeFileAtomic(filePath: string, data: Uint8Array | string): void {
  atomicWriteFile(filePath, data, { guardRuntimePermission: false });
}

interface DiskCacheEnvelope {
  readonly cachedAtMs: number;
  readonly payload: unknown;
}

function readDiskCacheEnvelope(filePath: string): DiskCacheEnvelope | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const rawBuf = fs.readFileSync(filePath);
    const text = filePath.endsWith(".gz")
      ? zlib.gunzipSync(rawBuf).toString("utf8")
      : rawBuf.toString("utf8");
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) {
      return null;
    }
    const cachedAtMs = readOptionalNumber(parsed, "cachedAtMs");
    if (cachedAtMs === undefined || !Object.hasOwn(parsed, "payload")) {
      return null;
    }
    return { cachedAtMs, payload: parsed.payload };
  } catch {
    return null;
  }
}

function writeDiskCacheEnvelope(filePath: string, payload: unknown, cachedAtMs: number): void {
  const json = JSON.stringify({ cachedAtMs, payload });
  const data = filePath.endsWith(".gz") ? zlib.gzipSync(Buffer.from(json, "utf8")) : json;
  writeFileAtomic(filePath, data);
}

export function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Unified L1 `net_http` client with `POB2_OFFLINE`, `POB2_PROXY`, atomic disk caching,
 * stale-on-transient-error fallback, and safe credential redaction.
 */
export class NetHttpClient {
  readonly offline: boolean;
  readonly proxy: string | null;
  readonly cacheDir: string;
  readonly hasCustomTransport: boolean;
  readonly hasExplicitCacheDir: boolean;
  private readonly defaultTimeoutMs: number;
  private readonly transport: HttpTransport;
  private readonly extraSecrets: readonly string[];

  constructor(options: NetHttpClientOptions = {}) {
    const env = options.env ?? process.env;
    this.offline = options.offline ?? isOfflineEnv(env);
    // An offline client never dials out, so a bad proxy setting must not stop it.
    const rawProxy = this.offline ? null : resolveProxy(options.proxy, env);
    this.proxy = rawProxy !== null ? validateProxyUrl(rawProxy) : null;
    this.hasCustomTransport = options.transport !== undefined;
    this.hasExplicitCacheDir = options.cacheDir !== undefined;
    this.cacheDir = options.cacheDir ?? resolveCacheDir(undefined, env);
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;
    this.transport = options.transport ?? createNodeHttpTransport(this.proxy, env);
    const proxySecretTokens: string[] = [];
    if (this.proxy !== null) {
      try {
        const pu = new URL(this.proxy);
        if (pu.password.length > 0) {
          proxySecretTokens.push(pu.password, decodeURIComponent(pu.password));
        }
      } catch {
        // Ignore parse failure; already validated above.
      }
    }
    this.extraSecrets = [...(options.extraSecretsToRedact ?? []), ...proxySecretTokens];
  }

  redact(text: string): string {
    return redactSecrets(text, this.extraSecrets);
  }

  async request(req: HttpRequestSpec): Promise<HttpResponsePayload> {
    assertNotOffline(this, req.url);
    try {
      return await this.transport({
        ...req,
        timeoutMs: req.timeoutMs ?? this.defaultTimeoutMs,
      });
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      const msg = this.redact(err instanceof Error ? err.message : String(err));
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `HTTP ${req.method} ${this.redact(req.url)} failed: ${msg}`,
        { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
      );
    }
  }

  async getCachedJson(options: {
    readonly url: string;
    readonly cacheKey: string;
    readonly ttlMs: number;
    readonly gzipCache?: boolean | undefined;
    readonly forceRefresh?: boolean | undefined;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly timeoutMs?: number | undefined;
    readonly nowMs?: number | undefined;
  }): Promise<CachedJsonResult> {
    const nowMs = options.nowMs ?? Date.now();
    const ext = options.gzipCache === true ? ".json.gz" : ".json";
    const safeKey = options.cacheKey.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const filePath = path.join(this.cacheDir, "http", `${safeKey}${ext}`);
    const existing = readDiskCacheEnvelope(filePath);

    if (
      existing !== null &&
      options.forceRefresh !== true &&
      existing.cachedAtMs <= nowMs &&
      nowMs - existing.cachedAtMs <= options.ttlMs
    ) {
      return {
        data: existing.payload,
        fromCache: true,
        stale: false,
        cachedAtMs: existing.cachedAtMs,
      };
    }

    if (this.offline && !isLoopbackUrl(options.url)) {
      if (existing !== null) {
        return {
          data: existing.payload,
          fromCache: true,
          stale: true,
          staleReason: "offline_mode",
          cachedAtMs: existing.cachedAtMs,
        };
      }
      throw new AppError(
        "POE2-OFFLINE-BLOCKED",
        "OfflineBlocked",
        `Offline mode blocked uncached request: ${this.redact(options.url)}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    try {
      const resp = await this.request({
        method: "GET",
        url: options.url,
        headers: options.headers,
        timeoutMs: options.timeoutMs,
      });
      if (resp.status >= 200 && resp.status < 300) {
        const payload: unknown = JSON.parse(resp.body.toString("utf8"));
        try {
          writeDiskCacheEnvelope(filePath, payload, nowMs);
        } catch {
          // Best-effort cache write (read-only dir should not fail request).
        }
        return { data: payload, fromCache: false, stale: false, cachedAtMs: nowMs };
      }
      if (existing !== null && isTransientHttpStatus(resp.status)) {
        return {
          data: existing.payload,
          fromCache: true,
          stale: true,
          staleReason: `http_${resp.status}`,
          cachedAtMs: existing.cachedAtMs,
        };
      }
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `HTTP ${resp.status} fetching ${this.redact(options.url)}`,
        { exitCode: EXIT_CODES.INVALID_ARGS, details: { status: resp.status } },
      );
    } catch (err) {
      if (existing !== null) {
        const reason = err instanceof Error ? this.redact(err.message) : "transient_error";
        return {
          data: existing.payload,
          fromCache: true,
          stale: true,
          staleReason: reason,
          cachedAtMs: existing.cachedAtMs,
        };
      }
      throw err;
    }
  }
}

export function createNetHttpClient(options: NetHttpClientOptions = {}): NetHttpClient {
  return new NetHttpClient(options);
}
