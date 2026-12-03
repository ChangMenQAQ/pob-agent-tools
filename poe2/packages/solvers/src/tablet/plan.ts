// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  err,
  ok,
  ownValue,
  type Result,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import {
  encodeTrade2SearchUrl,
  isRecord,
  makeSecurableStatus,
  type Realm,
} from "../shared/guards.js";
import { candidateMapStats, resolveSemanticIntent } from "./meta_resolver.js";
import {
  STRATEGY_BASES,
  STRATEGY_INTENTS,
  TABLET_MAP_HINT_TEMPLATES,
  TABLET_VERSION_CONFIG,
} from "./strategies_config.js";
import {
  type BuildStatsSnapshot,
  type BuildWarning,
  ONE_USE_TABLET_UNIQUES,
  PSEUDO_USES_REMAINING_ID,
  type RealmMeta,
  type ResolvedStat,
  type SecurableTabletQueryBody,
  type SecurableTabletQueryPayload,
  TABLET_BUDGETS,
  TABLET_STRATEGIES,
  TABLET_UNIQUE_BASE_MAP,
  TABLET_UNIQUE_LOCALIZATION_HINTS,
  type TabletBudget,
  type TabletPlanResult,
  type TabletStrategy,
  type Trade2StatGroup,
} from "./types.js";

export {
  DEFAULT_TABLET_SLOTS,
  MAX_ELASTIC_TABLET_SLOTS,
  STRATEGY_BASES,
  STRATEGY_INTENTS,
  TABLET_MAP_HINT_TEMPLATES,
  TABLET_VERSION_CONFIG,
  type TabletVersionConfig,
  type TabletWaystoneSlotThreshold,
} from "./strategies_config.js";

export function unlockedSlotsForWaystone(
  waystoneMods?: number | undefined,
  slotsOverride?: number | undefined,
): number {
  if (slotsOverride !== undefined && Number.isFinite(slotsOverride)) {
    const truncated = Math.trunc(slotsOverride);
    return Math.max(
      TABLET_VERSION_CONFIG.minElasticSlots,
      Math.min(TABLET_VERSION_CONFIG.maxElasticSlots, truncated),
    );
  }
  if (waystoneMods === undefined) {
    return TABLET_VERSION_CONFIG.defaultSlots;
  }
  for (const rule of TABLET_VERSION_CONFIG.waystoneSlotThresholds) {
    if (waystoneMods <= rule.maxMods) {
      return rule.slots;
    }
  }
  return TABLET_VERSION_CONFIG.defaultSlots;
}

export function isTabletStrategy(raw: string): raw is TabletStrategy {
  for (const s of TABLET_STRATEGIES) {
    if (s === raw) {
      return true;
    }
  }
  return false;
}

export function parseStrategy(raw: string): Result<TabletStrategy> {
  const low = raw.trim().toLowerCase();
  if (isTabletStrategy(low)) {
    return ok(low);
  }
  return err(
    new AppError("POE2-INVALID-ARGS", "InvalidArgs", `Unsupported strategy: ${echoArg(raw)}`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    }),
  );
}

export function isTabletBudget(raw: string): raw is TabletBudget {
  for (const b of TABLET_BUDGETS) {
    if (b === raw) {
      return true;
    }
  }
  return false;
}

