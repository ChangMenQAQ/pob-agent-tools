// SPDX-License-Identifier: GPL-3.0-only
export { roundDecimals } from "@pob4agents/core";
/**
 * Deterministic xorshift64* PRNG matching WORKLOAD_SPEC.md#S1.7 normative vectors bit-for-bit.
 * Pure isomorphic module (0 node:* imports, pure 32-bit unsigned arithmetic for V8 speed).
 */

export const XORSHIFT64STAR_SEED_HI = 0x9e3779b9;
export const XORSHIFT64STAR_SEED_LO = 0x7f4a7c15;
const INV_2_53 = 1.0 / 9007199254740992.0;

export interface Xorshift64Step {
  readonly stateHex: string;
  readonly outputHex: string;
  readonly u: number;
}

function formatHex64(hi: number, lo: number): string {
  const h = (hi >>> 0).toString(16).toUpperCase().padStart(8, "0");
  const l = (lo >>> 0).toString(16).toUpperCase().padStart(8, "0");
  return `0x${h}${l}`;
}

export class Xorshift64Star {
  hi: number;
  lo: number;

  constructor(hi = XORSHIFT64STAR_SEED_HI, lo = XORSHIFT64STAR_SEED_LO) {
    const h = hi >>> 0;
    const l = lo >>> 0;
    // xorshift64* requires a non-zero 64-bit state.
    if (h === 0 && l === 0) {
      this.hi = XORSHIFT64STAR_SEED_HI;
      this.lo = XORSHIFT64STAR_SEED_LO;
    } else {
      this.hi = h;
      this.lo = l;
    }
  }

  static fromSeed(seed: number): Xorshift64Star {
    const s = Math.trunc(seed) >>> 0;
    return new Xorshift64Star(
      (XORSHIFT64STAR_SEED_HI ^ Math.imul(s, 0x85ebca6b)) >>> 0,
      (XORSHIFT64STAR_SEED_LO ^ Math.imul(s + 1, 0xc2b2ae35)) >>> 0,
    );
  }

  nextStep(): Xorshift64Step {
    let hi = this.hi;
    let lo = this.lo;
    lo = (lo ^ ((lo >>> 12) | (hi << 20))) >>> 0;
    hi = (hi ^ (hi >>> 12)) >>> 0;
    hi = (hi ^ ((hi << 25) | (lo >>> 7))) >>> 0;
    lo = (lo ^ (lo << 25)) >>> 0;
    lo = (lo ^ ((lo >>> 27) | (hi << 5))) >>> 0;
    hi = (hi ^ (hi >>> 27)) >>> 0;
    this.hi = hi;
    this.lo = lo;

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
    const u = (outHi * 2097152 + (outLo >>> 11)) * INV_2_53;

    return {
      stateHex: formatHex64(hi, lo),
      outputHex: formatHex64(outHi, outLo),
      u,
    };
  }

  nextFloat(): number {
    return this.nextStep().u;
  }

  nextInt(bound: number): number {
    if (bound <= 1) {
      return 0;
    }
    return Math.min(bound - 1, Math.floor(this.nextFloat() * bound));
  }
}

export function percentileSorted(sortedVals: ArrayLike<number>, q: number): number {
  const n = sortedVals.length;
  if (n === 0) {
    return 0.0;
  }
  if (n === 1) {
    return sortedVals[0] ?? 0.0;
  }
  const pos = q * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const loVal = sortedVals[lo] ?? 0.0;
  if (lo === hi) {
    return loVal;
  }
  const hiVal = sortedVals[hi] ?? loVal;
  const frac = pos - lo;
  return loVal * (1.0 - frac) + hiVal * frac;
}
