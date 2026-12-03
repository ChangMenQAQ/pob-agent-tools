// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  compareSemver,
  isRecord,
  parseSemverTuple,
  readOptionalString,
  redactUrlCredentials,
} from "@pob4agents/core";

import {
  POBTOOLS_APP_ONLY_PREFIXES,
  POBTOOLS_DATA_ONLY_PREFIXES,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  POBTOOLS_META_FILENAME,
  rewriteGithubUrl,
} from "../constants.js";
import { UpdateAppError } from "../errors.js";
import { decodeResponseText, type HttpFetcher } from "../net/releases.js";
import { verifyPobToolsManifest } from "./trust.js";

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const DEFAULT_MAX_ZIP_ENTRIES = 5_000;
const DEFAULT_MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024;

const SAFE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const SAFE_ASSET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+()[\]-]{0,199}$/;
const WINDOWS_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/i;

const UNWRAPPED_TOP_LEVELS: ReadonlySet<string> = new Set([
  "data",
  "engine",
  "fonts",
  "poe1",
  "poe2",
  "ui",
  "pobtools",
  "filters",
]);

export interface ExtractZipOptions {
  readonly skipPrefixes?: readonly string[] | undefined;
  readonly onlyPrefixes?: readonly string[] | undefined;
  readonly maxEntries?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
  readonly maxEntryBytes?: number | undefined;
}

export interface PobToolsAssetDescriptor {
  readonly name: string;
  readonly sha256: string;
}

export interface PobToolsLatestInfo {
  readonly tag: string;
  readonly version: string;
  readonly manifest: Record<string, unknown>;
  readonly dataManifest: Record<string, unknown> | null;
  readonly signatureVerified?: boolean | undefined;
}

export interface StagePobToolsResult {
  readonly stagedFiles: Map<string, string>;
  readonly pobToolsVersion: string;
  readonly pobToolsTag: string;
  readonly dataVersion: string | null;
  readonly signatureVerified?: boolean | undefined;
}

interface ParsedCdEntry {
  readonly rawName: string;
  readonly parts: readonly string[];
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

function relMatchesPrefix(relPosixLower: string, prefix: string): boolean {
  const p = prefix
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
  return p.length > 0 && (relPosixLower === p || relPosixLower.startsWith(`${p}/`));
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (buf.readUInt32LE(pos) === EOCD_SIG) {
      return pos;
    }
  }
  throw new UpdateAppError("POE2-UPDATE-ERROR", "Invalid ZIP archive: missing EOCD signature.");
}

