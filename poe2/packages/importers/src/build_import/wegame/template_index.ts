// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, normalizeZhPunct, stripRichLinks } from "@pob4agents/core";

const SLOT_RE = /\{(\d+)\}/g;
const PLUS_SPACE_RE = /[+\s]+/g;
const LEADING_TO_RE = /^\d+(?:\.\d+)?%?\s+to\s+/i;
/** The CN local-mod prefixes WeGame stat lines carry (the oracle's `_LOCAL_PREFIX_RE`). */
export const LOCAL_PREFIX_RE = /^(?:该装备的|此物品的|此装备的|该物品的)/;
const ROLL_RANGE_RE = / \(([0-9.+-]+)\)/g;
const RANGE_SEPARATORS = "-–~至到";

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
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

function replaceNumericRanges(text: string, outVals: string[]): string {
  let out = "";
  let cursor = 0;
  let i = 0;
  const len = text.length;
  while (i < len) {
    if (!isAsciiDigit(text.charCodeAt(i))) {
      i += 1;
      continue;
    }
    const aStart = i;
    const aEnd = scanUnsignedNumberEnd(text, aStart);
    let j = aEnd;
    while (j < len && /\s/.test(text.charAt(j))) {
      j += 1;
    }
    if (j >= len || !RANGE_SEPARATORS.includes(text.charAt(j))) {
      i = aEnd;
      continue;
    }
    let k = j + 1;
    while (k < len && /\s/.test(text.charAt(k))) {
      k += 1;
    }
    if (k >= len || !isAsciiDigit(text.charCodeAt(k))) {
      i = aEnd;
      continue;
    }
    const bEnd = scanUnsignedNumberEnd(text, k);
    out += text.slice(cursor, aStart);
    out += "__RNG__-__RNG__";
    outVals.push(text.slice(aStart, aEnd), text.slice(k, bEnd));
    cursor = bEnd;
    i = bEnd;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

export interface SplitTagsResult {
  readonly tags: string;
  readonly body: string;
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

export function stripDupSign(tmpl: string): string {
  return tmpl.replaceAll("++", "+").replaceAll("+-", "-").replaceAll("-+", "-");
}

function cleanMarkupForPattern(raw: string): string {
  if (!raw.includes("[") && !raw.includes(" (")) {
    return raw;
  }
  const unlinked = stripRichLinks(raw);
  return unlinked
    .replace(ROLL_RANGE_RE, (full, inner: string) => (inner.includes("-") ? "" : full))
    .trim();
}

export function buildStatSkeleton(text: string): {
  readonly pat: string;
  readonly vals: readonly string[];
} {
  const folded = foldHan(cleanMarkupForPattern(text)).trim();
  const vals: string[] = [];
  let pat: string;
  SLOT_RE.lastIndex = 0;
  if (folded.includes("{") && SLOT_RE.test(folded)) {
    SLOT_RE.lastIndex = 0;
    pat = folded.replace(SLOT_RE, "#");
  } else {
    // Handle `min - max` ranges first so `- max` is not captured as a negative number.
    const rangeMarked = replaceNumericRanges(folded, vals);
    const finalVals: string[] = [];
    let rangeIdx = 0;
    pat = rangeMarked.replace(/__RNG__|[+-]?\d+(?:\.\d+)?/g, (tok) => {
      if (tok === "__RNG__") {
        finalVals.push(vals[rangeIdx] ?? "0");
        rangeIdx += 1;
        return "#";
      }
      finalVals.push(tok);
      return "#";
    });
    vals.length = 0;
    vals.push(...finalVals);
  }
  pat = normalizeZhPunct(pat.replace(PLUS_SPACE_RE, "").toLowerCase());
  return { pat, vals };
}

interface StatTemplateEntry {
  readonly enTmpl: string;
  readonly mode: "indexed" | "hash" | "literal";
  readonly slotOrder: readonly number[];
}

/**
 * Pure skeleton-based CN/TW -> EN stat template index fed by SSOT `poe2_craft_l10n.json.gz`.
 */
export class WeGameStatTemplateIndex {
  private readonly byPat = new Map<string, StatTemplateEntry>();

  register(zhTmpl: string, enTmpl: string, overwrite = false): void {
    if (zhTmpl.length === 0 || enTmpl.length === 0) {
      return;
    }
    const { pat } = buildStatSkeleton(zhTmpl);
    if (pat.length === 0 || (!overwrite && this.byPat.has(pat))) {
      return;
    }
    const slotOrder: number[] = [];
    SLOT_RE.lastIndex = 0;
    let sm = SLOT_RE.exec(zhTmpl);
    while (sm !== null) {
      slotOrder.push(Number(sm[1]));
      sm = SLOT_RE.exec(zhTmpl);
    }
    if (slotOrder.length > 0) {
      this.byPat.set(pat, { enTmpl, mode: "indexed", slotOrder });
      return;
    }
    if (zhTmpl.includes("#") && enTmpl.includes("#")) {
      this.byPat.set(pat, { enTmpl, mode: "hash", slotOrder: [] });
      return;
    }
    this.byPat.set(pat, { enTmpl, mode: "literal", slotOrder: [] });
  }

  private render(entry: StatTemplateEntry, vals: readonly string[]): string | null {
    let out: string;
    if (entry.mode === "indexed") {
      if (vals.length !== entry.slotOrder.length) {
        return null;
      }
      const bySlot = new Map<number, string>();
      for (let i = 0; i < entry.slotOrder.length; i += 1) {
        const sIdx = entry.slotOrder[i];
        const v = vals[i];
        if (sIdx !== undefined && v !== undefined) {
          bySlot.set(sIdx, v);
        }
      }
      SLOT_RE.lastIndex = 0;
      out = entry.enTmpl.replace(SLOT_RE, (_m, g1: string) => bySlot.get(Number(g1)) ?? "0");
    } else if (entry.mode === "hash") {
      let cur = 0;
      out = entry.enTmpl.replace(/#/g, () => {
        const v = vals[cur];
        cur += 1;
        return v ?? "#";
      });
    } else {
      out = entry.enTmpl;
    }
    out = stripDupSign(out);
    if (LEADING_TO_RE.test(out)) {
      out = `+${out}`;
    }
    return out;
  }

  private lookupOnce(foldedLine: string): string | null {
    const { pat, vals } = buildStatSkeleton(foldedLine);
    const entry = this.byPat.get(pat);
    if (entry === undefined) {
      return null;
    }
    return this.render(entry, vals);
  }

  translate(foldedLine: string): string | null {
    const direct = this.lookupOnce(foldedLine);
    if (direct !== null) {
      return direct;
    }
    const stripped = foldedLine.replace(LOCAL_PREFIX_RE, "").trim();
    if (stripped !== foldedLine && stripped.length > 0) {
      return this.lookupOnce(stripped);
    }
    return null;
  }
}
