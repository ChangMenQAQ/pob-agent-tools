// SPDX-License-Identifier: GPL-3.0-only
import {
  buildStatSkeleton,
  extractIndexedSlotIndices,
  hasIndexedSlot,
  LOCAL_PREFIX_RE,
  type ParsedNumberVal,
  replaceIndexedSlots,
  type SignKind,
  type SplitTagsResult,
  splitLeadingModTags,
  stripDupSign,
  stripEnRangeParens,
  type TemplateToken,
  tokenizeStatText,
} from "./template_tokens.js";

export {
  buildStatSkeleton,
  LOCAL_PREFIX_RE,
  type SplitTagsResult,
  splitLeadingModTags,
  stripDupSign,
};

const LEADING_TO_RE = /^\d+(?:\.\d+)?%?\s+to\s+/i;
const EN_POE1_DEPRECATED_RE =
  /\b(?:Critical Strike|Abyssal Sockets?|Crucible|Heist|Blighted|Delve|Sulphite|Metamorphs?|Scourge|Betrayal|Labyrinth|Harvest|Synthesised|Elder|Shaper|Maven|Watchstone|Sextant|Cluster Jewels?|Traps?|Mines?|dex|int|str)\b/i;
const EN_MALFORMED_RE = /[@<>]|\{\}|\r|\n|\\n/;

export interface RegisterTemplateOptions {
  readonly overwrite?: boolean | undefined;
  readonly priority?: number | undefined;
}

type TemplateMode = "indexed" | "hash" | "literal";

interface StatTemplateEntry {
  readonly enTmpl: string;
  readonly enNorm: string;
  readonly mode: TemplateMode;
  readonly tokens: readonly TemplateToken[];
  readonly literalCount: number;
  readonly priority: number;
  readonly qualityScore: number;
  readonly ambiguous: boolean;
}

function buildConstraintKey(tokens: readonly TemplateToken[]): string {
  return tokens
    .map((t) => (t.kind === "literal" ? `L:${t.sign}${t.value}` : `S:${t.sign}`))
    .join("|");
}

function canonicalizeEnForCompare(en: string, tokens: readonly TemplateToken[]): string {
  const slotPos = new Map<number, number>();
  let pos = 0;
  for (const t of tokens) {
    if (t.kind === "slot") {
      if (!slotPos.has(t.slotIndex)) {
        slotPos.set(t.slotIndex, pos);
      }
      pos += 1;
    } else if (t.kind === "hash") {
      pos += 1;
    }
  }
  const canonical = replaceIndexedSlots(en, (slotIdx) => {
    const p = slotPos.get(slotIdx);
    return p !== undefined ? `$${p}` : `{${slotIdx}}`;
  });
  return canonical.replace(/\s+/g, " ").trim().toLowerCase();
}

function isPluralVariantPair(a: string, b: string): number {
  const stripArticles = (s: string): string[] =>
    s
      .replace(/\$(\d+)/g, "{#}")
      .split(" ")
      .filter((w) => w !== "a" && w !== "an");
  const tokensA = stripArticles(a);
  const tokensB = stripArticles(b);
  if (tokensA.length !== tokensB.length) {
    return 0;
  }
  let dir = 0;
  for (let i = 0; i < tokensA.length; i += 1) {
    const wa = tokensA[i] ?? "";
    const wb = tokensB[i] ?? "";
    if (wa === wb) {
      continue;
    }
    if (wa === `${wb}s` || wa === `${wb}es` || (wb === "is" && wa === "are")) {
      if (dir === -1) return 0;
      dir = 1;
    } else if (wb === `${wa}s` || wb === `${wa}es` || (wa === "is" && wb === "are")) {
      if (dir === 1) return 0;
      dir = -1;
    } else {
      return 0;
    }
  }
  return dir;
}

const CONFLICT_OPPOSITE_PAIRS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/\bgains?\b/, /\bloses?\b/],
  [/\bincreased\b/, /\breduced\b/],
  [/\bmore\b/, /\bless\b/],
  [/\badditional\b/, /\bfewer\b/],
  [/\bdeals?\b/, /\btakes?\b/],
  [/\brecover\b/, /\blose\b/],
  [/\bcannot\b/, /\bcan\b/],
  [/\bmaximum\b/, /\bminimum\b/],
];

