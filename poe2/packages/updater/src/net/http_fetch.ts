// SPDX-License-Identifier: GPL-3.0-only
import http from "node:http";
import https from "node:https";
import { resolveProxy, USER_AGENT, validateProxyUrl } from "../constants.js";
import { createProxyAgents, PROXY_TUNNEL_SIGNAL, type ProxyAgents } from "./proxy_agents.js";
import type { HttpFetcher, HttpFetchInit, HttpFetchResponse } from "./releases.js";

const MAX_REDIRECTS = 10;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

/** Plain-HTTP loopback targets (local mirrors and test servers) never use a proxy. */
export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Whether `rawUrl` skips the proxy: loopback, or a `NO_PROXY` / `no_proxy` entry. */
export function shouldBypassProxy(
  rawUrl: string,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): boolean {
  if (isLoopbackUrl(rawUrl)) {
    return true;
  }
  // An empty NO_PROXY still lets no_proxy apply, as in curl.
  const noProxyRaw = (env.NO_PROXY?.trim() || env.no_proxy?.trim()) ?? "";
  if (noProxyRaw.length === 0) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  const hostPort = `${host}:${port}`;
  for (const rawEntry of noProxyRaw.split(",")) {
    const entry = rawEntry.trim().toLowerCase();
    if (entry.length === 0) {
      continue;
    }
    if (entry === "*" || entry === host || entry === hostPort) {
      return true;
    }
    const bare = entry.startsWith(".") ? entry.slice(1) : entry;
    if (bare.length > 0 && (host === bare || host.endsWith(`.${bare}`))) {
      return true;
    }
  }
  return false;
}

function headersOf(raw: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      out[key.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      out[key.toLowerCase()] = value.join(", ");
    }
  }
  return out;
}

function requestOnce(
  url: URL,
  init: HttpFetchInit,
  agents: ProxyAgents,
  signal: AbortSignal,
): Promise<HttpFetchResponse> {
  const isHttps = url.protocol === "https:";
  if (!isHttps && url.protocol !== "http:") {
    return Promise.reject(new Error(`Unsupported URL scheme '${url.protocol}' for ${url.href}.`));
  }
  const mod = isHttps ? https : http;
  const method = init.method ?? "GET";
  return new Promise((resolve, reject) => {
    // Rejects on abort in any socket state: a proxy can accept CONNECT and then stall the TLS
    // handshake, which neither the tunnel timeout nor the request's signal handling ends.
    const onAbort = (): void => {
      req.destroy();
      reject(signal.reason);
    };
    const options = {
      method,
      agent: isHttps ? agents.https : agents.http,
      // Hashes and signatures cover the stored bytes, so never accept a
      // content coding a mirror might apply on the fly.
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Encoding": "identity",
        ...(init.headers ?? {}),
      },
      signal,
      [PROXY_TUNNEL_SIGNAL]: signal,
    };
    const req = mod.request(url, options, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 0,
          url: url.href,
          headers: headersOf(res.headers),
          body: new Uint8Array(Buffer.concat(chunks)),
        });
      });
    });
    req.on("error", reject);
    req.on("close", () => signal.removeEventListener("abort", onAbort));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    req.end();
  });
}

/**
 * The updater's HTTP client: node:http(s) through Node's own agent proxy, so a
 * `--proxy` / `POB2_PROXY` (http:// or https://, already validated by the
 * caller) carries every release, manifest and zip download. Redirects are
 * followed unless `redirect: "manual"`; `timeoutMs` bounds the whole chain.
 */
export function createHttpFetcher(
  options: {
    readonly proxy?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): HttpFetcher {
  const env = options.env ?? process.env;
  const proxy = options.proxy ?? null;
  const direct: ProxyAgents = { http: http.globalAgent, https: https.globalAgent };
  const proxied: ProxyAgents | null = proxy === null ? null : createProxyAgents(proxy);

  return async (rawUrl: string, init: HttpFetchInit = {}): Promise<HttpFetchResponse> => {
    const timeoutMs = init.timeoutMs ?? 8_000;
    const signal = AbortSignal.timeout(timeoutMs);
    let url = new URL(rawUrl);
    for (let hop = 0; ; hop += 1) {
      const agents = proxied !== null && !shouldBypassProxy(url.href, env) ? proxied : direct;
      let resp: HttpFetchResponse;
      try {
        resp = await requestOnce(url, init, agents, signal);
      } catch (err) {
        if (signal.aborted) {
          throw new Error(`Timed out after ${timeoutMs} ms fetching ${url.href}.`, { cause: err });
        }
        throw err;
      }
      const location = resp.headers.location;
      if (
        init.redirect === "manual" ||
        !REDIRECT_STATUSES.has(resp.status) ||
        location === undefined
      ) {
        return resp;
      }
      if (hop >= MAX_REDIRECTS) {
        throw new Error(`Too many redirects (>${MAX_REDIRECTS}) fetching ${rawUrl}.`);
      }
      url = new URL(location, url);
    }
  };
}

/**
 * The caller's fetcher, or the updater's own one through the effective proxy
 * (`proxy`, then `POB2_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`).
 * An invalid or unsupported proxy URL throws `POE2-INVALID-ARGS`.
 */
export function resolveHttpFetcher(options: {
  readonly fetcher?: HttpFetcher | undefined;
  readonly proxy?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}): HttpFetcher {
  if (options.fetcher !== undefined) {
    return options.fetcher;
  }
  const env = options.env ?? process.env;
  const raw = resolveProxy(options.proxy, env);
  return createHttpFetcher({ proxy: raw === null ? null : validateProxyUrl(raw), env });
}
