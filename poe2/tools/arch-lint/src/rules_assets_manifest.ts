// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type ArchViolation, isRecord, toPosixPath } from "./types.js";

const ASSETS_MANIFEST_REL = "assets/manifest.json";
const ASSET_SUBDIRS = ["lua", "data"] as const;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

interface AssetsManifestEntry {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

function parseManifestEntry(value: unknown): AssetsManifestEntry | null {
  if (!isRecord(value)) {
    return null;
  }
  const { file, bytes, sha256 } = value;
  if (
    typeof file !== "string" ||
    file.length === 0 ||
    typeof bytes !== "number" ||
    !Number.isInteger(bytes) ||
    bytes < 0 ||
    typeof sha256 !== "string" ||
    !SHA256_HEX_RE.test(sha256)
  ) {
    return null;
  }
  return {
    file: toPosixPath(file),
    bytes,
    sha256: sha256.toLowerCase(),
  };
}

function isSafeIndexedAssetPath(relPath: string): boolean {
  if (relPath.startsWith("/") || relPath.includes("\\")) {
    return false;
  }
  const parts = relPath.split("/");
  if (parts.length < 2 || (parts[0] !== "lua" && parts[0] !== "data")) {
    return false;
  }
  return parts.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function collectDiskAssetFiles(assetsDir: string): string[] {
  const discovered: string[] = [];

  function walk(absDir: string): void {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      const stat = fs.lstatSync(absPath);
      if (stat.isSymbolicLink()) {
        continue;
      }
      if (stat.isDirectory()) {
        walk(absPath);
      } else if (stat.isFile()) {
        discovered.push(toPosixPath(path.relative(assetsDir, absPath)));
      }
    }
  }

  for (const sub of ASSET_SUBDIRS) {
    const subDir = path.join(assetsDir, sub);
    if (!fs.existsSync(subDir)) {
      continue;
    }
    const stat = fs.lstatSync(subDir);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      walk(subDir);
    }
  }

  return discovered;
}

function verifyManifestCounts(
  parsed: Record<string, unknown>,
  indexedFiles: ReadonlySet<string>,
  violations: ArchViolation[],
): void {
  if (!isRecord(parsed.counts)) {
    return;
  }
  let luaCount = 0;
  let dataCount = 0;
  for (const file of indexedFiles) {
    if (file.startsWith("lua/")) {
      luaCount += 1;
    } else if (file.startsWith("data/")) {
      dataCount += 1;
    }
  }
  const totalCount = indexedFiles.size;
  const { lua, data, total } = parsed.counts;
  if (lua !== luaCount || data !== dataCount || total !== totalCount) {
    violations.push({
      rule: "asset-ssot",
      file: ASSETS_MANIFEST_REL,
      line: 1,
      message: `Manifest counts drift: declared {lua=${String(lua)}, data=${String(data)}, total=${String(total)}}, actual {lua=${luaCount}, data=${dataCount}, total=${totalCount}}.`,
      fix: "Update counts in 'assets/manifest.json' to match indexed lua/data entries.",
    });
  }
}