const CONFLICT_DOMAIN_REGEXES: readonly RegExp[] = [
  /\bfire\b/,
  /\bcold\b/,
  /\blightning\b/,
  /\bchaos\b/,
  /\bphysical\b/,
  /\blife\b/,
  /\bmana\b/,
  /\benergy shield\b/,
  /\bspirit\b/,
  /\bstrength\b/,
  /\bdexterity\b/,
  /\bintelligence\b/,
  /\barmour\b/,
  /\bevasion\b/,
];

const CANNOT_RE = /\bcannot\b/;
const TAKEN_RE = /\btaken\b/;
const NO_NON_RE = /\bno non-/;
const RES_IS_RE = /\bresistance is \$\d+%/;
const STARTING_POINT_CLASS_RE = /\bfrom the ([a-z]+)'s starting point\b/;

const ZH_STARTING_POINT_CLASSES: ReadonlyArray<readonly [string, string]> = [
  ["圣堂武僧", "templar"],
  ["圣骑士", "templar"],
  ["暗影刺客", "shadow"],
  ["暗影", "shadow"],
  ["雇佣兵", "mercenary"],
  ["女猎手", "huntress"],
  ["女猎人", "huntress"],
  ["女术士", "sorceress"],
  ["女术者", "sorceress"],
  ["德鲁伊", "druid"],
  ["游侠", "ranger"],
  ["遊侠", "ranger"],
  ["战士", "warrior"],
  ["魔巫", "sorceress"],
  ["女巫", "witch"],
  ["佣兵", "mercenary"],
  ["武僧", "monk"],
  ["决斗者", "duelist"],
];

function hasStartingPointClassContradiction(unsignedPat: string, enLower: string): boolean {
  const m = STARTING_POINT_CLASS_RE.exec(enLower);
  const enClass = m?.[1];
  if (enClass === undefined) {
    return false;
  }
  for (const [zhClass, mappedEn] of ZH_STARTING_POINT_CLASSES) {
    if (unsignedPat.includes(zhClass)) {
      return mappedEn !== enClass;
    }
  }
  return false;
}

function extractSlotSequence(canonicalEn: string): string {
  const seq: string[] = [];
  for (const m of canonicalEn.matchAll(/\$\d+/g)) {
    seq.push(m[0]);
  }
  return seq.join(",");
}

function hasTrueSemanticConflict(a: string, b: string): boolean {
  if (extractSlotSequence(a) !== extractSlotSequence(b)) {
    return true;
  }
  for (const [r1, r2] of CONFLICT_OPPOSITE_PAIRS) {
    if ((r1.test(a) && r2.test(b)) || (r2.test(a) && r1.test(b))) {
      return true;
    }
  }
  if (CANNOT_RE.test(a) !== CANNOT_RE.test(b)) {
    return true;
  }
  if (TAKEN_RE.test(a) !== TAKEN_RE.test(b)) {
    return true;
  }
  if (NO_NON_RE.test(a) !== NO_NON_RE.test(b)) {
    return true;
  }
  if (RES_IS_RE.test(a) !== RES_IS_RE.test(b)) {
    return true;
  }
  const classA = STARTING_POINT_CLASS_RE.exec(a)?.[1];
  const classB = STARTING_POINT_CLASS_RE.exec(b)?.[1];
  if (classA !== undefined && classB !== undefined && classA !== classB) {
    return true;
  }
  for (const re of CONFLICT_DOMAIN_REGEXES) {
    if (re.test(a) !== re.test(b)) {
      return true;
    }
  }
  return false;
}

function countChar(text: string, code: number): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === code) {
      n += 1;
    }
  }
  return n;
}

