// SPDX-License-Identifier: GPL-3.0-only
/**
 * Workload S1 (`WORKLOAD_SPEC.md#s1-craft-mdp`) Bellman Policy Iteration + xorshift64* Replay.
 * Matches verified golden reference values (`wand_3t`, `wand_4t`, `ring_5t`) bit-for-bit.
 * Pure isomorphic module (0 node:* imports).
 */

import type {
  RawModsViewData,
  WorkloadCraftCase,
  WorkloadSolveResult,
} from "../catalog/schemas.js";
import {
  percentileSorted,
  roundDecimals,
  XORSHIFT64STAR_SEED_HI,
  XORSHIFT64STAR_SEED_LO,
} from "../prng.js";
import { generateWorkloadActions } from "./workload_actions.js";
import { CompiledWorkloadContext, type WorkloadRawAction } from "./workload_pool.js";

const INV_2_53 = 1.0 / 9007199254740992.0;
const INF_COST = 1e12;
const BFS_STATE_CAP = 4000;
const MAX_POLICY_ITERS = 44;
const MAX_GS_SWEEPS = 30;
const GS_TOL_A = 1e-2;
const GS_TOL_B = 1e-6;
const N_SIMS = 5000;
const MAX_STEPS = 800;

interface CompiledGraph {
  readonly nStates: number;
  readonly actStart: Int32Array;
  readonly actEnd: Int32Array;
  readonly actIsRestart: Uint8Array;
  readonly actEffCost: Float64Array;
  readonly actNumOmens: Int32Array;
  readonly actRawCost: Float64Array;
  readonly trStart: Int32Array;
  readonly trEnd: Int32Array;
  readonly trNext: Int32Array;
  readonly trProb: Float64Array;
  readonly activeIds: Int32Array;
  readonly policyIdx: Int32Array;
  readonly values: Float64Array;
}

function discoverStates(ctx: CompiledWorkloadContext): {
  readonly states: Int32Array;
  readonly stateIdx: Map<number, number>;
  readonly rawActs: Array<WorkloadRawAction[] | undefined>;
} {
  const statesArr: number[] = [ctx.startKey];
  const stateIdx = new Map<number, number>([[ctx.startKey, 0]]);
  const queue = new Int32Array(BFS_STATE_CAP);
  let qHead = 0;
  let qTail = 1;
  queue[0] = 0;
  const rawActs: Array<WorkloadRawAction[] | undefined> = [];

  while (qHead < qTail && statesArr.length < BFS_STATE_CAP) {
    const sid = queue[qHead] ?? 0;
    qHead += 1;
    const sk = statesArr[sid] ?? 0;
    if (((sk >>> 10) & 63) === ctx.fullMask) continue;
    const acts = generateWorkloadActions(ctx, sk);
    rawActs[sid] = acts;
    for (const act of acts) {
      for (const pair of act.trans) {
        if (!stateIdx.has(pair.stateKey) && statesArr.length < BFS_STATE_CAP) {
          const nid = statesArr.length;
          stateIdx.set(pair.stateKey, nid);
          statesArr.push(pair.stateKey);
          queue[qTail] = nid;
          qTail += 1;
        }
      }
    }
  }
  return { states: Int32Array.from(statesArr), stateIdx, rawActs };
}