function parseZipCentralDirectory(buf: Buffer, maxEntries: number): ParsedCdEntry[] {
  if (buf.length < 22) {
    throw new UpdateAppError("POE2-UPDATE-ERROR", "Invalid ZIP archive: truncated buffer.");
  }
  const eocdOff = findEocdOffset(buf);
  const totalEntries = buf.readUInt16LE(eocdOff + 10);
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);

  if (totalEntries > maxEntries) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Refusing ZIP archive with ${totalEntries} entries (limit ${maxEntries}).`,
    );
  }
  if (cdOffset + cdSize > buf.length) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      "Invalid ZIP archive: central directory out of bounds.",
    );
  }

  const entries: ParsedCdEntry[] = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== CD_SIG) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        "Invalid ZIP archive: corrupt central directory entry.",
      );
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > buf.length) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", "Invalid ZIP archive: entry exceeds buffer.");
    }
    const rawName = buf.subarray(cursor + 46, nameEnd).toString("utf8");
    cursor = nameEnd + extraLen + commentLen;

    if (rawName.endsWith("/") || rawName.endsWith("\\")) {
      continue;
    }
    const norm = rawName.replaceAll("\\", "/");
    if (norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", `Unsafe zip member path: ${rawName}`);
    }
    const parts = norm.split("/").filter((seg) => seg.length > 0);
    if (parts.length === 0) {
      continue;
    }
    if (parts.some((seg) => seg === ".." || seg === ".")) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", `Zip Slip detected: ${rawName}`);
    }
    entries.push({
      rawName,
      parts,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }
  return entries;
}

/**
 * Pure-Node safe ZIP extractor (store=0 & deflate=8 via `node:zlib`) with Zip-Slip containment,
 * single-top-level folder unwrapping, prefix filters, and decompression caps.
 */
export function extractZipSafely(
  zipBytes: Uint8Array,
  destDir: string,
  options: ExtractZipOptions = {},
): Map<string, string> {
  const buf = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes);
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_ZIP_TOTAL_BYTES;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ZIP_ENTRY_BYTES;
  const onlyPrefixes = options.onlyPrefixes ?? [];
  const skipPrefixes = options.skipPrefixes ?? [];

  const entries = parseZipCentralDirectory(buf, maxEntries);
  const extracted = new Map<string, string>();
  if (entries.length === 0) {
    return extracted;
  }

  const topLevels = new Set<string>();
  for (const e of entries) {
    const first = e.parts[0];
    if (first !== undefined) {
      topLevels.add(first);
    }
  }
  const singleTop = topLevels.size === 1 ? [...topLevels][0] : undefined;
  const stripTop = singleTop !== undefined && !UNWRAPPED_TOP_LEVELS.has(singleTop.toLowerCase());

  const destResolved = path.resolve(destDir);
  fs.mkdirSync(destResolved, { recursive: true });
  let totalBytesWritten = 0;

  for (const entry of entries) {
    const parts = stripTop && entry.parts.length > 1 ? entry.parts.slice(1) : entry.parts;
    if (parts.length === 0 || parts.some((p) => p === ".." || p.length === 0)) {
      continue;
    }
    const relPosix = parts.join("/");
    const relLow = relPosix.toLowerCase();
    if (onlyPrefixes.length > 0 && !onlyPrefixes.some((op) => relMatchesPrefix(relLow, op))) {
      continue;
    }
    if (skipPrefixes.some((sp) => relMatchesPrefix(relLow, sp))) {
      continue;
    }

    const outPath = path.resolve(destResolved, ...parts);
    const relFromDest = path.relative(destResolved, outPath);
    if (relFromDest.startsWith("..") || path.isAbsolute(relFromDest)) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", `Zip Slip detected: ${entry.rawName}`);
    }

    const lfh = entry.localHeaderOffset;
    if (lfh + 30 > buf.length || buf.readUInt32LE(lfh) !== LFH_SIG) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Invalid ZIP local file header for '${entry.rawName}'.`,
      );
    }
    const lfhNameLen = buf.readUInt16LE(lfh + 26);
    const lfhExtraLen = buf.readUInt16LE(lfh + 28);
    const dataStart = lfh + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buf.length) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Truncated ZIP entry data for '${entry.rawName}'.`,
      );
    }
    const compSlice = buf.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (entry.method === 0) {
      if (compSlice.length > maxEntryBytes) {
        throw new UpdateAppError(
          "POE2-UPDATE-ERROR",
          `ZIP entry '${entry.rawName}' exceeds max size cap.`,
        );
      }
      content = compSlice;
    } else if (entry.method === 8) {
      try {
        content = zlib.inflateRawSync(compSlice, { maxOutputLength: maxEntryBytes });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new UpdateAppError(
          "POE2-UPDATE-ERROR",
          `Failed to inflate ZIP entry '${entry.rawName}': ${msg}`,
        );
      }
    } else {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Unsupported ZIP compression method ${entry.method} for '${entry.rawName}'.`,
      );
    }

    totalBytesWritten += content.length;
    if (totalBytesWritten > maxTotalBytes) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `ZIP extraction exceeded total byte cap (${maxTotalBytes} bytes).`,
      );
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content);
    extracted.set(relPosix, outPath);
  }
  return extracted;
}

