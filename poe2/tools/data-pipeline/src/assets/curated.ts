// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import { gunzipSync } from "node:zlib";
import {
  type MechanicsFactsDoc,
  MechanicsFactsDocSchema,
  type ModsviewClass,
  type ModsviewModEntry,
  type ModsviewWeightsDoc,
  ModsviewWeightsDocSchema,
  type WeightsOverridesDoc,
  WeightsOverridesDocSchema,
} from "../common/schemas.js";
import { MAX_PAYLOAD_BYTES, parseJsonSafely } from "../guards.js";
import {
  computeDisplayTiers,
  isPoE1DormantCurrency,
  isRemovedLeverInPatch,
  POE1_DORMANT_CURRENCY_BLACKLIST,
  REMOVED_LEVERS_IN_PATCH,
} from "../lua/parsers.js";
import { parseWithSchema } from "../schemas.js";

const COMPOSITE_LADDER_POOLS: ReadonlySet<string> = new Set([
  "essence",
  "perfect_essence",
  "liquid",
]);

export function loadWeightsOverrides(filePath: string): WeightsOverridesDoc {
  const raw = parseJsonSafely(fs.readFileSync(filePath, "utf8"), filePath);
  return parseWithSchema(WeightsOverridesDocSchema, raw, filePath);
}

export function loadMechanicsFacts(filePath: string): MechanicsFactsDoc {
  const raw = parseJsonSafely(fs.readFileSync(filePath, "utf8"), filePath);
  return parseWithSchema(MechanicsFactsDocSchema, raw, filePath);
}

export function readMaybeGzippedJson(filePath: string): unknown {
  const buf = fs.readFileSync(filePath);
  const text = filePath.toLowerCase().endsWith(".gz")
    ? gunzipSync(buf).toString("utf8")
    : buf.toString("utf8");
  return parseJsonSafely(text, filePath, MAX_PAYLOAD_BYTES);
}

export function computeModsviewLadderKey(poolName: string, mod: ModsviewModEntry): string {
  const side = String(mod.gen_type_id ?? 0);
  const modType = mod.mod_type ?? mod.families?.[0] ?? "unknown";
  const modName = mod.name ?? "";
  const ladderKey = COMPOSITE_LADDER_POOLS.has(poolName) ? `${modType}:${modName}` : modType;
  return `${side}::${ladderKey}`;
}

export interface CompileModsviewResult {
  readonly doc: ModsviewWeightsDoc;
  readonly dormantDroppedCount: number;
  readonly removedLeversMarkedCount: number;
  readonly unmeasuredClassCount: number;
}

/**
 * Validates and normalizes `modsview_weights.json(.gz)`:
 * - Recomputes `display_tier` & `internal_rank_asc` per `(side, ladder_key)` (highest ilvl = T1).
 * - Filters out all 32 dormant PoE1 currencies.
 * - Soft-marks `removed_levers_in_patch` entries with `is_active_drop_in_patch: false`.
 * - Enforces `R-10`: unmeasured (`max_normal_drop_chance <= 1`) classes strictly keep
 *   `has_measured_normal_weights: false` (never synthesizing fake equal weights).
 */
export function compileModsviewWeights(
  raw: unknown,
  overrides?: WeightsOverridesDoc,
  patchOverride?: string,
  generatedAtOverride?: string,
): CompileModsviewResult {
  const validated = parseWithSchema(ModsviewWeightsDocSchema, raw, "modsview_weights");
  const extraBlacklist = new Set<string>([
    ...POE1_DORMANT_CURRENCY_BLACKLIST,
    ...(overrides?.dormant_poe1_currencies_blacklist ?? []),
  ]);
  const removedLevers = new Set<string>([
    ...REMOVED_LEVERS_IN_PATCH,
    ...(overrides?.removed_levers_in_patch ?? []),
  ]);

  let dormantDroppedCount = 0;
  let removedLeversMarkedCount = 0;
  let measuredSlugCount = 0;
  let unmeasuredClassCount = 0;

  const compiledClasses: Record<string, ModsviewClass> = {};
  for (const slug of Object.keys(validated.classes).sort()) {
    const cls = validated.classes[slug];
    if (cls === undefined) {
      continue;
    }

    const compiledPools: Record<string, ModsviewModEntry[]> = {};
    let maxNormalDropChance = 0;

    for (const poolName of Object.keys(cls.pools).sort()) {
      const poolEntries = cls.pools[poolName] ?? [];
      const kept: ModsviewModEntry[] = [];

      for (const entry of poolEntries) {
        const entryName = (entry.name ?? "").trim();
        if (
          entryName.length > 0 &&
          (extraBlacklist.has(entryName) || isPoE1DormantCurrency(entryName))
        ) {
          dormantDroppedCount += 1;
          continue;
        }
        const isRemovedLever =
          entryName.length > 0 && isRemovedLeverInPatch(entryName, removedLevers);
        if (isRemovedLever) {
          removedLeversMarkedCount += 1;
        }
        const overrideKey = entry.mod_id !== null ? `${slug}:${entry.mod_id}` : null;
        const overrideRule =
          overrideKey !== null ? overrides?.mod_weight_overrides[overrideKey] : undefined;

        if (poolName === "normal") {
          const dc = entry.drop_chance ?? entry.weight ?? 0;
          if (dc > maxNormalDropChance) {
            maxNormalDropChance = dc;
          }
        }

        kept.push({
          ...entry,
          ...(overrideRule !== undefined ? { weight: overrideRule.weight } : {}),
          ...(isRemovedLever ? { is_active_drop_in_patch: false } : {}),
        });
      }

      const ranked = computeDisplayTiers(
        kept,
        (m) => m.level ?? 0,
        (m) => computeModsviewLadderKey(poolName, m),
        (m) => m.mod_id ?? m.name ?? "",
      );
      compiledPools[poolName] = ranked.map((r) => ({
        ...r.item,
        internal_rank_asc: r.internalRankAsc,
        display_tier: r.displayTier,
      }));
    }

    // R-10 invariant: DropChance <= 1 classes are unmeasured and MUST keep has_measured_normal_weights = false
    const effectiveMaxDrop = Math.max(maxNormalDropChance, cls.max_normal_drop_chance);
    const hasMeasuredNormalWeights = cls.has_measured_normal_weights && effectiveMaxDrop > 1;
    if (hasMeasuredNormalWeights) {
      measuredSlugCount += 1;
    } else {
      unmeasuredClassCount += 1;
    }

    compiledClasses[slug] = {
      ...cls,
      has_measured_normal_weights: hasMeasuredNormalWeights,
      max_normal_drop_chance: effectiveMaxDrop,
      pools: compiledPools,
    };
  }

  const slugCount = Object.keys(compiledClasses).length;
  const doc = parseWithSchema(
    ModsviewWeightsDocSchema,
    {
      ...validated,
      patch: patchOverride ?? validated.patch,
      generated_at: generatedAtOverride ?? validated.generated_at,
      slug_count: slugCount,
      measured_slug_count: measuredSlugCount,
      classes: compiledClasses,
    },
    "compiled modsview_weights",
  );

  return {
    doc,
    dormantDroppedCount,
    removedLeversMarkedCount,
    unmeasuredClassCount,
  };
}