function compileGraph(
  states: Int32Array,
  stateIdx: ReadonlyMap<number, number>,
  rawActs: ReadonlyArray<WorkloadRawAction[] | undefined>,
  fullMask: number,
): CompiledGraph {
  const nStates = states.length;
  const values = new Float64Array(nStates);
  for (let i = 0; i < nStates; i += 1) {
    values[i] = (((states[i] ?? 0) >>> 10) & 63) === fullMask ? 0.0 : 1e6;
  }

  let totalActs = 0;
  let totalTrans = 0;
  let activeCount = 0;
  for (let sid = 0; sid < nStates; sid += 1) {
    const acts = rawActs[sid];
    if (acts === undefined || acts.length === 0) continue;
    activeCount += 1;
    totalActs += acts.length;
    for (const act of acts) totalTrans += act.trans.length;
  }

  const actStart = new Int32Array(nStates);
  const actEnd = new Int32Array(nStates);
  const actIsRestart = new Uint8Array(totalActs);
  const actEffCost = new Float64Array(totalActs);
  const actNumOmens = new Int32Array(totalActs);
  const actRawCost = new Float64Array(totalActs);
  const trStart = new Int32Array(totalActs);
  const trEnd = new Int32Array(totalActs);
  const trNext = new Int32Array(totalTrans);
  const trProb = new Float64Array(totalTrans);
  const activeIds = new Int32Array(activeCount);
  const policyIdx = new Int32Array(nStates);
  policyIdx.fill(-1);

  let aCursor = 0;
  let tCursor = 0;
  let actIdPos = 0;

  for (let sid = 0; sid < nStates; sid += 1) {
    const acts = rawActs[sid];
    if (acts === undefined || acts.length === 0) continue;
    activeIds[actIdPos] = sid;
    actIdPos += 1;
    actStart[sid] = aCursor;
    let initAi = 0;
    let foundFinite = false;

    for (let ai = 0; ai < acts.length; ai += 1) {
      const act = acts[ai];
      if (act === undefined) continue;
      const gid = aCursor;
      aCursor += 1;
      trStart[gid] = tCursor;
      let missing = 0.0;
      for (const pair of act.trans) {
        const ni = stateIdx.get(pair.stateKey);
        if (ni === undefined) {
          missing += pair.prob * INF_COST;
        } else {
          trNext[tCursor] = ni;
          trProb[tCursor] = pair.prob;
          tCursor += 1;
        }
      }
      trEnd[gid] = tCursor;
      actIsRestart[gid] = act.kind === "restart" ? 1 : 0;
      actEffCost[gid] = act.rawCost + missing;
      actNumOmens[gid] = act.numOmens;
      actRawCost[gid] = act.rawCost;
      if (!foundFinite && act.kind !== "restart" && missing === 0.0) {
        initAi = ai;
        foundFinite = true;
      }
    }
    actEnd[sid] = aCursor;
    policyIdx[sid] = initAi;
  }

  return {
    nStates,
    actStart,
    actEnd,
    actIsRestart,
    actEffCost,
    actNumOmens,
    actRawCost,
    trStart,
    trEnd,
    trNext,
    trProb,
    activeIds,
    policyIdx,
    values,
  };
}

