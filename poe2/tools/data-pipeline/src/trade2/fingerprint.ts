// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseJsonSafely } from "../guards.js";
import {
  parseWithSchema,
  Trade2ItemsDocSchema,
  Trade2LeaguesDocSchema,
  Trade2StatsDocSchema,
} from "../schemas.js";
import {
  type RealmDriftDiff,
  type RealmFingerprint,
  type RealmMetadataBundle,
  type SnapshotDriftReport,
  type SnapshotFingerprint,
  TRADE2_REALMS,
  type Trade2ItemsDoc,
  type Trade2LeaguesDoc,
  type Trade2Realm,
  type Trade2StatsDoc,
} from "../types.js";

const TABLET_BASE_RE = /tablet|碑牌|石板/i;

export const NORMATIVE_TABLET_INTENTS: Readonly<Record<string, RegExp>> = {
  monster_effectiveness: /^monsters have #% increased effectiveness$/i,
  pack_size: /#% increased pack size in map/i,
  extra_random_mods: /map has # additional random modifier/i,
  unique_extra_mod: /unique monsters have # additional rare modifier/i,
  experience: /#% increased experience gain/i,
  magic_monsters: /map has #% increased magic monsters/i,
  rare_monsters: /map has #% increased number of rare monsters/i,
  waystone_quantity: /#% increased quantity of waystones found in map/i,
  breach_wombgifts: /#% increased quantity of wombgifts found in map/i,
  breach_hiveblood: /#% increased quantity of hiveblood found in map/i,
  breach_density: /breaches.*increased (monster density|pack size)/i,
  breach_rare_eff: /#% increased effectiveness of rare breach monsters/i,
  ritual_extra_reroll: /ritual altars.*allow rerolling favours an additional time/i,
  ritual_omen: /ritual favours.*increased chance to be omens/i,
  ritual_zero_reroll: /favours rerolled.*cost no tribute/i,
  ritual_tribute: /monsters sacrificed at ritual altars.*increased tribute/i,
  abyss_extra: /area contains # additional abysses|area contains an additional abyss/i,
  abyss_desecrated: /#% increased chance for desecrated currency from abysses/i,
  abyss_double_rewards: /abyss pits.*twice as likely to have rewards/i,
  abyss_depths: /abysses.*increased chance to lead to an abyssal depths/i,
  delirium_pause: /slaying rare monsters.*pauses the delirium mirror timer/i,
  delirium_splinters: /#% increased stack size of simulacrum splinters/i,
  delirium_duration: /delirium fog.*lasts # additional seconds/i,
  expedition_duplicate_runic: /duplicate runic monsters/i,
  expedition_logbooks: /#% increased quantity of expedition logbooks/i,
  expedition_verisium: /additional verisium remnant/i,
  boss_rarity: /#% increased rarity of items dropped by map bosses/i,
  boss_quantity: /#% increased quantity of items dropped by map bosses/i,
  boss_waystones: /#% increased quantity of waystones dropped by map bosses/i,
  temple_crystal: /#% chance to gain an additional crystal from vaal beacons/i,
  temple_pack_size: /#% increased pack size for monsters around vaal beacons/i,
  temple_rare_chests: /#% increased chance vaal beacon chests are rare/i,
  safe_shrine: /contains an additional shrine/i,
  safe_strongbox: /contains an additional strongbox/i,
} as const;

export const NORMATIVE_WAYSTONE_INTENTS: Readonly<Record<string, RegExp>> = {
  less_recovery: /players have #% less recovery rate of life and energy shield/i,
  extra_fire: /monsters deal #% of damage as extra fire/i,
  extra_cold: /monsters deal #% of damage as extra cold/i,
  extra_lightning: /monsters deal #% of damage as extra lightning/i,
  extra_chaos: /monsters deal #% of damage as extra chaos/i,
  monster_penetration: /monster damage penetrates #% elemental resistances/i,
  curse_temporal_chains: /players are periodically cursed with temporal chains/i,
  curse_elemental_weakness: /players are periodically cursed with elemental weakness/i,
} as const;

export const NORMATIVE_CRAFT_CORE_INTENTS: Readonly<Record<string, RegExp>> = {
  fire_resistance: /^#% to fire resistance$/i,
  cold_resistance: /^#% to cold resistance$/i,
  lightning_resistance: /^#% to lightning resistance$/i,
  chaos_resistance: /^#% to chaos resistance$/i,
  all_elemental_resistances: /^#% to all elemental resistances$/i,
  crit_hit_chance: /^#% increased critical hit chance$/i,
  crit_damage_bonus: /^#% increased critical damage bonus$/i,
  local_evasion_rating: /^#% increased evasion rating \(local\)$/i,
} as const;

