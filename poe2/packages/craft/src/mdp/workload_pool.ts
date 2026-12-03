// SPDX-License-Identifier: GPL-3.0-only
/**
 * Workload S1 (`WORKLOAD_SPEC.md#s1-craft-mdp`) bit-packed state, mod-pool compiler,
 * and canonical `mergeDistCanonical`. Pure isomorphic module (0 node:* imports).
 */

import type { RawModEntry, RawModsViewData, WorkloadCraftCase } from "../catalog/schemas.js";

export const DESECRATED_DEFAULT_WEIGHT = 2500;

export interface WorkloadCompiledMod {
  readonly poolId: 0 | 1;
  readonly side: 1 | 2;
  readonly modId: string;
  readonly level: number;
  readonly weight: number;
  readonly family0: string;
  readonly families: readonly string[];
}

export interface WorkloadDistPair {
  readonly stateKey: number;
  readonly prob: number;
}

export interface WorkloadRawAction {
  readonly kind: "restart" | "lever";
  readonly rawCost: number;
  readonly numOmens: number;
  readonly trans: readonly WorkloadDistPair[];
}

export interface WorkloadHitProb {
  readonly idx: number;
  readonly prob: number;
}

export interface WorkloadAddProbs {
  readonly hits: readonly WorkloadHitProb[];
  readonly missP: number;
  readonly missS: number;
}

export interface WorkloadLeverPrice {
  readonly name: string;
  readonly cost: number;
}

export function packMdpState(
  rarity: number,
  hitMask: number,
  nPref: number,
  nSuff: number,
  hasCrafted: number,
  hasDesecrated: number,
  hasFractured: number,
  hasAbyss: number,
): number {
  return (
    ((rarity & 3) << 16) |
    ((hitMask & 63) << 10) |
    ((nPref & 7) << 7) |
    ((nSuff & 7) << 4) |
    ((hasCrafted & 1) << 3) |
    ((hasDesecrated & 1) << 2) |
    ((hasFractured & 1) << 1) |
    (hasAbyss & 1)
  );
}

function resolveWorkloadPrice(
  name: string,
  prices: Readonly<Record<string, number>>,
  fallbacks: Readonly<Record<string, number>>,
  poolCat?: "essence" | "perfect_essence" | "alloy",
): number | null {
  const direct = prices[name];
  if (direct !== undefined) return direct;
  if (poolCat === "essence") {
    if (name.startsWith("Lesser ")) return fallbacks.lesser_essence ?? 0.2;
    if (name.startsWith("Greater ")) return fallbacks.greater_essence ?? 3.5;
    return fallbacks.essence ?? 1.0;
  }
  if (poolCat === "perfect_essence") return fallbacks.perfect_essence ?? 42.0;
  if (poolCat === "alloy") return fallbacks.alloy ?? 55.0;
  return null;
}

function filterWorkloadPool(
  mods: readonly WorkloadCompiledMod[],
  ilvl: number,
  floor: number,
): WorkloadCompiledMod[] {
  const ok: WorkloadCompiledMod[] = [];
  for (let i = 0; i < mods.length; i += 1) {
    const m = mods[i];
    if (m !== undefined && m.level <= ilvl) ok.push(m);
  }
  if (floor <= 1 || ok.length === 0) return ok;
  const maxReq = new Map<string, number>();
  for (let i = 0; i < ok.length; i += 1) {
    const m = ok[i];
    if (m === undefined) continue;
    const key = `${m.poolId}:${m.side}:${m.family0}`;
    const prev = maxReq.get(key);
    if (prev === undefined || m.level > prev) maxReq.set(key, m.level);
  }
  const out: WorkloadCompiledMod[] = [];
  for (let i = 0; i < ok.length; i += 1) {
    const m = ok[i];
    if (m === undefined) continue;
    const mr = maxReq.get(`${m.poolId}:${m.side}:${m.family0}`) ?? -1;
    if (mr >= floor) {
      if (m.level >= floor) out.push(m);
    } else if (m.level === mr) {
      out.push(m);
    }
  }
  return out;
}

