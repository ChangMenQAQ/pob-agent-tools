// SPDX-License-Identifier: GPL-3.0-only
import { compareSemver, isRecord, parseSemverTuple, readOptionalString } from "@pob4agents/core";

import {
  POB2_CHANNEL_JSON_URL,
  POB2_DOWNLOAD_BASE,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_GITCODE_DOWNLOAD_BASE,
  resolveReleaseSource,
  rewriteGithubUrl,
} from "../constants.js";
import { resolveHttpFetcher } from "./http_fetch.js";
import {
  extractHeaderSignature,
  parseSha256Sums,
  SIG_NAME,
  type SignatureVerificationResult,
  SUMS_NAME,
  verifyManifestSignature,
  verifySums,
} from "./signature.js";

export interface HttpFetchInit {
  readonly method?: "GET" | "HEAD" | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly redirect?: "follow" | "manual" | undefined;
}

export interface HttpFetchResponse {
  readonly status: number;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export type HttpFetcher = (url: string, init?: HttpFetchInit) => Promise<HttpFetchResponse>;

export interface ReleaseFetchOptions {
  readonly fetcher?: HttpFetcher | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | null | undefined;
  readonly timeoutMs?: number | undefined;
  readonly publicKeys?: readonly string[] | undefined;
}

export function decodeResponseText(resp: HttpFetchResponse): string {
  return Buffer.from(resp.body).toString("utf8");
}

export const RELEASE_PLATFORMS = [
  "windows-x64",
  "macos-arm64",
  "macos-x64",
  "linux-x64",
  "linux-arm64",
] as const;

export type ReleasePlatformTag = (typeof RELEASE_PLATFORMS)[number];

export function releasePlatformTag(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ReleasePlatformTag {
  if (platform === "win32") {
    return "windows-x64";
  }
  const osPart = platform === "darwin" ? "macos" : "linux";
  const normArch = arch === "arm64" ? "arm64" : "x64";
  if (osPart === "macos") {
    return normArch === "arm64" ? "macos-arm64" : "macos-x64";
  }
  return normArch === "arm64" ? "linux-arm64" : "linux-x64";
}

export function seaArchiveExtension(platformTag: string): "zip" | "tar.gz" {
  return platformTag === "windows-x64" ? "zip" : "tar.gz";
}

export function seaArchiveName(version: string, platformTag?: string | undefined): string {
  const cleanVer = version.trim().replace(/^(?:poe2-)?v/i, "");
  const tag = platformTag ?? releasePlatformTag();
  return `pob4agents2-${cleanVer}-${tag}.${seaArchiveExtension(tag)}`;
}

export function seaArchiveAliasName(platformTag?: string | undefined): string {
  const tag = platformTag ?? releasePlatformTag();
  return `pob4agents2-${tag}.${seaArchiveExtension(tag)}`;
}

export function isNewerReleaseVersion(candidate: string, current: string): boolean {
  if (parseSemverTuple(candidate) === null || parseSemverTuple(current) === null) {
    return false;
  }
  return compareSemver(candidate, current) > 0;
}

export function channelJsonUrl(
  options: {
    readonly source?: string | null | undefined;
    readonly mirror?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): string {
  const effSource = resolveReleaseSource(options.source, options.env);
  const baseUrl = effSource === "gitcode" ? POB2_GITCODE_CHANNEL_JSON_URL : POB2_CHANNEL_JSON_URL;
  // GitCode URLs are never rewritten by POB2_GITHUB_MIRROR (only github.com / raw.githubusercontent.com).
  return rewriteGithubUrl(baseUrl, options.mirror, options.env);
}

export function assetUrl(
  tag: string,
  name: string,
  options: {
    readonly source?: string | null | undefined;
    readonly mirror?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): string {
  const effSource = resolveReleaseSource(options.source, options.env);
  const base = effSource === "gitcode" ? POB2_GITCODE_DOWNLOAD_BASE : POB2_DOWNLOAD_BASE;
  return rewriteGithubUrl(`${base}/${tag}/${name}`, options.mirror, options.env);
}

/**
 * Resolve latest stable `poe2-vX.Y.Z` tag via static `bucket/pob2.json`
 * (GitHub or GitCode; never `/releases/latest` so PoE1 releases remain isolated).
 */
export async function latestReleaseTag(options: ReleaseFetchOptions = {}): Promise<string | null> {
  const fetcher = resolveHttpFetcher(options);
  const url = channelJsonUrl({
    source: options.source,
    mirror: options.mirror,
    env: options.env,
  });
  try {
    const resp = await fetcher(url, { timeoutMs: options.timeoutMs ?? 8_000 });
    if (resp.status !== 200) {
      return null;
    }
    const parsed: unknown = JSON.parse(decodeResponseText(resp));
    if (!isRecord(parsed)) {
      return null;
    }
    const ver = (readOptionalString(parsed, "version") ?? "").trim();
    if (ver.length === 0 || parseSemverTuple(ver) === null) {
      return null;
    }
    return ver.startsWith("poe2-v") ? ver : `poe2-v${ver.replace(/^v/i, "")}`;
  } catch {
    return null;
  }
}

/**
 * Fetch and Ed25519-verify `SHA256SUMS.txt` + `SHA256SUMS.txt.sig` for `tag`.
 * Returns null if either download fails or Ed25519 verification fails.
 */
export async function fetchSignedSums(
  tag: string,
  options: ReleaseFetchOptions = {},
): Promise<Record<string, string> | null> {
  const fetcher = resolveHttpFetcher(options);
  const sumsUrl = assetUrl(tag, SUMS_NAME, options);
  const sigUrl = assetUrl(tag, SIG_NAME, options);
  const timeoutMs = options.timeoutMs ?? 8_000;

  try {
    const [sumsResp, sigResp] = await Promise.all([
      fetcher(sumsUrl, { timeoutMs }),
      fetcher(sigUrl, { timeoutMs }),
    ]);
    if (sumsResp.status !== 200 || sigResp.status !== 200) {
      return null;
    }
    const sigText = decodeResponseText(sigResp);
    if (!verifySums(sumsResp.body, sigText, options.publicKeys)) {
      return null;
    }
    return parseSha256Sums(decodeResponseText(sumsResp));
  } catch {
    return null;
  }
}

/**
 * Verify Ed25519 signature metadata on a fetched manifest or archive response.
 * Checks the `X-Ed25519-Signature` header, else the `<url>.sig` sidecar.
 * Fail-closed (`SignatureVerificationError`) on invalid/tampered signature or missing required sig.
 */
export async function verifyFetchedPayloadSignature(
  url: string,
  resp: HttpFetchResponse,
  fetcher: HttpFetcher,
  options: {
    readonly label: string;
    readonly publicKeys?: readonly string[] | undefined;
    readonly requireSignature?: boolean | undefined;
    readonly timeoutMs?: number | undefined;
  },
): Promise<SignatureVerificationResult> {
  const headerSig = extractHeaderSignature(resp.headers);
  if (headerSig !== null) {
    return verifyManifestSignature(resp.body, headerSig, {
      label: options.label,
      publicKeys: options.publicKeys,
      requireSignature: options.requireSignature,
      source: "header",
    });
  }
  let sidecarSig: string | null = null;
  try {
    const sigResp = await fetcher(`${url}.sig`, { timeoutMs: options.timeoutMs ?? 5_000 });
    if (sigResp.status === 200) {
      sidecarSig = decodeResponseText(sigResp).trim();
    }
  } catch {
    // Missing or unreachable optional .sig sidecar handled below.
  }
  return verifyManifestSignature(resp.body, sidecarSig, {
    label: options.label,
    publicKeys: options.publicKeys,
    requireSignature: options.requireSignature,
    source: "sidecar_sig",
  });
}
