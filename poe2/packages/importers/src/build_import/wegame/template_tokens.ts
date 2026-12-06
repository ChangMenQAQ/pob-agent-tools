// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, normalizeZhPunct, stripRichLinks } from "@pob4agents/core";

export const SLOT_RE = /\{(\d+)(?::[^}]*)?\}/g;
/** The CN local-mod prefixes WeGame stat lines carry (the oracle's `_LOCAL_PREFIX_RE`). */
export const LOCAL_PREFIX_RE = /^(?:该装备的|此物品的|此装备的|该物品的)/;

const HALF_ROLL_RANGE_RE = / \(([0-9.+-]+)\)/g;
const FULL_RANGE_PAREN_RE = /\s*（([^（）()，。：；、]+?)\s*[-–]\s*([^（）()，。：；、]+?)）/g;
const HALF_CJK_RANGE_PAREN_RE =
  /\s*\(([^()，。：；、\s]*[\u4e00-\u9fff][^()，。：；、]*?)\s*[-–]\s*([^()，。：；、]*[\u4e00-\u9fff][^()，。：；、\s]*?)\)/g;
const EN_NAMED_RANGE_PAREN_RE = /\s*\([A-Z][A-Za-z' ]*-[A-Z][A-Za-z' ]*\)/g;
const RANGE_SEPARATORS = "-–~至到";
const CJK_OR_NUM_SIDE_RE = /^[\u4e00-\u9fff]|^[+-]?\d+(?:\.\d+)?%?$/;

export type SignKind = "" | "+" | "-";

export interface ParsedNumberVal {
  readonly sign: SignKind;
  readonly unsigned: string;
  readonly signed: string;
}

export type TemplateToken =
  | { readonly kind: "slot"; readonly slotIndex: number; readonly sign: SignKind }
  | { readonly kind: "hash"; readonly sign: SignKind }
  | { readonly kind: "literal"; readonly value: string; readonly sign: SignKind };

export interface TokenizedStat {
  readonly unsignedPat: string;
  readonly signedPat: string;
  readonly tokens: readonly TemplateToken[];
  readonly vals: readonly ParsedNumberVal[];
}

export interface SplitTagsResult {
  readonly tags: string;
  readonly body: string;
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isWhitespace(ch: string): boolean {
  return (
    ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\u00a0" || ch === "\u3000"
  );
}

function scanUnsignedNumberEnd(text: string, start: number): number {
  let i = start;
  while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
    i += 1;
  }
  if (i === start) {
    return start;
  }
  if (i + 1 < text.length && text.charCodeAt(i) === 46 && isAsciiDigit(text.charCodeAt(i + 1))) {
    i += 1;
    while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
      i += 1;
    }
  }
  return i;
}

function scanSlotEnd(
  text: string,
  start: number,
): { readonly end: number; readonly index: number } | null {
  if (text.charCodeAt(start) !== 123) {
    return null;
  }
  let i = start + 1;
  const numStart = i;
  while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
    i += 1;
  }
  if (i === numStart || i >= text.length) {
    return null;
  }
  const index = Number.parseInt(text.slice(numStart, i), 10);
  if (text.charCodeAt(i) === 58) {
    const close = text.indexOf("}", i + 1);
    if (close < 0) {
      return null;
    }
    return { end: close + 1, index };
  }
  if (text.charCodeAt(i) === 125) {
    return { end: i + 1, index };
  }
  return null;
}

function startsTokenAt(text: string, pos: number, isTemplate: boolean): boolean {
  if (pos >= text.length) {
    return false;
  }
  const ch = text.charCodeAt(pos);
  if (isAsciiDigit(ch)) {
    return true;
  }
  if (isTemplate) {
    if (ch === 35) {
      return true;
    }
    if (ch === 123 && scanSlotEnd(text, pos) !== null) {
      return true;
    }
  }
  return false;
}

/**
 * Strip GGG roll-range parentheses ` (10-20)` and full-width/half-width named range
 * annotations such as `（阿曼娜姆-乌拉曼）` or `（沃拉娜-欧罗什）` without touching
 * meaningful non-range parentheticals like `（火焰词缀）` or `(local)`.
 */
export function stripWeGameRangeParens(text: string): string {
  if (text.length === 0) {
    return "";
  }
  let out = text;
  if (out.includes(" (")) {
    out = out.replace(HALF_ROLL_RANGE_RE, (full, inner: string) =>
      inner.includes("-") ? "" : full,
    );
  }
  if (out.includes("（")) {
    out = out.replace(FULL_RANGE_PAREN_RE, (full, left: string, right: string) =>
      CJK_OR_NUM_SIDE_RE.test(left.trim()) && CJK_OR_NUM_SIDE_RE.test(right.trim()) ? "" : full,
    );
  }
  if (out.includes("(")) {
    out = out.replace(HALF_CJK_RANGE_PAREN_RE, "");
  }
  return out.trim();
}

/**
 * Clean English template text from `stats.json` by unwrapping `[Key|Display]` rich links
 * and stripping GGG variant-range annotations like `(Amanamu-Ulaman)` / `(Vorana-Olroth)`.
 */
export function stripEnRangeParens(text: string): string {
  if (text.length === 0) {
    return "";
  }
  const unlinked = stripRichLinks(text);
  const cleaned = unlinked.includes("(") ? unlinked.replace(EN_NAMED_RANGE_PAREN_RE, "") : unlinked;
  return cleaned.trim();
}