export function verifyAssetsManifest(assetsDir: string): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const manifestPath = path.join(assetsDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    violations.push({
      rule: "asset-ssot",
      file: ASSETS_MANIFEST_REL,
      line: 1,
      message: `Missing PoE2 SSOT manifest '${ASSETS_MANIFEST_REL}'.`,
      fix: "Restore 'assets/manifest.json' indexing every file in 'assets/{lua,data}/'.",
    });
    return violations;
  }

  const manifestStat = fs.lstatSync(manifestPath);
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    violations.push({
      rule: "asset-ssot",
      file: ASSETS_MANIFEST_REL,
      line: 1,
      message: `'${ASSETS_MANIFEST_REL}' must be a regular file.`,
      fix: "Replace 'assets/manifest.json' with a regular JSON file.",
    });
    return violations;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    violations.push({
      rule: "asset-ssot",
      file: ASSETS_MANIFEST_REL,
      line: 1,
      message: `Invalid JSON in '${ASSETS_MANIFEST_REL}': ${msg}`,
      fix: "Fix JSON syntax in 'assets/manifest.json'.",
    });
    return violations;
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.files)) {
    violations.push({
      rule: "asset-ssot",
      file: ASSETS_MANIFEST_REL,
      line: 1,
      message: `'${ASSETS_MANIFEST_REL}' must be a JSON object with a 'files' array.`,
      fix: "Restore the top-level 'files' array in 'assets/manifest.json'.",
    });
    return violations;
  }

  const indexedFiles = new Set<string>();
  for (let i = 0; i < parsed.files.length; i += 1) {
    const entry = parseManifestEntry(parsed.files[i]);
    if (entry === null) {
      violations.push({
        rule: "asset-ssot",
        file: ASSETS_MANIFEST_REL,
        line: 1,
        message: `Malformed manifest entry at files[${i}] (requires file, integer bytes >= 0, and 64-hex sha256).`,
        fix: "Fix the malformed entry in 'assets/manifest.json'.",
      });
      continue;
    }

    if (!isSafeIndexedAssetPath(entry.file)) {
      violations.push({
        rule: "asset-ssot",
        file: ASSETS_MANIFEST_REL,
        line: 1,
        message: `Manifest entry '${entry.file}' must point to a relative path under 'lua/' or 'data/'.`,
        fix: "Remove invalid path segments from 'assets/manifest.json'.",
      });
      continue;
    }

    if (indexedFiles.has(entry.file)) {
      violations.push({
        rule: "asset-ssot",
        file: ASSETS_MANIFEST_REL,
        line: 1,
        message: `Duplicate manifest entry for 'assets/${entry.file}'.`,
        fix: "Deduplicate entries in 'assets/manifest.json'.",
      });
      continue;
    }
    indexedFiles.add(entry.file);

    const absAsset = path.join(assetsDir, ...entry.file.split("/"));
    if (!fs.existsSync(absAsset)) {
      violations.push({
        rule: "asset-ssot",
        file: `assets/${entry.file}`,
        line: 1,
        message: `Manifest entry 'assets/${entry.file}' does not exist on disk.`,
        fix: "Restore the missing asset or remove its stale entry from 'assets/manifest.json'.",
      });
      continue;
    }

    const stat = fs.lstatSync(absAsset);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      violations.push({
        rule: "asset-ssot",
        file: `assets/${entry.file}`,
        line: 1,
        message: `Manifest entry 'assets/${entry.file}' is not a regular file.`,
        fix: "Ensure every indexed asset under 'assets/{lua,data}/' is a regular file.",
      });
      continue;
    }

    const buf = fs.readFileSync(absAsset);
    const actualBytes = buf.byteLength;
    const actualSha = createHash("sha256").update(buf).digest("hex");
    if (actualBytes !== entry.bytes) {
      violations.push({
        rule: "asset-ssot",
        file: `assets/${entry.file}`,
        line: 1,
        message: `Byte size mismatch for 'assets/${entry.file}': manifest=${entry.bytes}, disk=${actualBytes}.`,
        fix: "Refresh 'assets/manifest.json' bytes and sha256 after intentional asset updates (`pnpm assets:manifest`).",
      });
    }
    if (actualSha !== entry.sha256) {
      violations.push({
        rule: "asset-ssot",
        file: `assets/${entry.file}`,
        line: 1,
        message: `SHA-256 mismatch for 'assets/${entry.file}': manifest=${entry.sha256}, disk=${actualSha}.`,
        fix: "Refresh 'assets/manifest.json' sha256 after intentional asset updates (`pnpm assets:manifest`).",
      });
    }
  }

  for (const diskRel of collectDiskAssetFiles(assetsDir)) {
    if (!indexedFiles.has(diskRel)) {
      violations.push({
        rule: "asset-ssot",
        file: `assets/${diskRel}`,
        line: 1,
        message: `Unindexed PoE2 SSOT asset 'assets/${diskRel}' is not listed in '${ASSETS_MANIFEST_REL}'.`,
        fix: "Run `pnpm assets:manifest` to index it, or remove the stray file.",
      });
    }
  }

  verifyManifestCounts(parsed, indexedFiles, violations);
  return violations;
}
