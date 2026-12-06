// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { isRecord, isUnknownArray } from "../types.js";

export function canonicalizeJson(value: unknown): unknown {
  if (isUnknownArray(value)) {
    return value.map((item) => canonicalizeJson(item));
  }
  if (isRecord(value)) {
    const entries: Array<readonly [string, unknown]> = [];
    for (const key of Object.keys(value).sort()) {
      const child = value[key];
      if (child !== undefined) {
        entries.push([key, canonicalizeJson(child)]);
      }
    }
    return Object.fromEntries(entries);
  }
  return value;
}

/**
 * Produces a 100% deterministic gzip buffer:
 * - Recursively sorts all JSON object keys lexicographically.
 * - Compresses with zlib level 9 and pins header bytes 4..7 (`mtime = 0`) + byte 9 (`OS = 255`)
 *   so repeated runs across Windows/Linux/macOS produce identical SHA-256 digests.
 */
export function deterministicGzip(payload: unknown): {
  readonly gzBuffer: Buffer;
  readonly uncompressedBytes: number;
  readonly sha256: string;
} {
  const canonicalJson = JSON.stringify(canonicalizeJson(payload));
  const rawBuf = Buffer.from(canonicalJson, "utf8");
  const gzBuffer = Buffer.from(gzipSync(rawBuf, { level: 9 }));
  if (gzBuffer.byteLength >= 10) {
    gzBuffer.writeUInt32LE(0, 4); // mtime = 0
    gzBuffer[9] = 255; // RFC 1952 canonical OS unknown
  }
  const sha256 = createHash("sha256").update(gzBuffer).digest("hex");
  return { gzBuffer, uncompressedBytes: rawBuf.byteLength, sha256 };
}

export function writeGzipAtomic(
  filePath: string,
  payload: unknown,
): { readonly diskBytes: number; readonly uncompressedBytes: number; readonly sha256: string } {
  const { gzBuffer, uncompressedBytes, sha256 } = deterministicGzip(payload);
  // Round-trip verify before touching target path
  const checkText = gunzipSync(gzBuffer).toString("utf8");
  const parsedCheck: unknown = JSON.parse(checkText);
  if (parsedCheck === undefined) {
    throw new Error(`Invalid empty JSON round-trip for '${filePath}'`);
  }

  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(tmpPath, gzBuffer);
  fs.renameSync(tmpPath, filePath);
  return { diskBytes: gzBuffer.byteLength, uncompressedBytes, sha256 };
}
