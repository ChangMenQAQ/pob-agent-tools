// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  err,
  ok,
  type Result,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import { isRecord, type Realm } from "../shared/guards.js";
import type { TabletStrategy } from "../tablet/types.js";

export const MAX_REGEX_CHARS = 50;

export type StarterCurrency = "exalted" | "chaos" | "divine";
export type RegexMode = "waystone" | "tablet" | "vendor";
export type TabletRegexPreset = "strategy" | "full_charge" | "safe_exclude";

export interface WaystoneBrickEntry {
  readonly key: string;
  readonly statId?: string | undefined;
  readonly intl: string;
  readonly tw: string;
  readonly cn: string;
}

export interface WaystoneDecoyEntry {
  readonly intl: string;
  readonly tw: string;
  readonly cn: string;
}

export interface WaystoneBricksDoc {
  readonly version?: string | undefined;
  readonly bricks: readonly WaystoneBrickEntry[];
  readonly decoys: readonly WaystoneDecoyEntry[];
}

export interface WaystoneBuildProfile {
  readonly overcapPct?: number | undefined;
  readonly chaosInoculation?: boolean | undefined;
  readonly bloodMagic?: boolean | undefined;
  readonly chaosResist?: number | undefined;
  readonly reliesOnRegen?: boolean | undefined;
  readonly reliesOnArmour?: boolean | undefined;
  readonly reliesOnEvasion?: boolean | undefined;
  readonly maxLevel?: number | undefined;
  readonly currency?: StarterCurrency | undefined;
}

export interface RegexNumericFilters {
  readonly minQuant: number | null;
  readonly minQuantRegex: string | null;
  readonly minPack: number | null;
  readonly minPackRegex: string | null;
  readonly maxLevel?: number | null | undefined;
  readonly maxLevelRegex?: string | null | undefined;
  readonly currency?: StarterCurrency | null | undefined;
}

export interface RegexCompileResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly realm: Realm;
  readonly mode: RegexMode;
  readonly strategy: TabletStrategy | null;
  readonly avoid: readonly string[];
  readonly regex: string;
  readonly charCount: number;
  readonly maxChars: number;
  readonly truncated: boolean;
  readonly coveredTargets: readonly string[];
  readonly omittedTargets: readonly string[];
  readonly terms: readonly string[];
  readonly numericFilters: RegexNumericFilters;
}

export interface StarterVendorRegexOptions {
  readonly realm: Realm;
  readonly maxLevel?: number | undefined;
  readonly currency?: StarterCurrency | undefined;
  readonly wantedKeys?: readonly string[] | undefined;
  readonly avoidKeys?: readonly string[] | undefined;
  readonly buildProfile?: WaystoneBuildProfile | undefined;
  readonly maxChars?: number | undefined;
}

export function parseWaystoneBricksDoc(raw: unknown): Result<WaystoneBricksDoc> {
  if (!isRecord(raw) || !Array.isArray(raw.bricks) || !Array.isArray(raw.decoys)) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "waystone_bricks document must contain 'bricks' and 'decoys' arrays",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      ),
    );
  }

  const bricks: WaystoneBrickEntry[] = [];
  for (const item of raw.bricks) {
    if (!isRecord(item)) {
      continue;
    }
    const key = readStringOr(item, "key").trim();
    const intl = readStringOr(item, "intl");
    const tw = readStringOr(item, "tw");
    const cn = readStringOr(item, "cn");
    if (key.length === 0 || intl.length === 0 || tw.length === 0 || cn.length === 0) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          "Each waystone brick entry must define non-empty key, intl, tw, cn strings",
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
    }
    const statId = readOptionalString(item, "statId");
    bricks.push({
      key,
      ...(statId !== undefined ? { statId } : {}),
      intl,
      tw,
      cn,
    });
  }

  const decoys: WaystoneDecoyEntry[] = [];
  for (const item of raw.decoys) {
    if (!isRecord(item)) {
      continue;
    }
    const intl = readStringOr(item, "intl");
    const tw = readStringOr(item, "tw");
    const cn = readStringOr(item, "cn");
    if (intl.length === 0 || tw.length === 0 || cn.length === 0) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          "Each waystone decoy entry must define non-empty intl, tw, cn strings",
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
    }
    decoys.push({ intl, tw, cn });
  }

  const version = readOptionalString(raw, "version");
  return ok({
    ...(version !== undefined ? { version } : {}),
    bricks,
    decoys,
  });
}