function runPolicyIteration(g: CompiledGraph): number {
  const startId = 0;
  const activeCount = g.activeIds.length;
  const nonStartRevList: number[] = [];
  for (let i = activeCount - 1; i >= 0; i -= 1) {
    const sid = g.activeIds[i] ?? 0;
    if (sid !== startId) nonStartRevList.push(sid);
  }
  const nonStartRev = Int32Array.from(nonStartRevList);
  const nonStartLen = nonStartRev.length;
  const nonStartPolSid = new Int32Array(nonStartLen);
  const nonStartPolGid = new Int32Array(nonStartLen);

  const aArr = new Float64Array(g.values);
  const bArr = new Float64Array(g.nStates);
  const {
    actStart,
    actEnd,
    actEffCost,
    actNumOmens,
    actRawCost,
    trStart,
    trEnd,
    trNext,
    trProb,
    policyIdx,
    values,
  } = g;

  let iters = 0;
  for (let iter = 0; iter < MAX_POLICY_ITERS; iter += 1) {
    iters += 1;
    let polCount = 0;
    for (let i = 0; i < nonStartLen; i += 1) {
      const sid = nonStartRev[i] ?? 0;
      const gid = (actStart[sid] ?? 0) + (policyIdx[sid] ?? 0);
      const ts = trStart[gid] ?? 0;
      const te = trEnd[gid] ?? 0;
      if (te - ts === 1 && (trNext[ts] ?? -1) === startId) {
        aArr[sid] = actEffCost[gid] ?? 0.0;
        bArr[sid] = trProb[ts] ?? 0.0;
      } else {
        nonStartPolSid[polCount] = sid;
        nonStartPolGid[polCount] = gid;
        polCount += 1;
      }
    }

    for (let sw = 0; sw < MAX_GS_SWEEPS; sw += 1) {
      let maxDa = 0.0;
      let maxDb = 0.0;
      for (let i = 0; i < polCount; i += 1) {
        const sid = nonStartPolSid[i] ?? 0;
        const gid = nonStartPolGid[i] ?? 0;
        let na = actEffCost[gid] ?? 0.0;
        let nb = 0.0;
        let pSelf = 0.0;
        const ts = trStart[gid] ?? 0;
        const te = trEnd[gid] ?? 0;
        for (let t = ts; t < te; t += 1) {
          const ni = trNext[t] ?? 0;
          const p = trProb[t] ?? 0.0;
          if (ni === sid) pSelf += p;
          else if (ni === startId) nb += p;
          else {
            na += p * (aArr[ni] ?? 0.0);
            nb += p * (bArr[ni] ?? 0.0);
          }
        }
        if (pSelf > 0.0) {
          if (pSelf < 1.0 - 1e-12) {
            const inv = 1.0 / (1.0 - pSelf);
            na *= inv;
            nb *= inv;
          } else {
            na = INF_COST;
          }
        }
        if (na > INF_COST) na = INF_COST;
        const da = Math.abs(na - (aArr[sid] ?? 0.0));
        const db = Math.abs(nb - (bArr[sid] ?? 0.0));
        if (da > maxDa) maxDa = da;
        if (db > maxDb) maxDb = db;
        aArr[sid] = na;
        bArr[sid] = nb;
      }
      if (maxDa < GS_TOL_A && maxDb < GS_TOL_B) break;
    }

    const sGid = (actStart[startId] ?? 0) + (policyIdx[startId] ?? 0);
    let aS = actEffCost[sGid] ?? 0.0;
    let bS = 0.0;
    for (let t = trStart[sGid] ?? 0; t < (trEnd[sGid] ?? 0); t += 1) {
      const ni = trNext[t] ?? 0;
      const p = trProb[t] ?? 0.0;
      if (ni === startId) bS += p;
      else {
        aS += p * (aArr[ni] ?? 0.0);
        bS += p * (bArr[ni] ?? 0.0);
      }
    }
    const vStart = bS < 1.0 - 1e-12 ? Math.min(INF_COST, aS / (1.0 - bS)) : INF_COST;
    values[startId] = vStart;
    for (let i = 0; i < nonStartLen; i += 1) {
      const sid = nonStartRev[i] ?? 0;
      const v = (aArr[sid] ?? 0.0) + (bArr[sid] ?? 0.0) * vStart;
      values[sid] = Math.min(v, INF_COST);
    }

    let changed = false;
    for (let i = 0; i < activeCount; i += 1) {
      const sid = g.activeIds[i] ?? 0;
      const curAi = policyIdx[sid] ?? 0;
      let curQ = INF_COST * 10.0;
      let bestQ = INF_COST * 10.0;
      let bestAi = -1;
      let bestNo = 0;
      let bestRc = 0.0;
      const a0 = actStart[sid] ?? 0;
      const a1 = actEnd[sid] ?? 0;
      for (let gid = a0; gid < a1; gid += 1) {
        const ai = gid - a0;
        let q = actEffCost[gid] ?? 0.0;
        for (let t = trStart[gid] ?? 0; t < (trEnd[gid] ?? 0); t += 1) {
          q += (trProb[t] ?? 0.0) * (values[trNext[t] ?? 0] ?? 0.0);
        }
        if (ai === curAi) curQ = q;
        const nOm = actNumOmens[gid] ?? 0;
        const rawC = actRawCost[gid] ?? 0.0;
        if (
          bestAi < 0 ||
          q < bestQ ||
          (q === bestQ && (nOm < bestNo || (nOm === bestNo && rawC < bestRc)))
        ) {
          bestAi = ai;
          bestQ = q;
          bestNo = nOm;
          bestRc = rawC;
        }
      }
      const tol = 1e-4 * Math.max(1.0, Math.min(curQ, 1e6));
      if (bestAi !== curAi && curQ - bestQ > tol) {
        policyIdx[sid] = bestAi;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return iters;
}

function runMonteCarloReplay(
  states: Int32Array,
  g: CompiledGraph,
  fullMask: number,
  baseCostEx: number,
): {
  readonly p50: number;
  readonly p80: number;
  readonly p95: number;
  readonly restartRate: number;
} {
  const nStates = states.length;
  const isGoal = new Uint8Array(nStates);
  for (let i = 0; i < nStates; i += 1) {
    isGoal[i] = (((states[i] ?? 0) >>> 10) & 63) === fullMask ? 1 : 0;
  }

  const stepKind = new Uint8Array(nStates);
  const stepCost = new Float64Array(nStates);
  const stepCp0 = new Float64Array(nStates);
  const stepNi0 = new Int32Array(nStates);
  const stepRestStart = new Int32Array(nStates);
  const stepRestEnd = new Int32Array(nStates);
  const mcCumProbList: number[] = [];
  const mcNextList: number[] = [];

  for (let i = 0; i < g.activeIds.length; i += 1) {
    const sid = g.activeIds[i] ?? 0;
    const gid = (g.actStart[sid] ?? 0) + (g.policyIdx[sid] ?? 0);
    if ((g.actIsRestart[gid] ?? 0) === 1) continue;
    const ts = g.trStart[gid] ?? 0;
    const te = g.trEnd[gid] ?? 0;
    if (te <= ts) continue;
    const ordered: Array<readonly [number, number]> = [];
    for (let t = ts; t < te; t += 1) {
      const p = g.trProb[t] ?? 0.0;
      if (p > 0.0) ordered.push([p, g.trNext[t] ?? 0]);
    }
    if (ordered.length === 0) continue;
    ordered.sort((a, b) => (a[0] !== b[0] ? b[0] - a[0] : a[1] - b[1]));
    stepCost[sid] = g.actRawCost[gid] ?? 0.0;
    const first = ordered[0];
    if (first === undefined) continue;
    if (ordered.length === 1) {
      stepKind[sid] = 1;
      stepCp0[sid] = 1.0;
      stepNi0[sid] = first[1];
      continue;
    }
    stepKind[sid] = 2;
    let acc = first[0];
    stepCp0[sid] = acc;
    stepNi0[sid] = first[1];
    const rStart = mcCumProbList.length;
    const lastI = ordered.length - 1;
    for (let k = 1; k <= lastI; k += 1) {
      const pair = ordered[k];
      if (pair === undefined) continue;
      acc += pair[0];
      mcCumProbList.push(k === lastI ? 1.0 : acc);
      mcNextList.push(pair[1]);
    }
    stepRestStart[sid] = rStart;
    stepRestEnd[sid] = mcCumProbList.length;
  }

  const mcCumProb = Float64Array.from(mcCumProbList);
  const mcNext = Int32Array.from(mcNextList);
  const restartCost = Math.max(0.1, baseCostEx);
  const costs = new Float64Array(N_SIMS);
  let restarts = 0;

  let hi = XORSHIFT64STAR_SEED_HI >>> 0;
  let lo = XORSHIFT64STAR_SEED_LO >>> 0;

  for (let sim = 0; sim < N_SIMS; sim += 1) {
    let cur = 0;
    let totalC = baseCostEx;
    let didRestart = false;
    for (let step = 0; step < MAX_STEPS; step += 1) {
      if ((isGoal[cur] ?? 0) === 1) break;
      const kind = stepKind[cur] ?? 0;
      if (kind === 0) {
        cur = 0;
        totalC += restartCost;
        didRestart = true;
        continue;
      }
      totalC += stepCost[cur] ?? 0.0;
      if (kind === 1) {
        cur = stepNi0[cur] ?? 0;
        continue;
      }
      lo = (lo ^ ((lo >>> 12) | (hi << 20))) >>> 0;
      hi = (hi ^ (hi >>> 12)) >>> 0;
      hi = (hi ^ ((hi << 25) | (lo >>> 7))) >>> 0;
      lo = (lo ^ (lo << 25)) >>> 0;
      lo = (lo ^ ((lo >>> 27) | (hi << 5))) >>> 0;
      hi = (hi ^ (hi >>> 27)) >>> 0;
      const a0 = lo & 0xffff;
      const a1 = lo >>> 16;
      const p00 = a0 * 0xdd1d;
      const p01 = a0 * 0x4f6c;
      const p10 = a1 * 0xdd1d;
      const p11 = a1 * 0x4f6c;
      const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
      const outLo = ((p00 & 0xffff) | ((mid & 0xffff) << 16)) >>> 0;
      const carry = (mid >>> 16) + (p01 >>> 16) + (p10 >>> 16) + p11;
      const outHi = (carry + Math.imul(lo, 0x2545f491) + Math.imul(hi, 0x4f6cdd1d)) >>> 0;
      const r = (outHi * 2097152 + (outLo >>> 11)) * INV_2_53;

      if (r <= (stepCp0[cur] ?? 0.0)) {
        cur = stepNi0[cur] ?? 0;
      } else {
        const rs = stepRestStart[cur] ?? 0;
        const re = stepRestEnd[cur] ?? 0;
        for (let k = rs; k < re; k += 1) {
          if (r <= (mcCumProb[k] ?? 1.0)) {
            cur = mcNext[k] ?? 0;
            break;
          }
        }
      }
    }
    costs[sim] = totalC;
    if (didRestart) restarts += 1;
  }

  costs.sort();
  return {
    p50: percentileSorted(costs, 0.5),
    p80: percentileSorted(costs, 0.8),
    p95: percentileSorted(costs, 0.95),
    restartRate: restarts / N_SIMS,
  };
}

export function solveCraftWorkloadCase(
  weightsData: RawModsViewData,
  craftCase: WorkloadCraftCase,
  prices: Readonly<Record<string, number>>,
  fallbacks: Readonly<Record<string, number>>,
): WorkloadSolveResult {
  const ctx = new CompiledWorkloadContext(weightsData, craftCase, prices, fallbacks);
  const { states, stateIdx, rawActs } = discoverStates(ctx);
  const graph = compileGraph(states, stateIdx, rawActs, ctx.fullMask);
  const iters = runPolicyIteration(graph);
  const mc = runMonteCarloReplay(states, graph, ctx.fullMask, ctx.baseCostEx);
  const expectedEx = (graph.values[0] ?? 0.0) + ctx.baseCostEx;

  return {
    caseId: craftCase.caseId,
    slug: ctx.slug,
    ilvl: ctx.ilvl,
    targetsCount: ctx.nTargets,
    stateCount: states.length,
    policyIters: iters,
    expectedEx: roundDecimals(expectedEx, 4),
    p50Ex: roundDecimals(mc.p50, 4),
    p80Ex: roundDecimals(mc.p80, 4),
    p95Ex: roundDecimals(mc.p95, 4),
    restartRate: roundDecimals(mc.restartRate, 6),
  };
}