function workloadUnveil3(
  elig: readonly WorkloadCompiledMod[],
  targetIds: ReadonlySet<string>,
): number {
  let totalW = 0;
  let hitW = 0;
  let missCount = 0;
  const missCounts = new Map<number, number>();
  for (let i = 0; i < elig.length; i += 1) {
    const m = elig[i];
    if (m === undefined || m.weight <= 0) continue;
    totalW += m.weight;
    if (targetIds.has(m.modId)) {
      hitW += m.weight;
    } else {
      missCount += 1;
      missCounts.set(m.weight, (missCounts.get(m.weight) ?? 0) + 1);
    }
  }
  if (totalW <= 0 || hitW <= 0) return 0.0;
  if (missCount < 3) return 1.0;
  const missSum = totalW - hitW;
  const grouped = [...missCounts.entries()].sort((a, b) => a[0] - b[0]);

  let pAllMiss = 0.0;
  for (const [wi, ci] of grouped) {
    const rem1 = totalW - wi;
    if (rem1 <= 0) continue;
    const p1 = wi / totalW;
    let inner = 0.0;
    for (const [wj, cj] of grouped) {
      const cntJ = wj === wi ? cj - 1 : cj;
      if (cntJ <= 0) continue;
      const rem2 = rem1 - wj;
      if (rem2 <= 0) continue;
      const remMw = missSum - wi - wj;
      if (remMw > 0) inner += cntJ * (wj / rem1) * (remMw / rem2);
    }
    pAllMiss += ci * p1 * inner;
  }
  return Math.max(0.0, Math.min(1.0, 1.0 - pAllMiss));
}

export function mergeDistCanonical(items: readonly WorkloadDistPair[]): WorkloadDistPair[] {
  const acc = new Map<number, number>();
  for (const it of items) {
    if (it.prob > 1e-12) {
      acc.set(it.stateKey, (acc.get(it.stateKey) ?? 0.0) + it.prob);
    }
  }
  if (acc.size === 0) return [];
  const keys = [...acc.keys()].sort((a, b) => a - b);
  let tot = 0.0;
  for (const k of keys) tot += acc.get(k) ?? 0.0;
  if (tot <= 0.0) return [];
  if (Math.abs(tot - 1.0) <= 1e-9) {
    return keys.map((k) => ({ stateKey: k, prob: acc.get(k) ?? 0.0 }));
  }
  const inv = 1.0 / tot;
  return keys.map((k) => ({ stateKey: k, prob: (acc.get(k) ?? 0.0) * inv }));
}

function hasAnyFamily(families: readonly string[], blocked: ReadonlySet<string>): boolean {
  for (const f of families) {
    if (blocked.has(f)) return true;
  }
  return false;
}

function compileWorkloadPool(
  rawMods: readonly RawModEntry[],
  ilvl: number,
  poolId: 0 | 1,
): WorkloadCompiledMod[] {
  const out: WorkloadCompiledMod[] = [];
  for (const m of rawMods) {
    const gt = Math.trunc(m.gen_type_id ?? 0);
    const lvl = Math.trunc(m.level ?? 1);
    const rawW = Math.trunc(m.drop_chance ?? 0);
    const w = poolId === 0 ? rawW : rawW > 1 ? rawW : DESECRATED_DEFAULT_WEIGHT;
    if ((gt === 1 || gt === 2) && lvl <= ilvl && (poolId === 1 || w > 0)) {
      const fams = m.families.length > 0 ? m.families : ["Unknown"];
      out.push({
        poolId,
        side: gt,
        modId: m.mod_id ?? "None",
        level: lvl,
        weight: w,
        family0: fams[0] ?? "Unknown",
        families: fams,
      });
    }
  }
  return out;
}

function compileWorkloadEssences(
  rawMods: readonly RawModEntry[],
  tSets: readonly ReadonlySet<string>[],
  prices: Readonly<Record<string, number>>,
  fallbacks: Readonly<Record<string, number>>,
  isPerfect: boolean,
): WorkloadLeverPrice[][] {
  const matched: WorkloadLeverPrice[][] = tSets.map(() => []);
  const seen: Set<string>[] = tSets.map(() => new Set<string>());
  for (const m of rawMods) {
    const mid = m.mod_id ?? "";
    const nm = m.name ?? "";
    const cat = isPerfect ? (m.is_alloy ? "alloy" : "perfect_essence") : "essence";
    const cost = resolveWorkloadPrice(nm, prices, fallbacks, cat);
    if (cost === null) continue;
    for (let i = 0; i < tSets.length; i += 1) {
      const ts = tSets[i];
      const si = seen[i];
      const mi = matched[i];
      if (ts !== undefined && si !== undefined && mi !== undefined) {
        if (ts.has(mid) && !si.has(nm) && mi.length < 2) {
          si.add(nm);
          mi.push({ name: nm, cost });
        }
      }
    }
  }
  return matched;
}