function scoreEnglishTemplate(en: string, zhPercentCount: number, mode: TemplateMode): number {
  let score = 0;
  if (mode === "indexed") {
    score += 20;
  } else if (mode === "hash") {
    score += 10;
  }
  const enPercentCount = countChar(en, 37);
  if (zhPercentCount > 0 && enPercentCount === zhPercentCount) {
    score += 10;
  } else if (zhPercentCount > 0 && enPercentCount !== zhPercentCount) {
    score -= 10;
  }
  if (/\bCritical Hit\b/i.test(en)) {
    score += 12;
  }
  if (/\bfrom Allocated Passives in Radius\b/i.test(en)) {
    score += 12;
  }
  if (/\bto (?:Fire|Cold|Lightning|Chaos|all Elemental) Resistances?\b/i.test(en)) {
    score += 8;
  }
  if (/\bto (?:Strength|Dexterity|Intelligence|all Attributes)\b/i.test(en)) {
    score += 8;
  }
  if (/\{\d+\}\s+of\s+(?:Life|Mana|Energy Shield)\b/i.test(en)) {
    score -= 12;
  }
  if (EN_POE1_DEPRECATED_RE.test(en)) {
    score -= 15;
  }
  if (/^\{\d+\}\s+(?:dex|int|str)$/i.test(en.trim())) {
    score -= 25;
  }
  if (/\bResistance is \{\d+\}%/i.test(en)) {
    score -= 6;
  }
  return score;
}

function isCompatibleSign(tmplSign: SignKind, valSign: SignKind): boolean {
  if (tmplSign === "-") {
    return valSign === "-";
  }
  if (tmplSign === "+") {
    return valSign === "+" || valSign === "";
  }
  return true;
}

function validateIndexedSlots(tokens: readonly TemplateToken[], enTmpl: string): boolean {
  const available = new Set<number>();
  for (const t of tokens) {
    if (t.kind === "slot") {
      available.add(t.slotIndex);
    }
  }
  const indices = extractIndexedSlotIndices(enTmpl);
  if (indices.length === 0) {
    return false;
  }
  for (const idx of indices) {
    if (!available.has(idx)) {
      return false;
    }
  }
  return true;
}

function countHashes(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 35) {
      n += 1;
    }
  }
  return n;
}

function shouldReplaceEntry(
  existing: StatTemplateEntry,
  incoming: StatTemplateEntry,
  overwrite: boolean,
): "replace" | "keep" | "ambiguous" {
  // Hard invariant: literal templates may NEVER overwrite indexed/hash templates.
  if (incoming.mode === "literal" && existing.mode !== "literal") {
    return "keep";
  }
  if (existing.mode === "literal" && incoming.mode !== "literal") {
    return "replace";
  }
  const incomingSlots = incoming.tokens.length - incoming.literalCount;
  if (incoming.mode === "indexed" && existing.mode === "hash" && incomingSlots >= 2) {
    return "replace";
  }
  if (
    existing.mode === "indexed" &&
    !existing.ambiguous &&
    incoming.mode === "hash" &&
    incomingSlots >= 2
  ) {
    return "keep";
  }
  if (incoming.priority > existing.priority) {
    return "replace";
  }
  if (incoming.priority < existing.priority) {
    return "keep";
  }
  if (existing.enNorm === incoming.enNorm) {
    return "keep";
  }
  if (overwrite) {
    return "replace";
  }
  if (existing.ambiguous) {
    return "keep";
  }
  if (incoming.mode === "indexed" && existing.mode === "hash") {
    return "replace";
  }
  if (existing.mode === "indexed" && incoming.mode === "hash") {
    return "keep";
  }
  if (hasTrueSemanticConflict(existing.enNorm, incoming.enNorm)) {
    return "ambiguous";
  }
  const pluralDir = isPluralVariantPair(incoming.enNorm, existing.enNorm);
  if (pluralDir > 0) {
    return "replace";
  }
  if (pluralDir < 0) {
    return "keep";
  }
  if (incoming.qualityScore > existing.qualityScore) {
    return "replace";
  }
  if (incoming.qualityScore < existing.qualityScore) {
    return "keep";
  }
  return incoming.enTmpl.length < existing.enTmpl.length ? "replace" : "keep";
}

interface MatchCandidate {
  readonly entry: StatTemplateEntry;
  readonly exactMinusMatches: number;
  readonly exactPlusMatches: number;
}