function validateSafeTag(rawTag: string): string {
  const tag = rawTag.trim();
  if (tag.length === 0 || tag.includes("..") || !SAFE_TAG_RE.test(tag)) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Refusing PobTools-zh release with unsafe tag: '${tag.slice(0, 80)}'`,
    );
  }
  return tag;
}

function validateSafeZipAssetName(rawName: unknown): string {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (
    name.length === 0 ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("..") ||
    path.basename(name) !== name ||
    !SAFE_ASSET_NAME_RE.test(name) ||
    WINDOWS_DEVICE_RE.test(name) ||
    !name.toLowerCase().endsWith(".zip")
  ) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Refusing release asset with unsafe filename: '${String(rawName ?? "").slice(0, 80)}'`,
    );
  }
  return name;
}

function extractTagFromLocation(location: string): string {
  const markerIdx = location.lastIndexOf("/tag/");
  if (markerIdx >= 0) {
    const raw =
      location
        .slice(markerIdx + 5)
        .split("?")[0]
        ?.replace(/\/+$/g, "") ?? "";
    const decoded = decodeURIComponent(raw);
    return validateSafeTag(decoded);
  }
  throw new UpdateAppError(
    "POE2-UPDATE-ERROR",
    `Could not extract safe PobTools-zh release tag from Location: '${redactUrlCredentials(location)}'`,
  );
}

function isVersionGte(verA: string, verB: string | undefined): boolean {
  if (!verB || verB.trim().length === 0) {
    return true;
  }
  if (parseSemverTuple(verA) === null || parseSemverTuple(verB) === null) {
    return true;
  }
  return compareSemver(verA, verB) >= 0;
}

function readZipAssets(manifest: Readonly<Record<string, unknown>>): PobToolsAssetDescriptor[] {
  const rawAssets = manifest.assets;
  if (!Array.isArray(rawAssets)) {
    return [];
  }
  const out: PobToolsAssetDescriptor[] = [];
  for (const item of rawAssets) {
    if (!isRecord(item)) {
      continue;
    }
    const name = readOptionalString(item, "name")?.trim() ?? "";
    const sha256 = (readOptionalString(item, "sha256") ?? "").trim().toLowerCase();
    if (name.toLowerCase().endsWith(".zip")) {
      out.push({ name, sha256 });
    }
  }
  return out;
}

function pickPobToolsAppAsset(
  manifest: Readonly<Record<string, unknown>>,
): PobToolsAssetDescriptor | null {
  const zips = readZipAssets(manifest);
  if (zips.length === 0) {
    return null;
  }
  const updateZip = zips.find((a) => a.name.toLowerCase().includes("update"));
  if (updateZip !== undefined) {
    return updateZip;
  }
  const regular = zips.find((a) => {
    const low = a.name.toLowerCase();
    return !low.includes("update") && !low.includes("datav2");
  });
  return regular ?? zips[0] ?? null;
}

function pickPobToolsDataAsset(
  dataManifest: Readonly<Record<string, unknown>>,
): PobToolsAssetDescriptor | null {
  const zips = readZipAssets(dataManifest);
  const dataV2 = zips.find((a) => a.name.toLowerCase().includes("datav2"));
  return dataV2 ?? zips[0] ?? null;
}

/**
 * A signed manifest stays valid forever, so check that it is the one that was
 * asked for: a mirror must not replay an older release or swap app for data.
 */
function requireManifestIdentity(
  manifest: Readonly<Record<string, unknown>>,
  expectedTag: string,
  expectedLine: "app" | "data",
): void {
  const tag = readOptionalString(manifest, "tag");
  const line = readOptionalString(manifest, "line");
  if (tag !== expectedTag || line !== expectedLine) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `PobTools-zh manifest for '${expectedTag}' names tag '${tag ?? ""}' and line '${line ?? ""}' (expected '${expectedTag}' / '${expectedLine}').`,
    );
  }
}

