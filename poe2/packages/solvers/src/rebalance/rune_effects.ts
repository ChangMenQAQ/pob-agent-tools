// SPDX-License-Identifier: GPL-3.0-only
import type { RebalanceStatKey } from "./types.js";

const POS_PATTERNS: ReadonlyArray<readonly [RegExp, readonly RebalanceStatKey[]]> = [
  [/\+(\d+)%\s+to\s+Fire\s+Resistance/gi, ["fire"]],
  [/\+(\d+)%\s+to\s+Cold\s+Resistance/gi, ["cold"]],
  [/\+(\d+)%\s+to\s+Lightning\s+Resistance/gi, ["lightning"]],
  [/\+(\d+)%\s+to\s+Chaos\s+Resistance/gi, ["chaos"]],
  [/\+(\d+)%\s+to\s+all\s+Elemental\s+Resistances/gi, ["fire", "cold", "lightning"]],
  [/\+(\d+)\s+to\s+Strength\b/gi, ["str"]],
  [/\+(\d+)\s+to\s+Dexterity\b/gi, ["dex"]],
  [/\+(\d+)\s+to\s+Intelligence\b/gi, ["int"]],
  [/\+(\d+)\s+to\s+all\s+Attributes\b/gi, ["str", "dex", "int"]],
  [/\+(\d+)\s+to\s+Spirit\b/gi, ["spirit"]],
];

const NEG_PATTERNS: ReadonlyArray<readonly [RegExp, readonly RebalanceStatKey[]]> = [
  [/(?:^|:\s*)-(\d+)%\s+to\s+Fire\s+Resistance/gi, ["fire"]],
  [/(?:^|:\s*)-(\d+)%\s+to\s+Cold\s+Resistance/gi, ["cold"]],
  [/(?:^|:\s*)-(\d+)%\s+to\s+Lightning\s+Resistance/gi, ["lightning"]],
  [/(?:^|:\s*)-(\d+)%\s+to\s+Chaos\s+Resistance/gi, ["chaos"]],
  [/(?:^|:\s*)-(\d+)%\s+to\s+all\s+Elemental\s+Resistances/gi, ["fire", "cold", "lightning"]],
  [/(?:^|:\s*)-(\d+)\s+to\s+Strength\b/gi, ["str"]],
  [/(?:^|:\s*)-(\d+)\s+to\s+Dexterity\b/gi, ["dex"]],
  [/(?:^|:\s*)-(\d+)\s+to\s+Intelligence\b/gi, ["int"]],
  [/(?:^|:\s*)-(\d+)\s+to\s+all\s+Attributes\b/gi, ["str", "dex", "int"]],
  [/(?:^|:\s*)-(\d+)\s+to\s+Spirit\b(?!\s+per\b)/gi, ["spirit"]],
];

const SPIRIT_PER_LEVEL_NEG_RE = /(?:^|:\s*)-(\d+)\s+to\s+Spirit\s+per\s+(\d+)\s+Levels\b/i;
const MAX_RES_SUFFIX_RE = /maximum (?:(elemental|fire|cold|lightning|chaos) )?resistances?\b/gi;
const INC_ATTR_REQ_SUFFIX_RE =
  /(?:increased|additional|to) (?:all )?(?:attribute|strength|dexterity|intelligence) requirements\b/gi;
const POOL_PCT_SUFFIX_RE =
  /(?:reduced|less) maximum (?:life|energy shield|mana|effective hit pool)\b/gi;
const POOL_FLAT_SUFFIX_RE = /to maximum (?:life|energy shield|mana)\b/gi;
const POOL_LOSE_RE = /lose \d+% of maximum (?:life|energy shield|mana)\b/i;
const SPIRIT_PENALTY_SUFFIX_RE =
  /(?:reduced|less) (?:spirit\b|(?:[a-z]+ ){0,3}reservation efficiency\b)/gi;
const DPS_LESS_SUFFIX_RE = /less (?:(?:attack|spell|elemental|physical|chaos|global) )?damage\b/gi;
const NO_CRIT_BONUS_RE = /you have no critical damage bonus\b/i;

function readPrecedingDigits(
  text: string,
  endIdx: number,
): { readonly value: number; readonly start: number } | null {
  let start = endIdx;
  while (start > 0) {
    const code = text.charCodeAt(start - 1);
    if (code >= 48 && code <= 57) {
      start -= 1;
    } else {
      break;
    }
  }
  if (start === endIdx) {
    return null;
  }
  return { value: Number.parseInt(text.slice(start, endIdx), 10), start };
}

