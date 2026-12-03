// SPDX-License-Identifier: GPL-3.0-only
import { MAX_REGEX_CHARS } from "./types.js";

const LITERAL_SEG_RE = /[a-z\u4e00-\u9fff ]+/g;

export function runeCount(text: string): number {
  return [...text].length;
}

function digitRange(lo: number, hi: number): string {
  if (lo === hi) {
    return String(lo);
  }
  if (lo === 0 && hi === 9) {
    return "\\d";
  }
  if (hi - lo === 1) {
    return `[${lo}${hi}]`;
  }
  return `[${lo}-${hi}]`;
}

function repeatDigits(count: number): string {
  if (count <= 0) {
    return "";
  }
  if (count === 1) {
    return "\\d";
  }
  if (count === 2) {
    return "\\d\\d";
  }
  return `\\d{${count}}`;
}

export function gteIntRegex(n: number): string {
  if (n <= 0) {
    return "\\d+";
  }
  const s = String(Math.floor(n));
  const digits = s.length;
  if (
    s[0] === "1" &&
    s
      .slice(1)
      .split("")
      .every((ch) => ch === "0")
  ) {
    if (digits === 1) {
      return "[1-9]\\d*";
    }
    return `[1-9]\\d{${digits - 1},}`;
  }

  let lastNonzero = digits - 1;
  while (lastNonzero > 0 && s[lastNonzero] === "0") {
    lastNonzero -= 1;
  }

  const branches: string[] = [];
  for (let pos = lastNonzero; pos >= 0; pos -= 1) {
    const ch = s[pos];
    if (ch === undefined) {
      continue;
    }
    const d = Number.parseInt(ch, 10);
    const rem = digits - 1 - pos;
    const prefix = s.slice(0, pos);
    if (pos === lastNonzero) {
      branches.push(`${prefix}${digitRange(d, 9)}${repeatDigits(rem)}`);
    } else if (d < 9) {
      branches.push(`${prefix}${digitRange(d + 1, 9)}${repeatDigits(rem)}`);
    }
  }
  branches.push(`\\d{${digits + 1},}`);
  return branches.join("|");
}

export function lteIntRegex(n: number): string {
  const capped = Math.floor(n);
  if (capped <= 0) {
    return "0";
  }
  if (capped < 10) {
    return digitRange(1, capped);
  }
  const s = String(capped);
  const digits = s.length;
  const branches: string[] = [];

  if (digits === 2) {
    branches.push("[1-9]");
  } else if (digits === 3) {
    branches.push("[1-9]\\d?");
  } else {
    branches.push(`[1-9]\\d{0,${digits - 2}}`);
  }

  for (let pos = 0; pos < digits; pos += 1) {
    const ch = s[pos];
    if (ch === undefined) {
      continue;
    }
    const d = Number.parseInt(ch, 10);
    const rem = digits - 1 - pos;
    const prefix = s.slice(0, pos);
    if (pos === digits - 1) {
      branches.push(`${prefix}${digitRange(0, d)}`);
    } else if (pos === 0) {
      if (d > 1) {
        branches.push(`${digitRange(1, d - 1)}${repeatDigits(rem)}`);
      }
    } else if (d > 0) {
      branches.push(`${prefix}${digitRange(0, d - 1)}${repeatDigits(rem)}`);
    }
  }

  return branches.join("|");
}

function extractSegments(text: string): readonly string[] {
  const low = text.toLowerCase();
  const matches = low.match(LITERAL_SEG_RE);
  if (matches === null) {
    return [];
  }
  const out: string[] = [];
  for (const m of matches) {
    const trimmed = m.trim();
    if (runeCount(trimmed) >= 2) {
      out.push(trimmed);
    }
  }
  return out;
}