export class CompiledWorkloadContext {
  readonly slug: string;
  readonly ilvl: number;
  readonly maxP: number;
  readonly maxS: number;
  readonly boneFamily: string | null;
  readonly baseCostEx: number;
  readonly prices: Readonly<Record<string, number>>;
  readonly nTargets: number;
  readonly fullMask: number;
  readonly tSets: readonly ReadonlySet<string>[];
  readonly tSides: Int32Array;
  readonly tFams: readonly string[];
  readonly startKey: number;
  readonly normMods: readonly WorkloadCompiledMod[];
  readonly desecMods: readonly WorkloadCompiledMod[];
  readonly matchEss: readonly (readonly WorkloadLeverPrice[])[];
  readonly matchPerf: readonly (readonly WorkloadLeverPrice[])[];
  private readonly ncache = new Map<number, WorkloadAddProbs>();
  private readonly dcache = new Map<number, WorkloadAddProbs>();

  constructor(
    weightsData: RawModsViewData,
    craftCase: WorkloadCraftCase,
    prices: Readonly<Record<string, number>>,
    fallbacks: Readonly<Record<string, number>>,
  ) {
    this.slug = craftCase.slug;
    this.ilvl = craftCase.ilvl;
    this.maxP = craftCase.maxPrefixes;
    this.maxS = craftCase.maxSuffixes;
    this.boneFamily = craftCase.boneFamily;
    this.baseCostEx = craftCase.baseCostEx;
    this.prices = prices;
    this.nTargets = craftCase.targets.length;
    this.fullMask = (1 << this.nTargets) - 1;
    this.tSets = craftCase.targets.map((t) => new Set(t.matchingModIds));
    this.tSides = new Int32Array(this.nTargets);
    const fams: string[] = [];
    for (let i = 0; i < this.nTargets; i += 1) {
      const t = craftCase.targets[i];
      if (t !== undefined) {
        this.tSides[i] = t.side === "prefix" ? 1 : 2;
        fams.push(t.family);
      }
    }
    this.tFams = fams;
    this.startKey = packMdpState(0, 0, 0, 0, 0, 0, 0, 0);

    const pools = weightsData.classes[this.slug]?.pools;
    this.normMods = compileWorkloadPool(pools?.normal ?? [], this.ilvl, 0);
    this.desecMods = compileWorkloadPool(pools?.desecrated ?? [], this.ilvl, 1);
    this.matchEss = compileWorkloadEssences(
      pools?.essence ?? [],
      this.tSets,
      prices,
      fallbacks,
      false,
    );
    this.matchPerf = compileWorkloadEssences(
      pools?.perfect_essence ?? [],
      this.tSets,
      prices,
      fallbacks,
      true,
    );
  }

  priceOf(name: string): number {
    return this.prices[name] ?? 0.0;
  }

  private blockedFamilies(hitMask: number): Set<string> {
    const blocked = new Set<string>();
    for (let i = 0; i < this.nTargets; i += 1) {
      if ((hitMask & (1 << i)) !== 0) {
        const fam = this.tFams[i];
        if (fam !== undefined) blocked.add(fam);
      }
    }
    return blocked;
  }

