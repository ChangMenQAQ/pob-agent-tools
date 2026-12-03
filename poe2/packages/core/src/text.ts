// SPDX-License-Identifier: GPL-3.0-only
import { countCodepoints } from "./io/output_valve.js";

/** A PoB colour code (`^7`, `^xRRGGBB`); global, so use it only with `replace`. */
export const POB_COLOR_CODE_RE = /\^(?:x[0-9A-Fa-f]{6}|\d)/g;

/** `value` with every RegExp metacharacter escaped, to match it literally. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Full-width Chinese comma, colon, parentheses, percent and enumeration comma as ASCII. */
export function normalizeZhPunct(text: string): string {
  return text
    .replaceAll("，", ",")
    .replaceAll("：", ":")
    .replaceAll("（", "(")
    .replaceAll("）", ")")
    .replaceAll("％", "%")
    .replaceAll("、", ",");
}

/** Every UTF-16 unit of `text` is ASCII. */
export function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x7f) {
      return false;
    }
  }
  return true;
}

/** A name as a lookup key: trimmed, lower-case, inner whitespace runs as one space. */
export function normalizeLookupKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/** `value` rounded half up to `decimals` places. */
export function roundDecimals(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Longest argument an error message repeats; longer ones are named by size only. */
const MAX_ECHOED_ARG_CHARS = 40;

/** Any line break, the Unicode line and paragraph separators included. */
const LINE_BREAK_RE = /[\r\n\u2028\u2029]/;

/** One line of at most `max` code points (as the inline-input guard counts), or its size. */
function boundedEcho(text: string, max: number, noun: string): string {
  const n = countCodepoints(text);
  return n <= max && !LINE_BREAK_RE.test(text) ? text : `<${n}-char ${noun}>`;
}

/**
 * `token` as an error message may show it. A long or multi-line one may be a pasted build or
 * item, which the inline-input guard promises never to echo, so only its length is shown.
 */
export function echoArg(token: string): string {
  return boundedEcho(token, MAX_ECHOED_ARG_CHARS, "argument");
}

/** Longest URL an error message repeats in full. */
const MAX_ECHOED_URL_CHARS = 240;

/**
 * `url` as an error message may show it: one line up to MAX_ECHOED_URL_CHARS code points,
 * otherwise replaced with its size so pasted payloads or multiline injections are never echoed.
 */
export function echoUrl(url: string): string {
  return boundedEcho(url, MAX_ECHOED_URL_CHARS, "URL");
}

/** Longest URL, mod or base name an error message repeats in full. */
const MAX_ECHOED_TEXT_CHARS = 120;

/**
 * `text` as an error message may show it, for values people must see to fix them: proxy and
 * mirror URLs, mod and base names. One line up to MAX_ECHOED_TEXT_CHARS is shown; anything
 * longer or multi-line may be a pasted build or item and is named by size only.
 */
export function echoText(text: string): string {
  return boundedEcho(text, MAX_ECHOED_TEXT_CHARS, "argument");
}

/** Longest path an error message repeats: the classic Windows MAX_PATH, past which a real path is rare. */
const MAX_ECHOED_PATH_CHARS = 260;

/**
 * `filePath` as an error message may show it. Real paths often pass echoArg's bound, so they
 * get MAX_PATH instead; a pasted build or item given where a path goes is longer or spans lines,
 * and is named by size only.
 */
export function echoPath(filePath: string): string {
  return boundedEcho(filePath, MAX_ECHOED_PATH_CHARS, "path");
}

const LONG_TOKEN_RE = new RegExp(`\\S{${MAX_ECHOED_PATH_CHARS + 1},}`, "gu");

/**
 * `text` (a URL, or a message built from one, such as a DNS error) with every unbroken run
 * longer than MAX_PATH named by size: no real URL or hostname is that long, but one built
 * from a pasted value is.
 */
export function boundLongTokens(text: string): string {
  return text.replace(LONG_TOKEN_RE, (tok) => `<${countCodepoints(tok)}-char argument>`);
}