export async function fetchPobToolsLatestInfo(options: {
  readonly fetcher: HttpFetcher;
  readonly mirror?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly timeoutMs?: number | undefined;
  /** PobTools-zh ECDSA P-256 keys; defaults to its pinned release keys. */
  readonly pobToolsPublicKeys?: readonly string[] | undefined;
}): Promise<PobToolsLatestInfo> {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const via = (url: string): string => rewriteGithubUrl(url, options.mirror, options.env);
  const latestResp = await options.fetcher(via(POBTOOLS_LATEST_URL), {
    redirect: "manual",
    timeoutMs,
  });

  let tag: string;
  if (
    latestResp.status === 301 ||
    latestResp.status === 302 ||
    latestResp.status === 303 ||
    latestResp.status === 307 ||
    latestResp.status === 308
  ) {
    tag = extractTagFromLocation(latestResp.headers.location ?? "");
  } else if (latestResp.status === 200 && latestResp.url.includes("/tag/")) {
    tag = extractTagFromLocation(latestResp.url);
  } else {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Unexpected HTTP ${latestResp.status} from PobTools-zh releases/latest.`,
    );
  }

  const manifestUrl = via(`${POBTOOLS_DOWNLOAD_BASE}/${tag}/PobTools-manifest-${tag}.json`);
  const mResp = await options.fetcher(manifestUrl, { timeoutMs });
  if (mResp.status !== 200) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Failed to fetch PobTools-zh manifest JSON (HTTP ${mResp.status}).`,
    );
  }
  // The asset sha256 values below are trusted only because this manifest is
  // signed, so a missing signature fails like PobTools-zh's own client does.
  const sigOutcome = await verifyPobToolsManifest(manifestUrl, mResp, options.fetcher, {
    label: `PobTools-manifest-${tag}.json`,
    publicKeys: options.pobToolsPublicKeys,
    timeoutMs,
  });
  const parsedManifest: unknown = JSON.parse(decodeResponseText(mResp));
  if (!isRecord(parsedManifest)) {
    throw new UpdateAppError("POE2-UPDATE-ERROR", "PobTools-zh manifest JSON is not an object.");
  }
  requireManifestIdentity(parsedManifest, tag, "app");

  const version = (readOptionalString(parsedManifest, "version") ?? tag.replace(/^v/i, "")).trim();
  let dataManifest: Record<string, unknown> | null = null;
  const rawDataTag = readOptionalString(parsedManifest, "dataTag")?.trim();
  if (rawDataTag && rawDataTag.length > 0) {
    const safeDataTag = validateSafeTag(rawDataTag);
    const dUrl = via(
      `${POBTOOLS_DOWNLOAD_BASE}/${safeDataTag}/PobTools-manifest-${safeDataTag}.json`,
    );
    const dResp = await options.fetcher(dUrl, { timeoutMs });
    // 404: no data release for this tag, so install without zh data. Any
    // other failure must not install silently without it: update never
    // refreshes PobTools-zh, so that install would stay that way.
    if (dResp.status !== 200 && dResp.status !== 404) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Failed to fetch PobTools-zh data manifest JSON (HTTP ${dResp.status}).`,
      );
    }
    if (dResp.status === 200) {
      await verifyPobToolsManifest(dUrl, dResp, options.fetcher, {
        label: `PobTools-manifest-${safeDataTag}.json`,
        publicKeys: options.pobToolsPublicKeys,
        timeoutMs,
      });
      const parsedData: unknown = JSON.parse(decodeResponseText(dResp));
      if (isRecord(parsedData)) {
        requireManifestIdentity(parsedData, safeDataTag, "data");
        dataManifest = parsedData;
      }
    }
  }

  return {
    tag,
    version,
    manifest: parsedManifest,
    dataManifest,
    signatureVerified: sigOutcome.verified,
  };
}

// The zip is trusted through the sha256 in its signed PobTools-zh manifest.
async function downloadAndVerifyZip(
  url: string,
  expectedSha256: string,
  assetName: string,
  fetcher: HttpFetcher,
): Promise<Uint8Array> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const resp = await fetcher(url, { timeoutMs: 60_000 });
      if (resp.status !== 200) {
        throw new UpdateAppError(
          "POE2-UPDATE-ERROR",
          `Failed to download release asset '${assetName}' (HTTP ${resp.status}).`,
        );
      }
      const actual = crypto.createHash("sha256").update(resp.body).digest("hex").toLowerCase();
      if (expectedSha256.length === 0 || actual !== expectedSha256) {
        throw new UpdateAppError(
          "POE2-UPDATE-ERROR",
          `SHA256 mismatch for '${assetName}': expected ${expectedSha256 || "<missing>"}, got ${actual}.`,
        );
      }
      return resp.body;
    } catch (err) {
      lastErr = err;
      if (err instanceof UpdateAppError && err.message.startsWith("SHA256 mismatch")) {
        throw err;
      }
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new UpdateAppError("POE2-UPDATE-ERROR", `Failed to download '${assetName}'.`);
}

export async function stagePobToolsAssets(
  stagingDir: string,
  toolsInfo: PobToolsLatestInfo,
  options: {
    readonly fetcher: HttpFetcher;
    readonly includeZh?: boolean | undefined;
    readonly mirror?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  },
): Promise<StagePobToolsResult> {
  const stagedFiles = new Map<string, string>();
  const via = (url: string): string => rewriteGithubUrl(url, options.mirror, options.env);

  const appAsset = pickPobToolsAppAsset(toolsInfo.manifest);
  if (appAsset === null) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      "No PobTools-zh app zip asset found in manifest.",
    );
  }
  const safeAppName = validateSafeZipAssetName(appAsset.name);
  const appUrl = via(
    `${POBTOOLS_DOWNLOAD_BASE}/${toolsInfo.tag}/${encodeURIComponent(safeAppName)}`,
  );
  const appBytes = await downloadAndVerifyZip(
    appUrl,
    appAsset.sha256,
    safeAppName,
    options.fetcher,
  );
  const appExtracted = extractZipSafely(
    appBytes,
    path.join(stagingDir, "_extract", path.parse(safeAppName).name),
    {
      skipPrefixes: ["PoE1", "PoE2"],
      onlyPrefixes: POBTOOLS_APP_ONLY_PREFIXES,
    },
  );
  for (const [rel, full] of appExtracted.entries()) {
    stagedFiles.set(rel, full);
  }

  let installedDataVer: string | null = null;
  const includeZh = options.includeZh !== false;
  if (includeZh && toolsInfo.dataManifest !== null) {
    const minApp = readOptionalString(toolsInfo.dataManifest, "minApp");
    if (isVersionGte(toolsInfo.version, minApp)) {
      const dataAsset = pickPobToolsDataAsset(toolsInfo.dataManifest);
      if (dataAsset !== null) {
        const rawTag =
          readOptionalString(toolsInfo.dataManifest, "tag") ??
          readOptionalString(toolsInfo.manifest, "dataTag") ??
          "";
        const safeDataTag = validateSafeTag(rawTag);
        const safeDataName = validateSafeZipAssetName(dataAsset.name);
        const dataUrl = via(
          `${POBTOOLS_DOWNLOAD_BASE}/${safeDataTag}/${encodeURIComponent(safeDataName)}`,
        );
        const dataBytes = await downloadAndVerifyZip(
          dataUrl,
          dataAsset.sha256,
          safeDataName,
          options.fetcher,
        );
        const dataExtracted = extractZipSafely(
          dataBytes,
          path.join(stagingDir, "_extract", path.parse(safeDataName).name),
          {
            skipPrefixes: ["PoE1", "PoE2"],
            onlyPrefixes: POBTOOLS_DATA_ONLY_PREFIXES,
          },
        );
        for (const [rel, full] of dataExtracted.entries()) {
          stagedFiles.set(rel, full);
        }
        installedDataVer = safeDataTag;
      }
    }
  }

  const metaPath = path.join(stagingDir, POBTOOLS_META_FILENAME);
  fs.mkdirSync(path.dirname(metaPath), { recursive: true });
  fs.writeFileSync(
    metaPath,
    `${JSON.stringify(
      {
        pobToolsVersion: toolsInfo.version,
        pobToolsTag: toolsInfo.tag,
        dataVersion: installedDataVer,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  stagedFiles.set(POBTOOLS_META_FILENAME, metaPath);

  return {
    stagedFiles,
    pobToolsVersion: toolsInfo.version,
    pobToolsTag: toolsInfo.tag,
    dataVersion: installedDataVer,
    signatureVerified: toolsInfo.signatureVerified === true,
  };
}