/**
 * Strip leading PoB2 modifier tags (e.g. `{enchant}{rune}`, `{crafted}`, `{ corrupt }`)
 * so CN normalization and template matching operate on the inner stat text.
 */
export function splitLeadingModTags(raw: string): SplitTagsResult {
  const trimmed = raw.trim();
  let pos = 0;
  while (pos < trimmed.length && trimmed.charCodeAt(pos) === 123) {
    const close = trimmed.indexOf("}", pos + 1);
    if (close <= pos + 1) {
      break;
    }
    const nestedOpen = trimmed.indexOf("{", pos + 1);
    if (nestedOpen !== -1 && nestedOpen < close) {
      break;
    }
    pos = close + 1;
  }
  if (pos > 0) {
    return { tags: trimmed.slice(0, pos), body: trimmed.slice(pos).trim() };
  }
  return { tags: "", body: trimmed };
}

export function signVal(val: string): string {
  return val.startsWith("+") || val.startsWith("-") ? val : `+${val}`;
}

export function stripDupSign(tmpl: string): string {
  return tmpl
    .replaceAll("++", "+")
    .replaceAll("+-", "-")
    .replaceAll("-+", "-")
    .replaceAll("--", "-");
}

function cleanMarkupForPattern(raw: string): string {
  const unlinked = raw.includes("[") ? stripRichLinks(raw) : raw;
  return stripWeGameRangeParens(unlinked);
}

/**
 * Linear-time tokenizer separating range separators from unary `+`/`-` polarity
 * and separating literal numbers from `{N}` slots / `#` placeholders.
 */
export function tokenizeStatText(raw: string, isTemplate: boolean): TokenizedStat {
  const folded = foldHan(cleanMarkupForPattern(raw)).trim();
  const tokens: TemplateToken[] = [];
  const vals: ParsedNumberVal[] = [];
  let unsignedOut = "";
  let signedOut = "";
  let i = 0;
  let lastWasNumeric = false;
  const len = folded.length;

  while (i < len) {
    const ch = folded.charAt(i);
    if (isWhitespace(ch)) {
      i += 1;
      continue;
    }

    if (lastWasNumeric && RANGE_SEPARATORS.includes(ch)) {
      let next = i + 1;
      while (next < len && isWhitespace(folded.charAt(next))) {
        next += 1;
      }
      let probe = next;
      if (probe < len && (folded.charAt(probe) === "+" || folded.charAt(probe) === "-")) {
        probe += 1;
        while (probe < len && isWhitespace(folded.charAt(probe))) {
          probe += 1;
        }
      }
      if (startsTokenAt(folded, probe, isTemplate)) {
        unsignedOut += "-";
        signedOut += "-";
        i = next;
        lastWasNumeric = false;
        continue;
      }
    }

    let sign: SignKind = "";
    let tokenStart = i;
    if (!lastWasNumeric && (ch === "+" || ch === "-")) {
      let probe = i + 1;
      while (probe < len && isWhitespace(folded.charAt(probe))) {
        probe += 1;
      }
      if (startsTokenAt(folded, probe, isTemplate)) {
        sign = ch === "+" ? "+" : "-";
        tokenStart = probe;
      }
    }

    if (isTemplate && folded.charCodeAt(tokenStart) === 123) {
      const slot = scanSlotEnd(folded, tokenStart);
      if (slot !== null) {
        tokens.push({ kind: "slot", slotIndex: slot.index, sign });
        unsignedOut += "#";
        signedOut += `${sign}#`;
        i = slot.end;
        lastWasNumeric = true;
        continue;
      }
    }

    if (isTemplate && folded.charCodeAt(tokenStart) === 35) {
      tokens.push({ kind: "hash", sign });
      unsignedOut += "#";
      signedOut += `${sign}#`;
      i = tokenStart + 1;
      lastWasNumeric = true;
      continue;
    }

    if (tokenStart < len && isAsciiDigit(folded.charCodeAt(tokenStart))) {
      const end = scanUnsignedNumberEnd(folded, tokenStart);
      const numStr = folded.slice(tokenStart, end);
      const signedStr = sign.length > 0 ? `${sign}${numStr}` : numStr;
      tokens.push({ kind: "literal", value: numStr, sign });
      vals.push({ sign, unsigned: numStr, signed: signedStr });
      unsignedOut += "#";
      signedOut += `${sign}#`;
      i = end;
      lastWasNumeric = true;
      continue;
    }

    unsignedOut += ch;
    signedOut += ch;
    lastWasNumeric = ch === "%" || ch === "％" ? lastWasNumeric : false;
    i += 1;
  }

  return {
    unsignedPat: normalizeZhPunct(unsignedOut.toLowerCase()),
    signedPat: normalizeZhPunct(signedOut.toLowerCase()),
    tokens,
    vals,
  };
}

export function buildStatSkeleton(text: string): {
  readonly pat: string;
  readonly vals: readonly string[];
} {
  SLOT_RE.lastIndex = 0;
  const isTemplate = text.includes("{") && SLOT_RE.test(text);
  const parsed = tokenizeStatText(text, isTemplate);
  return {
    pat: parsed.signedPat,
    vals: parsed.vals.map((v) => v.signed),
  };
}