export function parseBudget(raw: string): Result<TabletBudget> {
  const low = raw.trim().toLowerCase();
  if (isTabletBudget(low)) {
    return ok(low);
  }
  return err(
    new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported budget: ${echoArg(raw)} (expected starter|mid|endgame)`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    ),
  );
}

export function canonicalUniqueName(rawName: string | null | undefined): string | null {
  if (rawName === null || rawName === undefined) {
    return null;
  }
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const needle = trimmed.toLowerCase();
  for (const [canon, hints] of Object.entries(TABLET_UNIQUE_LOCALIZATION_HINTS)) {
    for (const hint of hints) {
      if (hint.toLowerCase() === needle) {
        return canon;
      }
    }
  }
  for (const canon of Object.keys(TABLET_UNIQUE_BASE_MAP)) {
    if (canon.toLowerCase() === needle) {
      return canon;
    }
  }
  return trimmed;
}

export function extractBuildStatsSnapshot(raw: unknown): Result<BuildStatsSnapshot> {
  if (!isRecord(raw)) {
    return err(
      new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Build summary must be a JSON object", {
        exitCode: EXIT_CODES.INVALID_ARGS,
      }),
    );
  }
  const def = isRecord(raw.defence) ? raw.defence : undefined;
  const off = isRecord(raw.offence) ? raw.offence : undefined;
  const stats = isRecord(raw.stats) ? raw.stats : undefined;
  const build = isRecord(raw.build) ? raw.build : undefined;
  const sources: readonly (Record<string, unknown> | undefined)[] = [raw, def, off, stats, build];

  const pickNum = (...keys: readonly string[]): number | undefined => {
    for (const key of keys) {
      for (const src of sources) {
        if (src !== undefined) {
          const val = readOptionalNumber(src, key);
          if (val !== undefined) {
            return val;
          }
        }
      }
    }
    return undefined;
  };

  const pickBool = (...keys: readonly string[]): boolean | undefined => {
    for (const key of keys) {
      for (const src of sources) {
        if (src !== undefined) {
          const val = readOptionalBoolean(src, key);
          if (val !== undefined) {
            return val;
          }
        }
      }
    }
    return undefined;
  };

  const pickStr = (...keys: readonly string[]): string | undefined => {
    for (const key of keys) {
      for (const src of sources) {
        if (src !== undefined) {
          const val = readOptionalString(src, key)?.trim();
          if (val !== undefined && val.length > 0) {
            return val;
          }
        }
      }
    }
    return undefined;
  };

  const fireMaxHit = pickNum("FireMaximumHitTaken");
  const coldMaxHit = pickNum("ColdMaximumHitTaken");
  const lightMaxHit = pickNum("LightningMaximumHitTaken");
  const derivedEleMaxHit =
    fireMaxHit !== undefined && coldMaxHit !== undefined && lightMaxHit !== undefined
      ? Math.min(fireMaxHit, coldMaxHit, lightMaxHit)
      : undefined;

  const lifeVal = pickNum("Life", "life");
  const chaosVal = pickNum("ChaosResist");
  const explicitCi = pickBool("chaosInoculation", "ChaosInoculation", "ci");
  const inferredCi =
    explicitCi ?? (lifeVal === 1 && chaosVal !== undefined && chaosVal >= 100 ? true : undefined);

  return ok({
    FireResist: pickNum("FireResist"),
    ColdResist: pickNum("ColdResist"),
    LightningResist: pickNum("LightningResist"),
    FireMaxResist: pickNum("FireMaxResist", "FireResistMax"),
    ColdMaxResist: pickNum("ColdMaxResist", "ColdResistMax"),
    LightningMaxResist: pickNum("LightningMaxResist", "LightningResistMax"),
    FireOvercap: pickNum("FireOvercap", "FireResistOverCap"),
    ColdOvercap: pickNum("ColdOvercap", "ColdResistOverCap"),
    LightningOvercap: pickNum("LightningOvercap", "LightningResistOverCap"),
    ChaosResist: chaosVal,
    PhysicalMaximumHitTaken: pickNum("PhysicalMaximumHitTaken"),
    EleMaxHit: pickNum("EleMaxHit") ?? derivedEleMaxHit,
    Life: lifeVal,
    EnergyShield: pickNum("EnergyShield", "energyShield"),
    combinedDps: pickNum("combinedDps", "primaryDps", "CombinedDPS", "FullDPS", "TotalDPS"),
    chaosInoculation: inferredCi,
    usesLifeCost: pickBool("usesLifeCost", "UsesLifeCost"),
    hasEsStunThreshold: pickBool("hasEsStunThreshold", "HasEsStunThreshold"),
    primaryDamageType: pickStr("primaryDamageType", "PrimaryDamageType"),
    cannotRunNoRegen: pickBool("cannotRunNoRegen"),
    isHardcore: pickBool("isHardcore"),
  });
}

export interface EvaluateBuildWarningsContext {
  readonly secondaryUniqueNames?: readonly string[] | undefined;
}

function isMonoDamageType(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const low = raw.trim().toLowerCase();
  if (low.length === 0 || low === "mixed" || low === "multi" || low === "all" || low === "hybrid") {
    return null;
  }
  return raw.trim();
}

/**
 * Deterministic Scenario C mechanical conflict evaluator (Owner Ruling 3-2):
 * Strictly checks item-101 Res >= MaxRes + Overcap buffer and deterministic mechanical conflicts
 * (+random modifiers bricking safe regex waystones, Chaos Inoculation vs life-cost/ES-bypass/stun,
 * pure mono-damage DPS vs Expedition immunity remnants, double boss-mod unique combo).
 * NEVER invents arbitrary numeric % cutoffs for Delirium fog / recovery rate / chaos resistance.
 */
export function evaluateBuildWarnings(
  strategy: TabletStrategy,
  uniqueOverride: string | null,
  stats: BuildStatsSnapshot,
  context: EvaluateBuildWarningsContext = {},
): readonly BuildWarning[] {
  const warnings: BuildWarning[] = [];
  const activeUniques = new Set<string>();
  if (uniqueOverride !== null) {
    activeUniques.add(uniqueOverride);
  }
  for (const extra of context.secondaryUniqueNames ?? []) {
    activeUniques.add(extra);
  }

  // Strictly obey item 101: check Res >= MaxRes + Overcap buffer ONLY; NEVER equalize 3 elemental resists.
  const fireCap = stats.FireMaxResist ?? 75;
  const coldCap = stats.ColdMaxResist ?? 75;
  const lightCap = stats.LightningMaxResist ?? 75;
  const anyEleUncapped =
    (stats.FireResist ?? fireCap) < fireCap ||
    (stats.ColdResist ?? coldCap) < coldCap ||
    (stats.LightningResist ?? lightCap) < lightCap;

  const minOvercap = Math.min(
    stats.FireOvercap ?? 20,
    stats.ColdOvercap ?? 20,
    stats.LightningOvercap ?? 20,
  );
  const lowOvercap = minOvercap < 15;
  const isCi =
    stats.chaosInoculation === true || (stats.Life === 1 && (stats.ChaosResist ?? 0) >= 100);
  const hasWaystoneVulnerability =
    anyEleUncapped || lowOvercap || stats.cannotRunNoRegen === true || stats.isHardcore === true;

  // Conflict #1: +1-2 additional random Modifiers deterministically bypasses #26 safe regex Waystones.
  if (hasWaystoneVulnerability) {
    warnings.push({
      severity: "critical",
      code: "RANDOM_MODS_BRICK_RISK",
      message:
        "Avoid 'Map has (1-2) additional random Modifiers': unrolled injected Waystone modifiers bypass #26 safe regex filtering (elemental cap/overcap or recovery-sensitive build).",
    });
  }

  // Conflict #2: Chaos Inoculation (1 Life) mechanical conflict (life-cost / 1-Life stun threshold / ES bypass).
  if (isCi && (stats.usesLifeCost === true || stats.hasEsStunThreshold === false)) {
    const reasons: string[] = [];
    if (stats.usesLifeCost === true) {
      reasons.push("life-cost skills cannot spend 1 Life safely");
    }
    if (stats.hasEsStunThreshold === false) {
      reasons.push("1-Life stun/freeze threshold without ES-based threshold risks stunlock");
    }
    warnings.push({
      severity: "critical",
      code: "CI_MECHANICAL_CONFLICT",
      message: `Chaos Inoculation (1 Life) mechanical conflict: ${reasons.join("; ")}.`,
    });
  }

  // Conflict #3: Pure mono-damage build vs Expedition damage-immunity remnants.
  const monoDamage = isMonoDamageType(stats.primaryDamageType);
  if (
    monoDamage !== null &&
    (strategy === "expedition" || activeUniques.has("Forgotten By Time"))
  ) {
    warnings.push({
      severity: "critical",
      code: "EXPEDITION_IMMUNITY_RISK",
      message: `Expedition immunity conflict: pure ${monoDamage} build is bricked by 'Immune to ${monoDamage} Damage' remnants; inspect all remnants before detonating.`,
    });
  }

  // Conflict #4: Double boss-mod unique combo (Cruel Hegemony + Season of the Hunt) or boss stacking with uncapped/low-overcap resists.
  const hasCruelHegemony = activeUniques.has("Cruel Hegemony");
  const hasSeasonOfTheHunt = activeUniques.has("Season of the Hunt");
  const doubleBossCombo = hasCruelHegemony && hasSeasonOfTheHunt;
  if (
    doubleBossCombo ||
    ((strategy === "boss" || hasCruelHegemony || hasSeasonOfTheHunt) &&
      (anyEleUncapped || lowOvercap))
  ) {
    warnings.push({
      severity: "critical",
      code: "BOSS_DOUBLE_MOD_COMBO",
      message: doubleBossCombo
        ? "Double boss-amplifier conflict: stacking Cruel Hegemony (+1 Boss Rare Mod) with Season of the Hunt (Azmeri Spirit Boss possession) compounds boss burst."
        : "Boss amplifier conflict: verify elemental Res >= MaxRes and Overcap margin before adding 'Unique Monsters +1 Rare Modifier', Cruel Hegemony, or Season of the Hunt.",
    });
  }

  // Guardrail #5: XP safety excludes random modifier injection and boss +1 mod.
  if (strategy === "xp" && hasWaystoneVulnerability) {
    warnings.push({
      severity: "warning",
      code: "XP_UNSAFE_AMPLIFIERS",
      message:
        "XP guardrail: exclude '+1-2 additional random Modifiers' and 'Unique Monsters +1 Rare Modifier' tablets.",
    });
  }

  return warnings;
}

export interface PlanTabletOptions {
  readonly strategy: TabletStrategy;
  readonly realm: Realm;
  readonly targetMeta: RealmMeta;
  readonly intlMeta: RealmMeta;
  readonly slots?: number | undefined;
  readonly waystoneMods?: number | undefined;
  readonly budget?: TabletBudget | undefined;
  readonly buildSummary?: BuildStatsSnapshot | undefined;
  readonly uniqueName?: string | null | undefined;
  readonly secondaryUniqueNames?: readonly string[] | undefined;
  readonly uniqueMap?: boolean | undefined;
  readonly isTower?: boolean | undefined;
  readonly minUses?: number | undefined;
}

function buildCanonicalBaseList(
  strategy: TabletStrategy,
  slots: number,
  canonUnique: string | null,
): string[] {
  const baseTemplate = STRATEGY_BASES[strategy];
  const out = baseTemplate.slice(0, slots);
  if (strategy !== "safe" && out.length < slots) {
    const primary = baseTemplate[0] ?? "Irradiated Tablet";
    while (out.length < slots) {
      out.push(primary);
    }
  }
  if (canonUnique !== null) {
    const mappedBase = ownValue(TABLET_UNIQUE_BASE_MAP, canonUnique);
    if (mappedBase !== undefined) {
      out[0] = mappedBase;
    }
  }
  return out;
}

function collectMapHints(
  opts: PlanTabletOptions,
  canonUnique: string | null,
  canonSecondaryUniques: readonly string[],
): readonly string[] {
  const hints: string[] = [];
  if (opts.uniqueMap === true) {
    hints.push(TABLET_MAP_HINT_TEMPLATES.uniqueMap);
  }
  const hasGrandProject =
    canonUnique === "The Grand Project" || canonSecondaryUniques.includes("The Grand Project");
  if (hasGrandProject && opts.isTower !== true) {
    hints.push(TABLET_MAP_HINT_TEMPLATES.grandProjectTower);
  }
  return hints;
}

export function planTablet(opts: PlanTabletOptions): TabletPlanResult {
  const waystoneMods = opts.waystoneMods ?? 6;
  const budget = opts.budget ?? "mid";
  const slots = unlockedSlotsForWaystone(opts.waystoneMods, opts.slots);
  const canonUnique = canonicalUniqueName(opts.uniqueName);
  const canonSecondaryUniques = (opts.secondaryUniqueNames ?? [])
    .map((n) => canonicalUniqueName(n))
    .filter((n): n is string => n !== null);
  const mapHints = collectMapHints(opts, canonUnique, canonSecondaryUniques);

  const driftWarnings: string[] = [];
  let fallbackApplied = false;

  const canonBases = buildCanonicalBaseList(opts.strategy, slots, canonUnique);

  const recommendedLocal: string[] = [];
  let primaryLocalBase: string | null = null;
  for (let idx = 0; idx < canonBases.length; idx += 1) {
    const cb = canonBases[idx];
    if (cb === undefined) {
      continue;
    }
    const local = opts.targetMeta.canonicalToLocal.get(cb);
    if (local === undefined) {
      fallbackApplied = true;
      driftWarnings.push(
        `[1.0 Drift] Required base '${cb}' missing from ${opts.realm}_items.json; falling back to category=map.tablet filter.`,
      );
      recommendedLocal.push(cb);
    } else {
      recommendedLocal.push(local);
      if (idx === 0) {
        primaryLocalBase = local;
      }
    }
  }

  const resolvedStats: ResolvedStat[] = [];
  for (const intent of STRATEGY_INTENTS[opts.strategy]) {
    const res = resolveSemanticIntent(intent, opts.targetMeta, opts.intlMeta);
    if (res === null) {
      fallbackApplied = true;
      driftWarnings.push(
        `[1.0 Drift] Semantic intent '${intent}' resolved to 0 matches in official stats; omitted broken stat filter.`,
      );
    } else {
      resolvedStats.push(res);
    }
  }

  let minUsesApplied: number;
  if (opts.minUses !== undefined) {
    minUsesApplied = opts.minUses;
  } else if (canonUnique !== null && ONE_USE_TABLET_UNIQUES.has(canonUnique)) {
    minUsesApplied = 1;
  } else {
    minUsesApplied = 10;
  }

  const statGroups: Trade2StatGroup[] = [
    {
      type: "and",
      filters: [{ id: PSEUDO_USES_REMAINING_ID, value: { min: minUsesApplied } }],
    },
  ];
  if (resolvedStats.length > 0 && canonUnique === null) {
    const minCount = budget === "starter" ? 1 : Math.min(2, resolvedStats.length);
    statGroups.push({
      type: "count",
      value: { min: minCount },
      filters: resolvedStats.map((st) => ({ id: st.id })),
    });
  }

  const typeFilters: {
    readonly category: { readonly option: "map.tablet" };
    readonly rarity?: { readonly option: "rare" };
  } =
    budget === "endgame" && canonUnique === null
      ? { category: { option: "map.tablet" }, rarity: { option: "rare" } }
      : { category: { option: "map.tablet" } };

  let queryName: string | undefined;
  let queryType: string | undefined;
  if (canonUnique !== null) {
    const locPair = opts.targetMeta.uniqueToLocal.get(canonUnique);
    queryName = locPair !== undefined ? locPair[0] : canonUnique;
    if (locPair !== undefined) {
      queryType = locPair[1];
    } else if (primaryLocalBase !== null) {
      queryType = primaryLocalBase;
    }
  } else if (primaryLocalBase !== null) {
    queryType = primaryLocalBase;
  }

  const queryObj: SecurableTabletQueryBody = {
    status: makeSecurableStatus(),
    ...(queryName !== undefined ? { name: queryName } : {}),
    ...(queryType !== undefined ? { type: queryType } : {}),
    stats: statGroups,
    filters: { type_filters: { filters: typeFilters } },
  };

  const payload: SecurableTabletQueryPayload = {
    query: queryObj,
    sort: { price: "asc" },
  };
  const tradeUrl = encodeTrade2SearchUrl(opts.realm, opts.targetMeta.league, {
    query: payload.query,
    sort: payload.sort,
  });
  const candidates = fallbackApplied ? candidateMapStats(opts.targetMeta, opts.intlMeta, 10) : [];
  const buildWarnings =
    opts.buildSummary !== undefined
      ? evaluateBuildWarnings(opts.strategy, canonUnique, opts.buildSummary, {
          secondaryUniqueNames: canonSecondaryUniques,
        })
      : [];

  return {
    ok: true,
    game: "poe2",
    realm: opts.realm,
    league: opts.targetMeta.league,
    strategy: opts.strategy,
    budget,
    waystoneMods,
    unlockedSlots: slots,
    recommendedBases: recommendedLocal,
    uniqueOverride: canonUnique,
    minUsesApplied,
    queryPayload: payload,
    tradeUrl,
    resolvedStats,
    driftWarnings,
    candidateStats: candidates,
    buildWarnings,
    mapHints,
    fallbackApplied,
  };
}
