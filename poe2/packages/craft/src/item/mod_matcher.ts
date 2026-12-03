// SPDX-License-Identifier: GPL-3.0-only
/**
 * Tier-bracket scoring and out-of-range detection for trilingual item mod matching (#34-B1).
 * Pure isomorphic module (0 node:* imports).
 */

import { stripNumbersToPattern } from "../catalog/slug_compiler.js";
import type { AffixSide, ModEntry } from "../types.js";
import { extractBounds, extractValues } from "./clipboard_parser.js";

export function pickBestModEntry(
  candidates: readonly ModEntry[],
  opts: {
    readonly ilvl: number;
    readonly sideHint: AffixSide | null;
    readonly tierHint: number | null;
    readonly nameHint: string | null;
    readonly isCrafted: boolean;
    readonly isDesecrated: boolean;
    readonly vals: readonly number[];
    readonly catalystScalar: number;
  },
): ModEntry | null {
  const sideMatched =
    opts.sideHint !== null ? candidates.filter((m) => m.affixSide === opts.sideHint) : candidates;
  const filtered = sideMatched.length > 0 ? sideMatched : candidates;
  if (filtered.length === 0) return null;

  let best: ModEntry | null = null;
  let bestScore = -Infinity;
  let bestNegDist = -Infinity;
  let bestNegTier = -Infinity;
  const nameLow = opts.nameHint !== null ? opts.nameHint.toLowerCase() : null;

  for (const m of filtered) {
    let score = 0.0;
    if (opts.isDesecrated) {
      score += m.sourcePool === "desecrated" ? 140.0 : 20.0;
    } else if (opts.isCrafted) {
      score += m.isCraftedPool ? 140.0 : 20.0;
    } else {
      score += m.sourcePool === "normal" ? 100.0 : m.isCraftedPool ? 35.0 : 15.0;
    }
    score += m.requiredLevel <= opts.ilvl ? 30.0 : -180.0;
    if (nameLow !== null && m.affixName.length > 0 && m.affixName.toLowerCase() === nameLow) {
      score += 400.0;
    }
    if (opts.tierHint !== null) {
      score +=
        m.displayTier === opts.tierHint ? 300.0 : -100.0 * Math.abs(m.displayTier - opts.tierHint);
    }

    const bounds = extractBounds(m.statText);
    let dist = 0.0;
    if (opts.vals.length > 0 && bounds.length > 0) {
      let allIn = true;
      const n = Math.min(opts.vals.length, bounds.length);
      for (let i = 0; i < n; i += 1) {
        const v = opts.vals[i];
        const b = bounds[i];
        if (v === undefined || b === undefined) continue;
        const [lo, hi] = b;
        const dRaw = lo <= v && v <= hi ? 0.0 : Math.min(Math.abs(v - lo), Math.abs(v - hi));
        let dBest = dRaw;
        if (opts.catalystScalar > 1.0) {
          const vu = v / opts.catalystScalar;
          const dCat = lo <= vu && vu <= hi ? 0.0 : Math.min(Math.abs(vu - lo), Math.abs(vu - hi));
          dBest = Math.min(dRaw, dCat);
        }
        if (dBest > 0.0) {
          allIn = false;
          dist += dBest;
        }
      }
      score += allIn ? 320.0 : -Math.min(500.0, dist * 8.0);
    }

    const negDist = -dist;
    const negTier = -m.displayTier;
    const isBetter =
      best === null ||
      score > bestScore ||
      (score === bestScore &&
        (negDist > bestNegDist || (negDist === bestNegDist && negTier > bestNegTier)));
    if (isBetter) {
      best = m;
      bestScore = score;
      bestNegDist = negDist;
      bestNegTier = negTier;
    }
  }
  return best;
}

export function maxBoundsPerPos(cands: readonly ModEntry[]): number[] {
  const maxPerPos: number[] = [];
  for (const m of cands) {
    const bounds = extractBounds(m.statText);
    for (let i = 0; i < bounds.length; i += 1) {
      const hi = bounds[i]?.[1] ?? 0;
      if (i >= maxPerPos.length) maxPerPos.push(hi);
      else if (hi > (maxPerPos[i] ?? 0)) maxPerPos[i] = hi;
    }
  }
  return maxPerPos;
}

export function hybridValsPlausible(
  cands: readonly ModEntry[],
  vals: readonly number[],
  catScalar: number,
): boolean {
  if (vals.length === 0 || cands.length === 0) return true;
  const maxPerPos = maxBoundsPerPos(cands);
  if (maxPerPos.length === 0) return true;
  const n = Math.min(vals.length, maxPerPos.length);
  for (let i = 0; i < n; i += 1) {
    if ((vals[i] ?? 0) > (maxPerPos[i] ?? 0) * catScalar * 1.25 + 1e-6) return false;
  }
  return true;
}

export function checkOutOfRangeWarning(
  lookupMod: string,
  cands: readonly ModEntry[],
  vals: readonly number[],
  catScalar: number,
  hybridSublinePats: ReadonlySet<string>,
): string | null {
  if (vals.length === 0 || cands.length === 0) return null;
  const maxPerPos = maxBoundsPerPos(cands);
  const n = Math.min(vals.length, maxPerPos.length);
  for (let i = 0; i < n; i += 1) {
    const v = vals[i] ?? 0;
    const maxHi = maxPerPos[i] ?? 0;
    if (v > maxHi * catScalar + 1e-6) {
      const hasHybrid = hybridSublinePats.has(stripNumbersToPattern(lookupMod));
      const hint = hasHybrid
        ? "composite pure+hybrid prefix or sanctified roll"
        : "sanctified/corrupted or stacked roll";
      return `[out-of-range] \`${lookupMod}\` exceeds single-mod max ${maxHi} (${hint}).`;
    }
  }
  return null;
}

/** #34-B1 defense-in-depth: extract numeric rolls from translated text, falling back to raw line. */
export function extractRollValues(lookupMod: string, rawMod: string): number[] {
  const fromLookup = extractValues(lookupMod);
  return fromLookup.length > 0 ? fromLookup : extractValues(rawMod);
}
