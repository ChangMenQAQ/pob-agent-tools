// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "./errors.js";
import { deflateZlib } from "./zlib/deflate.js";
import { inflateGzip, inflateRaw, inflateZlib } from "./zlib/inflate.js";

/**
 * Legitimate PoB2 build XML is at most a few MiB; anything past 64 MiB is a decompression bomb.
 */
export const MAX_SHARE_XML_BYTES = 64 * 1024 * 1024;

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const BASE64_DECODE_TABLE = buildBase64DecodeTable();
const NOT_BASE64_RE = /[^A-Za-z0-9+/]/g;

function buildBase64DecodeTable(): Int16Array {
  const table = new Int16Array(128);
  table.fill(-1);
  const std = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < std.length; i += 1) {
    table[std.charCodeAt(i)] = i;
  }
  return table;
}

/**
 * Pure ES2023 UTF-8 encoder (zero `node:buffer` or DOM `TextEncoder` dependency).
 */
export function encodeUtf8(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      }
    }
    if (cp <= 0x7f) {
      bytes.push(cp);
    } else if (cp <= 0x7ff) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp <= 0xffff) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/**
 * Pure ES2023 UTF-8 decoder with UTF-8 BOM stripping and U+FFFD replacement on malformed bytes.
 */
export function decodeUtf8(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let i = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    i = 3;
  }
  let cur = "";
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    if (b0 < 0x80) {
      cur += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[i + 1] ?? 0;
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      if ((b1 & 0xc0) === 0x80 && cp >= 0x80) {
        cur += String.fromCharCode(cp);
        i += 2;
      } else {
        cur += "\ufffd";
        i += 1;
      }
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (
        (b1 & 0xc0) === 0x80 &&
        (b2 & 0xc0) === 0x80 &&
        cp >= 0x800 &&
        (cp < 0xd800 || cp > 0xdfff)
      ) {
        cur += String.fromCharCode(cp);
        i += 3;
      } else {
        cur += "\ufffd";
        i += 1;
      }
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      const b3 = bytes[i + 3] ?? 0;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (
        (b1 & 0xc0) === 0x80 &&
        (b2 & 0xc0) === 0x80 &&
        (b3 & 0xc0) === 0x80 &&
        cp >= 0x10000 &&
        cp <= 0x10ffff
      ) {
        cur += String.fromCodePoint(cp);
        i += 4;
      } else {
        cur += "\ufffd";
        i += 1;
      }
    } else {
      cur += "\ufffd";
      i += 1;
    }

    if (cur.length >= 8192) {
      chunks.push(cur);
      cur = "";
    }
  }
  if (cur.length > 0) {
    chunks.push(cur);
  }
  return chunks.join("").replace(/^\ufeff/, "");
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64URL_ALPHABET[(triple >>> 18) & 0x3f] ?? "";
    out += BASE64URL_ALPHABET[(triple >>> 12) & 0x3f] ?? "";
    out += hasB1 ? (BASE64URL_ALPHABET[(triple >>> 6) & 0x3f] ?? "") : "=";
    out += hasB2 ? (BASE64URL_ALPHABET[triple & 0x3f] ?? "") : "=";
  }
  return out;
}

export function decodeBase64Url(code: string): Uint8Array {
  const cleaned = code.replaceAll("-", "+").replaceAll("_", "/").replace(NOT_BASE64_RE, "");
  if (cleaned.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Invalid PoB2 share code: empty share code.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const rem = cleaned.length % 4;
  if (rem === 1) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Invalid PoB2 share code: malformed base64 length.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const padded = rem === 0 ? cleaned : `${cleaned}${"=".repeat(4 - rem)}`;
  const padChars = padded.endsWith("==") ? 2 : padded.endsWith("=") ? 1 : 0;
  const byteLen = (padded.length / 4) * 3 - padChars;
  const out = new Uint8Array(byteLen);
  let outIdx = 0;

  for (let i = 0; i < padded.length; i += 4) {
    const c0 = padded.charCodeAt(i);
    const c1 = padded.charCodeAt(i + 1);
    const c2 = padded.charCodeAt(i + 2);
    const c3 = padded.charCodeAt(i + 3);
    const v0 = c0 < 128 ? (BASE64_DECODE_TABLE[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (BASE64_DECODE_TABLE[c1] ?? -1) : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? (BASE64_DECODE_TABLE[c2] ?? -1) : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? (BASE64_DECODE_TABLE[c3] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        "Invalid PoB2 share code: illegal base64 character.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIdx < byteLen) {
      out[outIdx] = (triple >>> 16) & 0xff;
      outIdx += 1;
    }
    if (outIdx < byteLen) {
      out[outIdx] = (triple >>> 8) & 0xff;
      outIdx += 1;
    }
    if (outIdx < byteLen) {
      out[outIdx] = triple & 0xff;
      outIdx += 1;
    }
  }
  return out;
}

export type InflateMode = "auto" | "zlib" | "gzip" | "raw";

export interface InflateCappedOptions {
  readonly mode?: InflateMode;
  readonly maxBytes?: number;
}

export function inflateCapped(
  rawBytes: Uint8Array,
  options: InflateCappedOptions = {},
): Uint8Array {
  const maxBytes = options.maxBytes ?? MAX_SHARE_XML_BYTES;
  const mode = options.mode ?? "auto";

  if (mode === "zlib") {
    return inflateZlib(rawBytes, maxBytes);
  }
  if (mode === "gzip") {
    return inflateGzip(rawBytes, maxBytes);
  }
  if (mode === "raw") {
    return inflateRaw(rawBytes, maxBytes);
  }

  // Auto-detect gzip (1f 8b) vs zlib vs raw deflate fallback
  if (rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b) {
    return inflateGzip(rawBytes, maxBytes);
  }
  try {
    return inflateZlib(rawBytes, maxBytes);
  } catch (err) {
    if (err instanceof AppError && err.code === "POE2-ZIP-BOMB") {
      throw err;
    }
    return inflateRaw(rawBytes, maxBytes);
  }
}

/**
 * Compress raw PoB2 XML text into a URL-safe Base64 zlib share code (pure TypeScript, 0 `node:zlib`).
 */
export function xmlToShareCode(xmlText: string): string {
  const cleanXml = xmlText.replace(/^\ufeff/, "");
  const utf8 = encodeUtf8(cleanXml);
  const compressed = deflateZlib(utf8);
  return encodeBase64Url(compressed);
}

/**
 * Decode a URL-safe Base64 PoB2 share code (zlib, gzip, or raw deflate) with a strict byte cap.
 */
export function shareCodeToXml(code: string, options: { readonly maxBytes?: number } = {}): string {
  const rawBytes = decodeBase64Url(code);
  try {
    const decompressed = inflateCapped(rawBytes, {
      mode: "auto",
      ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    });
    return decodeUtf8(decompressed);
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new AppError("POE2-IMPORT-ERROR", "ImportError", `Invalid PoB2 share code: ${detail}`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
      cause: err,
    });
  }
}