function selectBestMatchCandidate(candidates: readonly MatchCandidate[]): MatchCandidate | null {
  if (candidates.length === 0) {
    return null;
  }
  let maxMinus = -1;
  let maxLiteral = -1;
  for (const c of candidates) {
    if (
      c.exactMinusMatches > maxMinus ||
      (c.exactMinusMatches === maxMinus && c.entry.literalCount > maxLiteral)
    ) {
      maxMinus = c.exactMinusMatches;
      maxLiteral = c.entry.literalCount;
    }
  }
  const topTier = candidates.filter(
    (c) => c.exactMinusMatches === maxMinus && c.entry.literalCount === maxLiteral,
  );
  // If any top-tier candidate is an unambiguous explicit `+` match, drop ambiguous candidates
  // from the tier so an ambiguous neutral `S:` never shadows an unambiguous explicit `S:+`,
  // while remaining strictly transitive (order-independent) over the full candidate set.
  const hasExplicitClean = topTier.some((c) => !c.entry.ambiguous && c.exactPlusMatches > 0);
  const eligible = hasExplicitClean ? topTier.filter((c) => !c.entry.ambiguous) : topTier;

  let best = eligible[0] ?? null;
  for (let i = 1; i < eligible.length; i += 1) {
    const c = eligible[i];
    if (c === undefined || best === null) {
      continue;
    }
    if (c.entry.priority !== best.entry.priority) {
      if (c.entry.priority > best.entry.priority) best = c;
    } else if (c.exactPlusMatches !== best.exactPlusMatches) {
      if (c.exactPlusMatches > best.exactPlusMatches) best = c;
    } else if (!c.entry.ambiguous && best.entry.ambiguous) {
      best = c;
    }
  }
  return best;
}

/**
 * Skeleton-based CN/TW -> EN stat template index fed by SSOT `poe2_craft_l10n.json.gz`
 * and optional runtime `Data/poe2/{zh-rTW,zh-rCN}/stats.json` overlays.
 *
 * Separates literal numbers from `{N}` slots, preserves `+`/`-` polarity, protects
 * parameterized templates against literal overwrites, and guards same-level ambiguity.
 */
export class WeGameStatTemplateIndex {
  private readonly buckets = new Map<string, Map<string, StatTemplateEntry>>();

  register(
    zhTmpl: string,
    enTmpl: string,
    overwriteOrOptions: boolean | RegisterTemplateOptions = false,
  ): void {
    const overwrite =
      typeof overwriteOrOptions === "boolean"
        ? overwriteOrOptions
        : overwriteOrOptions.overwrite === true;
    const priority =
      typeof overwriteOrOptions === "boolean" ? 100 : (overwriteOrOptions.priority ?? 100);

    const cleanedEn = stripEnRangeParens(enTmpl);
    if (zhTmpl.length === 0 || cleanedEn.length === 0 || EN_MALFORMED_RE.test(cleanedEn)) {
      return;
    }

    const parsed = tokenizeStatText(zhTmpl, true);
    if (
      parsed.unsignedPat.length === 0 ||
      hasStartingPointClassContradiction(parsed.unsignedPat, cleanedEn.toLowerCase())
    ) {
      return;
    }

    let hasSlot = false;
    let hasHash = false;
    let literalCount = 0;
    for (const t of parsed.tokens) {
      if (t.kind === "slot") hasSlot = true;
      else if (t.kind === "hash") hasHash = true;
      else literalCount += 1;
    }

    let mode: TemplateMode;
    if (hasSlot) {
      if (!validateIndexedSlots(parsed.tokens, cleanedEn)) {
        return;
      }
      mode = "indexed";
    } else if (hasHash) {
      const zhHashes = parsed.tokens.length - literalCount;
      if (zhHashes !== countHashes(cleanedEn)) {
        return;
      }
      mode = "hash";
    } else {
      if (hasIndexedSlot(cleanedEn) || cleanedEn.includes("#")) {
        return;
      }
      mode = "literal";
    }

    const constraintKey = buildConstraintKey(parsed.tokens);
    let bucket = this.buckets.get(parsed.unsignedPat);
    if (bucket === undefined) {
      bucket = new Map<string, StatTemplateEntry>();
      this.buckets.set(parsed.unsignedPat, bucket);
    }

    const zhPercentCount = countChar(parsed.unsignedPat, 37);
    const incoming: StatTemplateEntry = {
      enTmpl: cleanedEn,
      enNorm: canonicalizeEnForCompare(cleanedEn, parsed.tokens),
      mode,
      tokens: parsed.tokens,
      literalCount,
      priority,
      qualityScore: scoreEnglishTemplate(cleanedEn, zhPercentCount, mode),
      ambiguous: false,
    };

    const existing = bucket.get(constraintKey);
    if (existing === undefined) {
      bucket.set(constraintKey, incoming);
      return;
    }

    const decision = shouldReplaceEntry(existing, incoming, overwrite);
    if (decision === "replace") {
      bucket.set(constraintKey, incoming);
    } else if (decision === "ambiguous") {
      bucket.set(constraintKey, { ...existing, ambiguous: true });
    }
  }