function popcount32(x: number): number {
  let v = (x >>> 0) - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function popcountBigInt(x: bigint): number {
  let count = 0;
  let v = x;
  while (v !== 0n) {
    const chunk = Number(v & 0xffffffffn);
    if (chunk !== 0) {
      count += popcount32(chunk);
    }
    v >>= 32n;
  }
  return count;
}

function ctzBigInt(x: bigint): number {
  let shift = 0;
  let v = x;
  while (v !== 0n) {
    const low = Number(v & 0xffffffffn);
    if (low !== 0) {
      return shift + (31 - Math.clz32(low & -low));
    }
    v >>= 32n;
    shift += 32;
  }
  return 0;
}

export interface SetCoverResult {
  readonly selected: ReadonlyArray<readonly [string, readonly string[]]>;
  readonly omitted: readonly string[];
}

export function greedySetCover(
  targets: ReadonlyArray<readonly [string, string]>,
  decoys: readonly string[],
): SetCoverResult {
  const normDecoys = decoys.map((d) => d.toLowerCase());
  const normTargets = targets.map(([k, t]): readonly [string, string] => [k, t.toLowerCase()]);
  const nTargets = normTargets.length;
  const bitOf: bigint[] = [];
  for (let i = 0; i < nTargets; i += 1) {
    bitOf.push(1n << BigInt(i));
  }

  const candMasks = new Map<string, bigint>();
  for (let idx = 0; idx < nTargets; idx += 1) {
    const entry = normTargets[idx];
    if (entry === undefined) {
      continue;
    }
    const segs = extractSegments(entry[1]);
    let foundMinLen: number | null = null;
    for (let length = 2; length <= 12; length += 1) {
      if (foundMinLen !== null && length > foundMinLen + 2) {
        break;
      }
      let lengthHits = 0;
      const seenThisTarget = new Set<string>();
      for (const seg of segs) {
        const segRunes = [...seg];
        const segLen = segRunes.length;
        if (segLen < length) {
          continue;
        }
        for (let start = 0; start <= segLen - length; start += 1) {
          if (segRunes[start] === " " || segRunes[start + length - 1] === " ") {
            continue;
          }
          const sub = segRunes.slice(start, start + length).join("");
          if (seenThisTarget.has(sub)) {
            continue;
          }
          seenThisTarget.add(sub);
          if (candMasks.has(sub)) {
            lengthHits += 1;
            continue;
          }
          let inDecoy = false;
          for (let d = 0; d < normDecoys.length; d += 1) {
            const dec = normDecoys[d];
            if (dec?.includes(sub)) {
              inDecoy = true;
              break;
            }
          }
          if (inDecoy) {
            continue;
          }
          let mask = 0n;
          for (let t = 0; t < nTargets; t += 1) {
            const tEntry = normTargets[t];
            const bit = bitOf[t];
            if (tEntry !== undefined && bit !== undefined && tEntry[1].includes(sub)) {
              mask |= bit;
            }
          }
          if (mask !== 0n) {
            candMasks.set(sub, mask);
            lengthHits += 1;
          }
        }
      }
      if (lengthHits > 0 && foundMinLen === null) {
        foundMinLen = length;
      }
    }
  }

  let uncovered = nTargets > 0 ? (1n << BigInt(nTargets)) - 1n : 0n;
  const selected: Array<readonly [string, string[]]> = [];

  while (uncovered !== 0n) {
    let bestSub: string | null = null;
    let bestScore = -1.0;
    let bestLen = 999;
    let bestEarliest = 999;

    for (const [sub, mask] of candMasks) {
      const gainMask = mask & uncovered;
      if (gainMask === 0n) {
        continue;
      }
      const gainCount = popcountBigInt(gainMask);
      const subLen = runeCount(sub);
      const score = gainCount / (subLen + 1);
      const earliest = ctzBigInt(gainMask);

      const strictlyBetter = score > bestScore + 1e-12;
      const tied = Math.abs(score - bestScore) <= 1e-12;
      const betterTie =
        subLen < bestLen ||
        (subLen === bestLen &&
          (earliest < bestEarliest ||
            (earliest === bestEarliest && (bestSub === null || sub < bestSub))));

      if (strictlyBetter || (tied && betterTie)) {
        bestScore = score;
        bestLen = subLen;
        bestEarliest = earliest;
        bestSub = sub;
      }
    }

    if (bestSub === null) {
      break;
    }
    const bestMask = candMasks.get(bestSub) ?? 0n;
    const gainMask = bestMask & uncovered;
    const coveredKeys: string[] = [];
    for (let i = 0; i < nTargets; i += 1) {
      const bit = bitOf[i];
      if (bit !== undefined && (gainMask & bit) !== 0n) {
        const tEntry = normTargets[i];
        if (tEntry !== undefined) {
          coveredKeys.push(tEntry[0]);
        }
      }
    }
    selected.push([bestSub, coveredKeys]);
    uncovered &= ~gainMask;
  }

  const omitted: string[] = [];
  for (let i = 0; i < nTargets; i += 1) {
    const bit = bitOf[i];
    if (bit !== undefined && (uncovered & bit) !== 0n) {
      const tEntry = normTargets[i];
      if (tEntry !== undefined) {
        omitted.push(tEntry[0]);
      }
    }
  }
  return { selected, omitted };
}

function renderBounded(
  terms: ReadonlyArray<readonly [string, readonly string[]]>,
  extras: ReadonlyArray<readonly [string, string]>,
  negated: boolean,
): string {
  const parts: string[] = [];
  if (terms.length > 0) {
    const joined = terms.map(([t]) => t).join("|");
    const prefix = negated ? "!" : "";
    parts.push(`"${prefix}${joined}"`);
  }
  for (const [, blk] of extras) {
    parts.push(blk);
  }
  return parts.join(" ");
}

export interface AssembledRegex {
  readonly regex: string;
  readonly terms: readonly string[];
  readonly covered: readonly string[];
  readonly omitted: readonly string[];
  readonly truncated: boolean;
}

export function assembleBoundedRegex(
  selected: ReadonlyArray<readonly [string, readonly string[]]>,
  initialOmitted: readonly string[],
  negated: boolean,
  extraBlocks: ReadonlyArray<readonly [string, string]>,
  maxChars = MAX_REGEX_CHARS,
): AssembledRegex {
  const omitted = [...initialOmitted];
  const activeTerms = [...selected];
  const activeExtras = [...extraBlocks];

  let out = renderBounded(activeTerms, activeExtras, negated);
  while (runeCount(out) > maxChars) {
    if (activeTerms.length > 1 || (activeTerms.length > 0 && activeExtras.length > 0)) {
      const popped = activeTerms.pop();
      if (popped !== undefined) {
        omitted.push(...popped[1]);
      }
    } else if (activeExtras.length > 0) {
      const popped = activeExtras.pop();
      if (popped !== undefined) {
        omitted.push(popped[0]);
      }
    } else {
      out = [...out].slice(0, maxChars).join("");
      break;
    }
    out = renderBounded(activeTerms, activeExtras, negated);
  }

  const covered: string[] = [];
  for (const [, keys] of activeTerms) {
    for (const k of keys) {
      if (!covered.includes(k)) {
        covered.push(k);
      }
    }
  }
  const termsOut = activeTerms.map(([t]) => t);
  const truncated = omitted.length > 0;
  return { regex: out, terms: termsOut, covered, omitted, truncated };
}