function hasStartOrColonDashBefore(norm: string, digitStart: number): boolean {
  let j = digitStart;
  if (j > 0 && norm.charCodeAt(j - 1) === 32) {
    j -= 1;
  }
  if (j <= 0 || norm.charCodeAt(j - 1) !== 45) {
    return false;
  }
  j -= 1;
  if (j === 0) {
    return true;
  }
  if (norm.charCodeAt(j - 1) === 32) {
    j -= 1;
  }
  return j > 0 && norm.charCodeAt(j - 1) === 58;
}

function hasPrecedingPercentInt(norm: string, matchIdx: number): boolean {
  if (
    matchIdx < 3 ||
    norm.charCodeAt(matchIdx - 1) !== 32 ||
    norm.charCodeAt(matchIdx - 2) !== 37
  ) {
    return false;
  }
  return readPrecedingDigits(norm, matchIdx - 2) !== null;
}

function matchNegativeMaxResEntries(
  norm: string,
): ReadonlyArray<{ readonly value: number; readonly elem: string }> {
  const out: Array<{ readonly value: number; readonly elem: string }> = [];
  for (const m of norm.matchAll(MAX_RES_SUFFIX_RE)) {
    let idx = m.index;
    if (idx <= 0 || norm.charCodeAt(idx - 1) !== 32) {
      continue;
    }
    if (idx >= 4 && norm.slice(idx - 4, idx).toLowerCase() === "all ") {
      idx -= 4;
    }
    let rawV: number | null = null;
    if (idx >= 5 && norm.slice(idx - 5, idx).toLowerCase() === "% to ") {
      const parsed = readPrecedingDigits(norm, idx - 5);
      if (parsed !== null && hasStartOrColonDashBefore(norm, parsed.start)) {
        rawV = parsed.value;
      }
    } else if (idx >= 10 && norm.slice(idx - 10, idx).toLowerCase() === "% reduced ") {
      rawV = readPrecedingDigits(norm, idx - 10)?.value ?? null;
    } else if (idx >= 7 && norm.slice(idx - 7, idx).toLowerCase() === "% less ") {
      rawV = readPrecedingDigits(norm, idx - 7)?.value ?? null;
    }
    if (rawV !== null && rawV > 0) {
      out.push({ value: rawV, elem: (m[1] ?? "elemental").toLowerCase() });
    }
  }
  return out;
}

function matchIncreasedAttrReq(norm: string): number | null {
  for (const m of norm.matchAll(INC_ATTR_REQ_SUFFIX_RE)) {
    let idx = m.index;
    if (idx <= 0 || norm.charCodeAt(idx - 1) !== 32) {
      continue;
    }
    idx -= 1;
    if (idx > 0 && norm.charCodeAt(idx - 1) === 37) {
      idx -= 1;
    }
    const parsed = readPrecedingDigits(norm, idx);
    if (parsed !== null) {
      return parsed.value;
    }
  }
  return null;
}

function hasPoolPenalty(norm: string): boolean {
  if (POOL_LOSE_RE.test(norm)) {
    return true;
  }
  for (const m of norm.matchAll(POOL_PCT_SUFFIX_RE)) {
    if (hasPrecedingPercentInt(norm, m.index)) {
      return true;
    }
  }
  for (const m of norm.matchAll(POOL_FLAT_SUFFIX_RE)) {
    if (m.index > 0 && norm.charCodeAt(m.index - 1) === 32) {
      const parsed = readPrecedingDigits(norm, m.index - 1);
      if (parsed !== null && hasStartOrColonDashBefore(norm, parsed.start)) {
        return true;
      }
    }
  }
  return false;
}

function hasSpiritPenalty(norm: string): boolean {
  for (const m of norm.matchAll(SPIRIT_PENALTY_SUFFIX_RE)) {
    if (hasPrecedingPercentInt(norm, m.index)) {
      return true;
    }
  }
  return false;
}

function hasDpsPenalty(norm: string): boolean {
  if (NO_CRIT_BONUS_RE.test(norm)) {
    return true;
  }
  for (const m of norm.matchAll(DPS_LESS_SUFFIX_RE)) {
    if (hasPrecedingPercentInt(norm, m.index)) {
      return true;
    }
  }
  return false;
}

