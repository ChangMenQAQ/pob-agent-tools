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
const NEG_MAX_RES_RE =
  /(?:(?:^|:\s*)-\s*(\d+)%\s+to|(\d+)%\s+(?:reduced|less))\s+(?:all\s+)?Maximum\s+(Elemental|Fire|Cold|Lightning|Chaos)?\s*Resistances?\b/gi;
const INC_ATTR_REQ_RE =
  /(\d+)%?\s+(?:increased|additional|to)\s+(?:all\s+)?(?:Attribute|Strength|Dexterity|Intelligence)\s+Requirements\b/i;
const POOL_PENALTY_RE =
  /(?:(\d+)%\s+(?:reduced|less)\s+maximum\s+(?:Life|Energy\s+Shield|Mana|Effective\s+Hit\s+Pool)\b|(?:^|:\s*)-\s*(\d+)\s+to\s+maximum\s+(?:Life|Energy\s+Shield|Mana)\b|Lose\s+(\d+)%\s+of\s+maximum\s+(?:Life|Energy\s+Shield|Mana)\b)/i;
const SPIRIT_PENALTY_RE =
  /(\d+)%\s+(?:reduced|less)\s+(?:Spirit\b|(?:[A-Za-z]+\s+){0,3}Reservation\s+Efficiency\b)/i;
const DPS_PENALTY_RE =
  /(?:(\d+)%\s+less\s+(?:(?:Attack|Spell|Elemental|Physical|Chaos|Global)\s+)?Damage\b|You\s+have\s+no\s+Critical\s+Damage\s+Bonus\b)/i;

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
    const low = clean.toLowerCase();
    for (const m of clean.matchAll(NEG_MAX_RES_RE)) {
      const rawV = Number.parseInt(m[1] ?? m[2] ?? "0", 10);
      if (rawV <= 0) {
        continue;
      }
      const drop = Math.max(1, Math.round(rawV * multiplier));
      const elemTok = (m[3] ?? "elemental").toLowerCase();
      const targets = elemTok === "elemental" ? ["fire", "cold", "lightning"] : [elemTok];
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

    const mReq = INC_ATTR_REQ_RE.exec(clean);
    if (
      mReq !== null &&
      mReq[1] !== undefined &&
      !low.includes("reduced") &&
      !low.includes("less")
    ) {
      attrReqIncrease += Math.max(1, Math.round(Number.parseInt(mReq[1], 10) * multiplier));
      penaltyEx += 150.0;
      notes.push(clean);
    }
    if (POOL_PENALTY_RE.test(clean)) {
      penaltyEx += 180.0;
      notes.push(clean);
    }
    if (SPIRIT_PENALTY_RE.test(clean)) {
      penaltyEx += 180.0;
      notes.push(clean);
    }
    if (DPS_PENALTY_RE.test(clean)) {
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
