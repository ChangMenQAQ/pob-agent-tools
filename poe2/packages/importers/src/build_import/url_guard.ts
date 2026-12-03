// SPDX-License-Identifier: GPL-3.0-only
import dns from "node:dns/promises";
import net from "node:net";
import { AppError, EXIT_CODES, MAX_SHARE_XML_BYTES, redactSecrets } from "@pob4agents/core";
import type { HttpResponsePayload, NetHttpClient } from "../http/net_http.js";

export const MAX_URL_REDIRECTS = 5;

const BLOCKED_HOSTS: ReadonlySet<string> = new Set([
  "api.github.com",
  "localhost",
  "localhost.localdomain",
]);
const NUMERIC_IPV4_OBFUSCATION_RE = /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$/i;

export interface UrlGuardOptions {
  readonly allowLoopbackForTest?: boolean | undefined;
  readonly resolveHost?: ((host: string) => Promise<readonly string[]>) | undefined;
}

function parseIpv4Octets(addr: string): readonly [number, number, number, number] | null {
  const parts = addr.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) {
      return null;
    }
    const n = Number.parseInt(p, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  const [a, b, c, d] = nums;
  return a !== undefined && b !== undefined && c !== undefined && d !== undefined
    ? [a, b, c, d]
    : null;
}

function isPublicIpv4(addr: string, resolved: boolean): boolean {
  const oct = parseIpv4Octets(addr);
  if (oct === null) {
    return false;
  }
  const [a, b] = oct;
  // Clash / sing-box fake-ip benchmark range 198.18.0.0/15 allowed ONLY for DNS-resolved names.
  if (resolved && a === 198 && (b === 18 || b === 19)) {
    return true;
  }
  if (a === 0 || a === 10 || a === 127) {
    return false;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return false; // CGNAT 100.64.0.0/10
  }
  if (a === 169 && b === 254) {
    return false; // Link-local
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return false; // RFC1918
  }
  if (a === 192 && b === 168) {
    return false; // RFC1918
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return false; // Literal benchmark range
  }
  if (a >= 224) {
    return false; // Multicast & reserved
  }
  return true;
}

function isPublicIpv6(rawAddr: string, resolved: boolean): boolean {
  const addr = rawAddr.split("%")[0]?.toLowerCase() ?? "";
  if (
    addr === "::" ||
    addr === "::1" ||
    /^0(?::0){6}:0?1$/.test(addr) ||
    /^0(?::0){7}$/.test(addr)
  ) {
    return false;
  }
  const v4Dotted = /^(?:::ffff:|0:0:0:0:0:ffff:)(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  if (v4Dotted?.[1] !== undefined) {
    return isPublicIpv4(v4Dotted[1], resolved);
  }
  const v4Hex = /^(?:::ffff:|0:0:0:0:0:ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(
    addr,
  );
  if (v4Hex?.[1] !== undefined && v4Hex[2] !== undefined) {
    const hi = Number.parseInt(v4Hex[1], 16);
    const lo = Number.parseInt(v4Hex[2], 16);
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPublicIpv4(ipv4, resolved);
  }
  if (addr.startsWith("::ffff:") || addr.startsWith("64:ff9b::") || addr.startsWith("100::")) {
    return false;
  }
  // fc00::/18 fake-ip ULA allowed ONLY for DNS-resolved hostnames
  if (addr.startsWith("fc") || addr.startsWith("fd")) {
    return resolved && addr.startsWith("fc00:");
  }
  if (
    addr.startsWith("fe8") ||
    addr.startsWith("fe9") ||
    addr.startsWith("fea") ||
    addr.startsWith("feb")
  ) {
    return false; // Link-local fe80::/10
  }
  if (addr.startsWith("ff")) {
    return false; // Multicast
  }
  return true;
}

export function isPublicIpAddress(addr: string, resolved = true): boolean {
  const bare = addr.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const kind = net.isIP(bare);
  if (kind === 4) {
    return isPublicIpv4(bare, resolved);
  }
  if (kind === 6) {
    return isPublicIpv6(bare, resolved);
  }
  return false;
}

async function defaultResolveHost(host: string): Promise<readonly string[]> {
  try {
    const records = await dns.lookup(host, { all: true });
    return records.map((r) => r.address);
  } catch {
    return [];
  }
}

/**
 * Outbound anti-SSRF guard: public `https://` only (rejects loopback, RFC1918, link-local,
 * obfuscated numeric IPs, and embedded credentials) unless `allowLoopbackForTest: true`.
 */
export async function checkPublicHttpsUrl(
  rawUrl: string,
  options: UrlGuardOptions = {},
): Promise<void> {
  const safe = redactSecrets(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': invalid URL.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const scheme = parsed.protocol.toLowerCase();
  const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  const bareHost = host.replace(/^\[|\]$/g, "");

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': embedded URL credentials are not allowed.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (
    options.allowLoopbackForTest === true &&
    (scheme === "http:" || scheme === "https:") &&
    (bareHost === "127.0.0.1" || bareHost === "::1")
  ) {
    return;
  }

  if (scheme !== "https:" || bareHost.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': only public https:// share links are supported.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (
    BLOCKED_HOSTS.has(bareHost) ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local")
  ) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': host '${bareHost}' is not allowed.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const ipKind = net.isIP(bareHost);
  if (ipKind !== 0) {
    if (!isPublicIpAddress(bareHost, false)) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Refusing to fetch '${safe}': literal non-public IP '${bareHost}' is blocked (SSRF guard).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return;
  }

  if (NUMERIC_IPV4_OBFUSCATION_RE.test(bareHost)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': obfuscated numeric IP host '${bareHost}' is not allowed.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const resolver = options.resolveHost ?? defaultResolveHost;
  const resolved = await resolver(bareHost);
  for (const addr of resolved) {
    if (!isPublicIpAddress(addr, true)) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Refusing to fetch '${safe}': host '${bareHost}' resolves to a private, loopback, link-local, or reserved address.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
}

export async function fetchPublicHttps(
  client: NetHttpClient,
  url: string,
  options: UrlGuardOptions & {
    readonly timeoutMs?: number | undefined;
    readonly maxBytes?: number | undefined;
    readonly headers?: Readonly<Record<string, string>> | undefined;
  } = {},
): Promise<HttpResponsePayload> {
  const maxBytes = options.maxBytes ?? MAX_SHARE_XML_BYTES;
  let current = url;
  for (let hop = 0; hop <= MAX_URL_REDIRECTS; hop += 1) {
    await checkPublicHttpsUrl(current, options);
    const resp = await client.request({
      method: "GET",
      url: current,
      headers: options.headers,
      timeoutMs: options.timeoutMs,
      maxBytes,
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = (resp.headers.location ?? "").trim();
      if (loc.length > 0) {
        current = new URL(loc, current).toString();
        continue;
      }
    }
    return resp;
  }
  throw new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `Refusing to fetch '${redactSecrets(url)}': exceeded ${MAX_URL_REDIRECTS} redirects.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}
