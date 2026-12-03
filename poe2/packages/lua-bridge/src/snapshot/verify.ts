// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readOptionalString } from "@pob4agents/core";

import { extractPointsUsed, parseNumericOrNull } from "./helpers.js";
import type { BuildDigest, SnapshotWorker, VerifyBuildResult } from "./types.js";

function statNumber(val: unknown): number | null {
  if (val === null || val === undefined || typeof val === "boolean") {
    return null;
  }
  if (typeof val === "string" && val.trim().length === 0) {
    return null;
  }
  return parseNumericOrNull(val);
}

/**
 * Return sorted stat keys whose values differ beyond 1e-6 relative tolerance
 * (NaN and ±Infinity compared by kind).
 */
export function statDrift(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  keys?: Iterable<string> | undefined,
): string[] {
  const keySet =
    keys !== undefined ? new Set(keys) : new Set([...Object.keys(before), ...Object.keys(after)]);
  const differing: string[] = [];

  for (const key of keySet) {
    const b = statNumber(before[key]);
    const a = statNumber(after[key]);
    if (b === null && a === null) {
      continue;
    }
    if (b === null || a === null) {
      differing.push(key);
      continue;
    }
    if (Number.isNaN(b) || Number.isNaN(a)) {
      if (!(Number.isNaN(b) && Number.isNaN(a))) {
        differing.push(key);
      }
      continue;
    }
    if (!Number.isFinite(b) || !Number.isFinite(a)) {
      if (a !== b) {
        differing.push(key);
      }
      continue;
    }
    if (Math.abs(a - b) > 1e-6 * Math.max(1.0, Math.abs(b))) {
      differing.push(key);
    }
  }

  return differing.sort();
}

function pointsBefore(beforeDigest: BuildDigest): number | null {
  if (beforeDigest.pointsUsed !== undefined && Number.isFinite(beforeDigest.pointsUsed)) {
    return Math.trunc(beforeDigest.pointsUsed);
  }
  return extractPointsUsed(beforeDigest.buildInfo, beforeDigest.stats);
}

async function pointsAfter(
  worker: SnapshotWorker,
  res: Readonly<Record<string, unknown>>,
): Promise<number | null> {
  const direct = extractPointsUsed(undefined, res.stats, res.points);
  if (direct !== null) {
    return direct;
  }
  for (const rpcName of ["get_build_info", "get_tree_state"] as const) {
    try {
      const aux = await worker.call(rpcName, {});
      const pts = extractPointsUsed(aux, undefined, aux.points);
      if (pts !== null) {
        return pts;
      }
    } catch {
      // Optional auxiliary query failed; try next source.
    }
  }
  return null;
}

export async function verifyBuildRestored(
  worker: SnapshotWorker,
  beforeDigest: BuildDigest,
  options: { readonly code?: string | undefined } = {},
): Promise<VerifyBuildResult> {
  if (options.code) {
    const exp = await worker.call("export_code", {});
    if (readOptionalString(exp, "code") === options.code) {
      return { verified: true, detail: "restored build exports identical code" };
    }
  }

  const useDirect = beforeDigest.skillFlags !== undefined && worker.getCaps().directCalc === true;
  const res = await worker.call(useDirect ? "direct_calc" : "get_stats", {});
  const afterStats = isRecord(res.stats) ? res.stats : {};
  const differing = statDrift(beforeDigest.stats, afterStats);

  const beforePts = pointsBefore(beforeDigest);
  if (beforePts !== null) {
    const afterPts = await pointsAfter(worker, res);
    if (afterPts !== beforePts) {
      differing.push("pointsUsed");
      differing.sort();
    }
  }

  if (differing.length > 0) {
    const what = options.code !== undefined ? "from before the run" : "after CoW restore";
    const sample = differing.slice(0, 5).join(", ");
    return {
      verified: false,
      detail: `${differing.length} stat(s) differ ${what} (e.g. ${sample})`,
      differing,
    };
  }

  if (options.code !== undefined) {
    return {
      verified: true,
      detail: "export code differs, but every stat recalculates identical",
    };
  }
  return { verified: true, detail: "CoW snapshot restored with identical stats" };
}