  normalAddProbs(openP: boolean, openS: boolean, floor: number, hitMask: number): WorkloadAddProbs {
    const key = (openP ? 1 : 0) | (openS ? 2 : 0) | (floor << 2) | (hitMask << 10);
    const cached = this.ncache.get(key);
    if (cached !== undefined) return cached;
    const blocked = this.blockedFamilies(hitMask);
    const pre = this.normMods.filter(
      (m) =>
        ((m.side === 1 && openP) || (m.side === 2 && openS)) && !hasAnyFamily(m.families, blocked),
    );
    const mods = filterWorkloadPool(pre, this.ilvl, floor);
    let totW = 0;
    let prefW = 0;
    for (const m of mods) {
      totW += m.weight;
      if (m.side === 1) prefW += m.weight;
    }
    if (totW <= 0) {
      const empty: WorkloadAddProbs = { hits: [], missP: 0.0, missS: 0.0 };
      this.ncache.set(key, empty);
      return empty;
    }
    const suffW = totW - prefW;
    const hits: WorkloadHitProb[] = [];
    let hwP = 0;
    let hwS = 0;
    for (let i = 0; i < this.nTargets; i += 1) {
      if ((hitMask & (1 << i)) !== 0) continue;
      const ts = this.tSets[i];
      if (ts === undefined) continue;
      let wi = 0;
      for (const m of mods) {
        if (ts.has(m.modId)) wi += m.weight;
      }
      if (wi > 0) {
        hits.push({ idx: i, prob: wi / totW });
        if (this.tSides[i] === 1) hwP += wi;
        else hwS += wi;
      }
    }
    const res: WorkloadAddProbs = {
      hits,
      missP: Math.max(0.0, (prefW - hwP) / totW),
      missS: Math.max(0.0, (suffW - hwS) / totW),
    };
    this.ncache.set(key, res);
    return res;
  }

  desecrateProbs(
    openP: boolean,
    openS: boolean,
    floor: number,
    hitMask: number,
    echoes: boolean,
  ): WorkloadAddProbs {
    const key =
      (openP ? 1 : 0) | (openS ? 2 : 0) | (echoes ? 4 : 0) | (floor << 3) | (hitMask << 11);
    const cached = this.dcache.get(key);
    if (cached !== undefined) return cached;
    const blocked = this.blockedFamilies(hitMask);
    const elig: WorkloadCompiledMod[] = [];
    for (const poolList of [this.normMods, this.desecMods]) {
      const pre = poolList.filter(
        (m) =>
          ((m.side === 1 && openP) || (m.side === 2 && openS)) &&
          !hasAnyFamily(m.families, blocked),
      );
      for (const fm of filterWorkloadPool(pre, this.ilvl, floor)) elig.push(fm);
    }
    if (elig.length === 0) {
      const empty: WorkloadAddProbs = { hits: [], missP: 0.0, missS: 0.0 };
      this.dcache.set(key, empty);
      return empty;
    }
    const hits: WorkloadHitProb[] = [];
    let rem = 1.0;
    for (let i = 0; i < this.nTargets; i += 1) {
      if ((hitMask & (1 << i)) !== 0) continue;
      const ts = this.tSets[i];
      if (ts === undefined) continue;
      let p3 = workloadUnveil3(elig, ts);
      if (echoes) p3 = 1.0 - (1.0 - p3) ** 2;
      if (p3 > 0.0) {
        const eff = Math.min(rem, p3);
        hits.push({ idx: i, prob: eff });
        rem = Math.max(0.0, rem - eff);
      }
    }
    let totW = 0;
    let prefW = 0;
    for (const m of elig) {
      totW += m.weight;
      if (m.side === 1) prefW += m.weight;
    }
    const fracP = totW > 0 ? prefW / totW : 0.5;
    const res: WorkloadAddProbs = { hits, missP: rem * fracP, missS: rem * (1.0 - fracP) };
    this.dcache.set(key, res);
    return res;
  }

  addDist(
    rar: number,
    hm: number,
    np: number,
    ns: number,
    hc: number,
    hd: number,
    hf: number,
    ha: number,
    hits: readonly WorkloadHitProb[],
    mp: number,
    ms: number,
    nextRar?: number,
    setDes = false,
    clrMark = false,
  ): WorkloadDistPair[] {
    const r2 = nextRar === undefined ? rar : nextRar;
    const d2 = setDes ? 1 : hd;
    const a2 = clrMark ? 0 : ha;
    const dist: WorkloadDistPair[] = [];
    for (const h of hits) {
      const isP = this.tSides[h.idx] === 1 ? 1 : 0;
      dist.push({
        stateKey: packMdpState(r2, hm | (1 << h.idx), np + isP, ns + (1 - isP), hc, d2, hf, a2),
        prob: h.prob,
      });
    }
    if (mp > 0.0)
      dist.push({ stateKey: packMdpState(r2, hm, np + 1, ns, hc, d2, hf, a2), prob: mp });
    if (ms > 0.0)
      dist.push({ stateKey: packMdpState(r2, hm, np, ns + 1, hc, d2, hf, a2), prob: ms });
    return mergeDistCanonical(dist);
  }
}