  private render(entry: StatTemplateEntry, vals: readonly ParsedNumberVal[]): string | null {
    if (entry.ambiguous || vals.length !== entry.tokens.length) {
      return null;
    }
    let out: string;
    if (entry.mode === "indexed") {
      const bySlot = new Map<
        number,
        { readonly val: ParsedNumberVal; readonly tmplSign: SignKind }
      >();
      for (let i = 0; i < entry.tokens.length; i += 1) {
        const tok = entry.tokens[i];
        const v = vals[i];
        if (tok === undefined || v === undefined) {
          return null;
        }
        if (tok.kind === "slot") {
          bySlot.set(tok.slotIndex, { val: v, tmplSign: tok.sign });
        }
      }
      out = replaceIndexedSlots(entry.enTmpl, (slotIdx, offset) => {
        const bound = bySlot.get(slotIdx);
        if (bound === undefined) {
          return "0";
        }
        const prevChar = offset > 0 ? entry.enTmpl.charAt(offset - 1) : "";
        if (bound.tmplSign !== "" && (prevChar === "+" || prevChar === "-")) {
          return bound.val.unsigned;
        }
        return bound.val.signed;
      });
    } else if (entry.mode === "hash") {
      const hashVals: Array<{ readonly val: ParsedNumberVal; readonly tmplSign: SignKind }> = [];
      for (let i = 0; i < entry.tokens.length; i += 1) {
        const tok = entry.tokens[i];
        const v = vals[i];
        if (tok?.kind === "hash" && v !== undefined) {
          hashVals.push({ val: v, tmplSign: tok.sign });
        }
      }
      let cur = 0;
      out = entry.enTmpl.replace(/#/g, (_m, offset: number) => {
        const bound = hashVals[cur];
        cur += 1;
        if (bound === undefined) {
          return "#";
        }
        const prevChar = offset > 0 ? entry.enTmpl.charAt(offset - 1) : "";
        if (bound.tmplSign !== "" && (prevChar === "+" || prevChar === "-")) {
          return bound.val.unsigned;
        }
        return bound.val.signed;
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
    const parsed = tokenizeStatText(foldedLine, false);
    const bucket = this.buckets.get(parsed.unsignedPat);
    if (bucket === undefined) {
      return null;
    }
    const candidates: MatchCandidate[] = [];

    for (const entry of bucket.values()) {
      if (entry.tokens.length !== parsed.vals.length) {
        continue;
      }
      let ok = true;
      let exactMinusMatches = 0;
      let exactPlusMatches = 0;
      for (let i = 0; i < entry.tokens.length; i += 1) {
        const tok = entry.tokens[i];
        const v = parsed.vals[i];
        if (tok === undefined || v === undefined) {
          ok = false;
          break;
        }
        if (tok.kind === "literal") {
          const literalSignOk = tok.sign === "-" ? v.sign === "-" : v.sign !== "-";
          if (!literalSignOk || tok.value !== v.unsigned) {
            ok = false;
            break;
          }
        } else if (!isCompatibleSign(tok.sign, v.sign)) {
          ok = false;
          break;
        }
        if (tok.sign === "-" && v.sign === "-") {
          exactMinusMatches += 1;
        } else if (tok.sign === "+" && v.sign === "+") {
          exactPlusMatches += 1;
        }
      }
      if (ok) {
        candidates.push({ entry, exactMinusMatches, exactPlusMatches });
      }
    }

    const best = selectBestMatchCandidate(candidates);
    if (best === null) {
      return null;
    }
    return this.render(best.entry, parsed.vals);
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