export interface AugmentSideEffects {
  readonly maxResDeltas: Readonly<Record<string, number>>;
  readonly reducesMaxRes: boolean;
  readonly attrReqIncrease: number;
  readonly penaltyEx: number;
  readonly penaltyNotes: readonly string[];
}

export function formatMaxResDeltas(fx: AugmentSideEffects): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(fx.maxResDeltas)) {
    if (v < 0) {
      parts.push(`${k}Max ${v}%`);
    }
  }
  return parts.join(", ");
}

export function inspectAugmentSideEffects(
  mods: readonly string[],
  multiplier = 1.0,
): AugmentSideEffects {
  const maxResDeltas: Record<string, number> = {};
  let attrReqIncrease = 0;
  let penaltyEx = 0.0;
  const notes: string[] = [];

  for (const ln of mods) {
    const clean = ln.trim();
    const norm = clean.replace(/\s+/g, " ");
    const low = clean.toLowerCase();
    for (const hit of matchNegativeMaxResEntries(norm)) {
      const drop = Math.max(1, Math.round(hit.value * multiplier));
      const targets = hit.elem === "elemental" ? ["fire", "cold", "lightning"] : [hit.elem];
      for (const tk of targets) {
        maxResDeltas[tk] = (maxResDeltas[tk] ?? 0) - drop;
      }
      notes.push(clean);
    }

    const isBeneficialDef =
      low.includes("on you") ||
      low.includes("against you") ||
      low.includes("damage taken") ||
      low.startsWith("take ") ||
      low.includes("enemies ") ||
      low.includes("delay");
    if (isBeneficialDef) {
      continue;
    }

    const reqInc = matchIncreasedAttrReq(norm);
    if (reqInc !== null && !low.includes("reduced") && !low.includes("less")) {
      attrReqIncrease += Math.max(1, Math.round(reqInc * multiplier));
      penaltyEx += 150.0;
      notes.push(clean);
    }
    if (hasPoolPenalty(norm)) {
      penaltyEx += 180.0;
      notes.push(clean);
    }
    if (hasSpiritPenalty(norm)) {
      penaltyEx += 180.0;
      notes.push(clean);
    }
    if (hasDpsPenalty(norm)) {
      penaltyEx += 120.0;
      notes.push(clean);
    }
  }

  const reducesMaxRes = Object.values(maxResDeltas).some((v) => v < 0);
  return {
    maxResDeltas,
    reducesMaxRes,
    attrReqIncrease,
    penaltyEx,
    penaltyNotes: notes,
  };
}

export function parseAugmentStatVector(
  mods: readonly string[],
  multiplier = 1.0,
  charLevel = 90,
): Record<RebalanceStatKey, number> {
  const vec: Record<RebalanceStatKey, number> = {
    str: 0,
    dex: 0,
    int: 0,
    fire: 0,
    cold: 0,
    lightning: 0,
    chaos: 0,
    spirit: 0,
  };

  for (const ln of mods) {
    const low = ln.toLowerCase();
    if (
      low.includes("while ") ||
      low.includes("if you ") ||
      low.includes("enemies ") ||
      low.includes("minions ")
    ) {
      continue;
    }
    const mSp = SPIRIT_PER_LEVEL_NEG_RE.exec(ln);
    if (mSp !== null && mSp[1] !== undefined && mSp[2] !== undefined) {
      const perVal = Number.parseInt(mSp[1], 10);
      const perLvls = Math.max(1, Number.parseInt(mSp[2], 10));
      vec.spirit -= Math.floor(Math.floor(Math.max(1, charLevel) / perLvls) * perVal * multiplier);
      continue;
    }
    for (const [pat, keys] of NEG_PATTERNS) {
      for (const m of ln.matchAll(pat)) {
        if (m[1] === undefined) {
          continue;
        }
        const val = Math.floor(Number.parseInt(m[1], 10) * multiplier);
        for (const k of keys) {
          vec[k] -= val;
        }
      }
    }
    if (ln.trim().startsWith("-")) {
      continue;
    }
    for (const [pat, keys] of POS_PATTERNS) {
      for (const m of ln.matchAll(pat)) {
        if (m[1] === undefined) {
          continue;
        }
        const val = Math.floor(Number.parseInt(m[1], 10) * multiplier);
        for (const k of keys) {
          vec[k] += val;
        }
      }
    }
  }
  return vec;
}