function sha256Hex(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function readJsonFile(filePath: string): unknown {
  const text = fs.readFileSync(filePath, "utf8");
  return parseJsonSafely(text, filePath);
}

function parseLeaguesDoc(raw: unknown, filePath: string): Trade2LeaguesDoc {
  const validated = parseWithSchema(Trade2LeaguesDocSchema, raw, filePath);
  return {
    result: validated.result.map((item) => ({
      id: item.id,
      ...(item.realm !== undefined ? { realm: item.realm } : {}),
      ...(item.text !== undefined ? { text: item.text } : {}),
    })),
  };
}

function parseItemsDoc(raw: unknown, filePath: string): Trade2ItemsDoc {
  const validated = parseWithSchema(Trade2ItemsDocSchema, raw, filePath);
  return {
    result: validated.result.map((grp) => ({
      id: grp.id,
      label: grp.label,
      entries: grp.entries.map((entry) => ({
        type: entry.type,
        ...(entry.text !== undefined ? { text: entry.text } : {}),
        ...(entry.name !== undefined ? { name: entry.name } : {}),
        ...(entry.flags?.unique === true ? { flags: { unique: true } } : {}),
      })),
    })),
  };
}

function parseStatsDoc(raw: unknown, filePath: string): Trade2StatsDoc {
  const validated = parseWithSchema(Trade2StatsDocSchema, raw, filePath);
  return {
    result: validated.result.map((grp) => ({
      id: grp.id,
      label: grp.label,
      entries: grp.entries.map((entry) => ({
        id: entry.id,
        text: entry.text,
        type: entry.type,
      })),
    })),
  };
}

export function loadRealmBundle(metaDir: string, realm: Trade2Realm): RealmMetadataBundle {
  const leaguesPath = path.join(metaDir, `${realm}_leagues.json`);
  const itemsPath = path.join(metaDir, `${realm}_items.json`);
  const statsPath = path.join(metaDir, `${realm}_stats.json`);
  return {
    realm,
    leagues: parseLeaguesDoc(readJsonFile(leaguesPath), leaguesPath),
    items: parseItemsDoc(readJsonFile(itemsPath), itemsPath),
    stats: parseStatsDoc(readJsonFile(statsPath), statsPath),
  };
}

export function loadSnapshotBundles(metaDir: string): Record<Trade2Realm, RealmMetadataBundle> {
  return {
    intl: loadRealmBundle(metaDir, "intl"),
    tw: loadRealmBundle(metaDir, "tw"),
    cn: loadRealmBundle(metaDir, "cn"),
  };
}

function collectTabletBases(items: Trade2ItemsDoc): {
  normalBases: string[];
  uniqueCount: number;
  totalItems: number;
} {
  const bases = new Set<string>();
  let uniqueCount = 0;
  let totalItems = 0;

  for (const group of items.result) {
    for (const entry of group.entries) {
      totalItems += 1;
      if (entry.flags?.unique === true) {
        if (TABLET_BASE_RE.test(entry.type)) {
          uniqueCount += 1;
        }
        continue;
      }
      if (TABLET_BASE_RE.test(entry.type)) {
        bases.add(entry.type);
      }
    }
  }
  return { normalBases: [...bases].sort(), uniqueCount, totalItems };
}

function collectStatIds(stats: Trade2StatsDoc): {
  uniqueIds: Set<string>;
  groupCounts: Record<string, number>;
  totalEntries: number;
} {
  const uniqueIds = new Set<string>();
  const groupCounts: Record<string, number> = {};
  let totalEntries = 0;

  for (const group of stats.result) {
    groupCounts[group.id] = group.entries.length;
    totalEntries += group.entries.length;
    for (const entry of group.entries) {
      uniqueIds.add(entry.id);
    }
  }
  return { uniqueIds, groupCounts, totalEntries };
}

function resolveIntentTable(
  explicitEntries: readonly { readonly id: string; readonly text: string }[],
  patterns: Readonly<Record<string, RegExp>>,
): {
  resolvedIntents: Record<string, string | null>;
  resolvedIdsByIntent: Record<string, string[]>;
  brokenIntents: string[];
} {
  const resolvedIntents: Record<string, string | null> = {};
  const resolvedIdsByIntent: Record<string, string[]> = {};
  const brokenIntents: string[] = [];

  for (const [intent, pattern] of Object.entries(patterns)) {
    const matches = explicitEntries.filter((entry) => pattern.test(entry.text));
    if (matches.length > 0) {
      const ids = [...new Set(matches.map((m) => m.id))];
      resolvedIntents[intent] = ids[0] ?? null;
      resolvedIdsByIntent[intent] = ids;
    } else {
      resolvedIntents[intent] = null;
      resolvedIdsByIntent[intent] = [];
      brokenIntents.push(intent);
    }
  }

  brokenIntents.sort();
  return { resolvedIntents, resolvedIdsByIntent, brokenIntents };
}

export interface AllNormativeIntentsResult {
  readonly tablet: {
    readonly resolvedIntents: Readonly<Record<string, string | null>>;
    readonly resolvedIdsByIntent: Readonly<Record<string, readonly string[]>>;
    readonly brokenIntents: readonly string[];
  };
  readonly waystone: {
    readonly resolvedIntents: Readonly<Record<string, string | null>>;
    readonly resolvedIdsByIntent: Readonly<Record<string, readonly string[]>>;
    readonly brokenIntents: readonly string[];
  };
  readonly craftCore: {
    readonly resolvedIntents: Readonly<Record<string, string | null>>;
    readonly resolvedIdsByIntent: Readonly<Record<string, readonly string[]>>;
    readonly brokenIntents: readonly string[];
  };
  readonly allResolvedStatIds: ReadonlySet<string>;
  readonly totalBrokenCount: number;
}

export function resolveAllNormativeIntents(intlStats: Trade2StatsDoc): AllNormativeIntentsResult {
  const explicitEntries = intlStats.result
    .filter((g) => g.id === "explicit")
    .flatMap((g) => g.entries);

  const tablet = resolveIntentTable(explicitEntries, NORMATIVE_TABLET_INTENTS);
  const waystone = resolveIntentTable(explicitEntries, NORMATIVE_WAYSTONE_INTENTS);
  const craftCore = resolveIntentTable(explicitEntries, NORMATIVE_CRAFT_CORE_INTENTS);

  const allResolvedStatIds = new Set<string>();
  for (const table of [tablet, waystone, craftCore]) {
    for (const ids of Object.values(table.resolvedIdsByIntent)) {
      for (const id of ids) {
        allResolvedStatIds.add(id);
      }
    }
  }

  const totalBrokenCount =
    tablet.brokenIntents.length + waystone.brokenIntents.length + craftCore.brokenIntents.length;

  return { tablet, waystone, craftCore, allResolvedStatIds, totalBrokenCount };
}

function computeRealmFingerprint(bundle: RealmMetadataBundle): {
  fingerprint: RealmFingerprint;
  statIds: Set<string>;
} {
  const { normalBases, uniqueCount, totalItems } = collectTabletBases(bundle.items);
  const { uniqueIds, groupCounts, totalEntries } = collectStatIds(bundle.stats);
  const leagueIds = bundle.leagues.result.map((l) => l.id);
  const sortedStatIds = [...uniqueIds].sort();

  const canonicalStruct = {
    realm: bundle.realm,
    leagueIds,
    tabletBases: normalBases,
    uniqueTabletCount: uniqueCount,
    statIds: sortedStatIds,
  };

  const fingerprint: RealmFingerprint = {
    realm: bundle.realm,
    sha256: sha256Hex(canonicalStruct),
    leaguesCount: leagueIds.length,
    defaultLeague: leagueIds[0] ?? null,
    itemCount: totalItems,
    tabletBases: normalBases,
    uniqueTabletCount: uniqueCount,
    statGroupCounts: groupCounts,
    totalStats: totalEntries,
  };
  return { fingerprint, statIds: uniqueIds };
}

export function computeSnapshotFingerprint(metaDir: string): SnapshotFingerprint {
  const resolvedDir = path.resolve(metaDir);
  const bundles = loadSnapshotBundles(resolvedDir);
  const intlResult = computeRealmFingerprint(bundles.intl);
  const twResult = computeRealmFingerprint(bundles.tw);
  const cnResult = computeRealmFingerprint(bundles.cn);

  const allIntents = resolveAllNormativeIntents(bundles.intl.stats);
  const overallSha256 = sha256Hex({
    intl: intlResult.fingerprint.sha256,
    tw: twResult.fingerprint.sha256,
    cn: cnResult.fingerprint.sha256,
  });

  return {
    dir: resolvedDir.replaceAll("\\", "/"),
    overallSha256,
    realms: {
      intl: intlResult.fingerprint,
      tw: twResult.fingerprint,
      cn: cnResult.fingerprint,
    },
    resolvedIntents: allIntents.tablet.resolvedIntents,
    brokenIntents: allIntents.tablet.brokenIntents,
    resolvedWaystoneIntents: allIntents.waystone.resolvedIntents,
    brokenWaystoneIntents: allIntents.waystone.brokenIntents,
    resolvedCraftCoreIntents: allIntents.craftCore.resolvedIntents,
    brokenCraftCoreIntents: allIntents.craftCore.brokenIntents,
  };
}

function diffSets(
  baseline: ReadonlySet<string>,
  candidate: ReadonlySet<string>,
): {
  added: string[];
  removed: string[];
} {
  const added: string[] = [];
  const removed: string[] = [];
  for (const item of candidate) {
    if (!baseline.has(item)) {
      added.push(item);
    }
  }
  for (const item of baseline) {
    if (!candidate.has(item)) {
      removed.push(item);
    }
  }
  added.sort();
  removed.sort();
  return { added, removed };
}

export function compareSnapshots(baselineDir: string, candidateDir: string): SnapshotDriftReport {
  const resolvedBase = path.resolve(baselineDir);
  const resolvedCand = path.resolve(candidateDir);
  const baseBundles = loadSnapshotBundles(resolvedBase);
  const candBundles = loadSnapshotBundles(resolvedCand);

  const baseFp = computeSnapshotFingerprint(resolvedBase);
  const candFp = computeSnapshotFingerprint(resolvedCand);

  const realmDiffs: Record<Trade2Realm, RealmDriftDiff> = {
    intl: buildRealmDiff(
      "intl",
      baseBundles.intl,
      candBundles.intl,
      baseFp.realms.intl,
      candFp.realms.intl,
    ),
    tw: buildRealmDiff("tw", baseBundles.tw, candBundles.tw, baseFp.realms.tw, candFp.realms.tw),
    cn: buildRealmDiff("cn", baseBundles.cn, candBundles.cn, baseFp.realms.cn, candFp.realms.cn),
  };

  const baseBroken = new Set(baseFp.brokenIntents);
  const candBroken = new Set(candFp.brokenIntents);
  const { added: newlyBrokenIntents, removed: recoveredIntents } = diffSets(baseBroken, candBroken);

  const { added: newlyBrokenWaystoneIntents } = diffSets(
    new Set(baseFp.brokenWaystoneIntents ?? []),
    new Set(candFp.brokenWaystoneIntents ?? []),
  );
  const { added: newlyBrokenCraftCoreIntents } = diffSets(
    new Set(baseFp.brokenCraftCoreIntents ?? []),
    new Set(candFp.brokenCraftCoreIntents ?? []),
  );

  const anyRealmChanged = TRADE2_REALMS.some((r) => realmDiffs[r].changed);
  const drifted =
    anyRealmChanged ||
    newlyBrokenIntents.length > 0 ||
    recoveredIntents.length > 0 ||
    newlyBrokenWaystoneIntents.length > 0 ||
    newlyBrokenCraftCoreIntents.length > 0;

  return {
    drifted,
    baselineDir: resolvedBase.replaceAll("\\", "/"),
    candidateDir: resolvedCand.replaceAll("\\", "/"),
    baselineSha256: baseFp.overallSha256,
    candidateSha256: candFp.overallSha256,
    realms: realmDiffs,
    newlyBrokenIntents,
    recoveredIntents,
    candidateBrokenIntents: candFp.brokenIntents,
    newlyBrokenWaystoneIntents,
    newlyBrokenCraftCoreIntents,
  };
}

function buildRealmDiff(
  realm: Trade2Realm,
  baseBundle: RealmMetadataBundle,
  candBundle: RealmMetadataBundle,
  baseFp: RealmFingerprint,
  candFp: RealmFingerprint,
): RealmDriftDiff {
  const baseStatIds = collectStatIds(baseBundle.stats).uniqueIds;
  const candStatIds = collectStatIds(candBundle.stats).uniqueIds;
  const baseTabletSet = new Set(baseFp.tabletBases);
  const candTabletSet = new Set(candFp.tabletBases);

  const baseDiff = diffSets(baseTabletSet, candTabletSet);
  const statDiff = diffSets(baseStatIds, candStatIds);
  const changed =
    baseFp.sha256 !== candFp.sha256 ||
    baseDiff.added.length > 0 ||
    baseDiff.removed.length > 0 ||
    statDiff.added.length > 0 ||
    statDiff.removed.length > 0;

  return {
    realm,
    changed,
    addedTabletBases: baseDiff.added,
    removedTabletBases: baseDiff.removed,
    addedStatIds: statDiff.added,
    removedStatIds: statDiff.removed,
    baselineSha256: baseFp.sha256,
    candidateSha256: candFp.sha256,
  };
}
