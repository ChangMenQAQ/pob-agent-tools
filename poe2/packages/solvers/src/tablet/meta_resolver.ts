// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  err,
  ok,
  type Result,
  readOptionalBoolean,
  readOptionalString,
} from "@pob4agents/core";
import { isRecord, isUnknownArray, type Realm } from "../shared/guards.js";
import {
  type CandidateStat,
  PSEUDO_USES_REMAINING_ID,
  type RawTrade2RealmDocs,
  type RealmMeta,
  type ResolvedStat,
  type StatEntry,
  TABLET_BASE_LOCALIZATION_HINTS,
} from "./types.js";

export const TABLET_SEMANTIC_INTENTS: Readonly<Record<string, RegExp>> = {
  monster_effectiveness: /^monsters have #% increased effectiveness$/i,
  pack_size: /^#% increased pack size in map$/i,
  extra_random_mods: /map has # additional random modifier/i,
  unique_extra_mod: /unique monsters have # additional rare modifier/i,
  experience: /^#% increased experience gain$/i,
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
  safe_strongbox: /contains an additional strongbox|map contains # additional strongboxes/i,
};

const TABLET_TYPE_RE = /Tablet|碑牌|石板/;
const MAP_CANDIDATE_RE = /\b(map|area|tablet|ritual|abyss|delirium|expedition|boss|beacon)\b/i;

function metaSchemaErr(label: string, detail: string): AppError {
  return new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Schema mismatch in ${label}: ${detail}`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
    },
  );
}

const EXCLUDED_DEFAULT_LEAGUE_RE =
  /(?:\b(?:standard|hardcore|hc|ssf|ruthless)\b|solo\s+self[- ]found|標準模式|标准模式|專家|专家|永久|孤狼|独狼|自力|無情|无情)/iu;

export function isExcludedDefaultTradeLeague(id: string, text?: string | undefined): boolean {
  const combined = text !== undefined && text.length > 0 ? `${id} ${text}` : id;
  return EXCLUDED_DEFAULT_LEAGUE_RE.test(combined);
}

export function selectDefaultTradeLeague(raw: unknown, label = "leagues.json"): Result<string> {
  if (!isRecord(raw) || !isUnknownArray(raw.result)) {
    return err(metaSchemaErr(label, "expected object with 'result' array"));
  }
  for (const entry of raw.result) {
    if (!isRecord(entry)) {
      continue;
    }
    const id = readOptionalString(entry, "id")?.trim() ?? "";
    if (id.length === 0) {
      continue;
    }
    const text = readOptionalString(entry, "text")?.trim();
    if (!isExcludedDefaultTradeLeague(id, text)) {
      return ok(id);
    }
  }
  return ok("Standard");
}

function parseLeague(raw: unknown, label: string): Result<string> {
  return selectDefaultTradeLeague(raw, label);
}

interface ExtractedTabletItems {
  readonly normals: readonly string[];
  readonly uniques: ReadonlyArray<readonly [string, string]>;
}

function extractTabletItems(raw: unknown, label: string): Result<ExtractedTabletItems> {
  if (!isRecord(raw) || !isUnknownArray(raw.result)) {
    return err(metaSchemaErr(label, "expected object with 'result' array"));
  }
  const normals: string[] = [];
  const uniques: Array<readonly [string, string]> = [];

  for (const group of raw.result) {
    if (!isRecord(group) || !isUnknownArray(group.entries)) {
      return err(metaSchemaErr(label, "item group must contain 'entries' array"));
    }
    for (const entry of group.entries) {
      if (!isRecord(entry)) {
        continue;
      }
      const itemType = readOptionalString(entry, "type") ?? "";
      if (!TABLET_TYPE_RE.test(itemType)) {
        continue;
      }
      const flags = entry.flags;
      const isUnique = isRecord(flags) && readOptionalBoolean(flags, "unique") === true;
      if (isUnique) {
        uniques.push([readOptionalString(entry, "name") ?? "", itemType]);
      } else {
        normals.push(itemType);
      }
    }
  }
  return ok({ normals, uniques });
}

interface ParsedItemsMapping {
  readonly normalBases: readonly string[];
  readonly canonicalToLocal: ReadonlyMap<string, string>;
  readonly uniqueToLocal: ReadonlyMap<string, readonly [string, string]>;
}

function buildItemsMapping(
  local: ExtractedTabletItems,
  intl: ExtractedTabletItems,
): ParsedItemsMapping {
  const canonicalToLocal = new Map<string, string>();
  for (const [canonical, hints] of Object.entries(TABLET_BASE_LOCALIZATION_HINTS)) {
    for (const hint of hints) {
      if (local.normals.includes(hint)) {
        canonicalToLocal.set(canonical, hint);
        break;
      }
    }
  }
  if (local.normals.length === intl.normals.length) {
    for (let i = 0; i < intl.normals.length; i += 1) {
      const enBase = intl.normals[i];
      const locBase = local.normals[i];
      if (enBase !== undefined && locBase !== undefined && !canonicalToLocal.has(enBase)) {
        canonicalToLocal.set(enBase, locBase);
      }
    }
  }

  const uniqueToLocal = new Map<string, readonly [string, string]>();
  if (local.uniques.length === intl.uniques.length) {
    for (let i = 0; i < intl.uniques.length; i += 1) {
      const enU = intl.uniques[i];
      const locU = local.uniques[i];
      if (enU !== undefined && locU !== undefined) {
        uniqueToLocal.set(enU[0], locU);
      }
    }
  } else {
    for (const locU of local.uniques) {
      uniqueToLocal.set(locU[0], locU);
    }
  }

  return {
    normalBases: local.normals,
    canonicalToLocal,
    uniqueToLocal,
  };
}

interface ParsedStatsDoc {
  readonly explicitById: ReadonlyMap<string, string>;
  readonly explicitEntries: readonly StatEntry[];
  readonly hasPseudoUses: boolean;
}

function parseStatsDoc(raw: unknown, label: string): Result<ParsedStatsDoc> {
  if (!isRecord(raw) || !isUnknownArray(raw.result)) {
    return err(metaSchemaErr(label, "expected object with 'result' array"));
  }

  const explicitById = new Map<string, string>();
  const explicitEntries: StatEntry[] = [];
  let hasPseudoUses = false;

  for (const group of raw.result) {
    if (!isRecord(group) || !isUnknownArray(group.entries)) {
      return err(metaSchemaErr(label, "stat group must contain 'entries' array"));
    }
    const gid = readOptionalString(group, "id") ?? "";
    for (const entry of group.entries) {
      if (!isRecord(entry)) {
        continue;
      }
      const sid = readOptionalString(entry, "id") ?? "";
      const text = readOptionalString(entry, "text") ?? "";
      const stype = readOptionalString(entry, "type") ?? gid;
      if (gid === "pseudo" && sid === PSEUDO_USES_REMAINING_ID) {
        hasPseudoUses = true;
      } else if (gid === "explicit" && sid.length > 0) {
        if (!explicitById.has(sid)) {
          explicitById.set(sid, text);
        }
        explicitEntries.push({ id: sid, text, type: stype });
      }
    }
  }

  return ok({ explicitById, explicitEntries, hasPseudoUses });
}

export interface ResolvedRealmMetaPair {
  readonly targetMeta: RealmMeta;
  readonly intlMeta: RealmMeta;
}

export function resolveRealmMetaBundle(
  realm: Realm,
  targetDocs: RawTrade2RealmDocs,
  intlDocs: RawTrade2RealmDocs = targetDocs,
): Result<ResolvedRealmMetaPair> {
  const intlLeagueRes = parseLeague(intlDocs.leagues, "intl_leagues.json");
  if (!intlLeagueRes.ok) {
    return intlLeagueRes;
  }
  const intlItemsRes = extractTabletItems(intlDocs.items, "intl_items.json");
  if (!intlItemsRes.ok) {
    return intlItemsRes;
  }
  const intlStatsRes = parseStatsDoc(intlDocs.stats, "intl_stats.json");
  if (!intlStatsRes.ok) {
    return intlStatsRes;
  }

  const intlMapping = buildItemsMapping(intlItemsRes.value, intlItemsRes.value);
  const intlMeta: RealmMeta = {
    realm: "intl",
    league: intlLeagueRes.value,
    normalBases: intlMapping.normalBases,
    canonicalToLocal: intlMapping.canonicalToLocal,
    uniqueToLocal: intlMapping.uniqueToLocal,
    explicitById: intlStatsRes.value.explicitById,
    explicitEntries: intlStatsRes.value.explicitEntries,
    hasPseudoUses: intlStatsRes.value.hasPseudoUses,
  };

  if (realm === "intl") {
    return ok({ targetMeta: intlMeta, intlMeta });
  }

  const locLeagueRes = parseLeague(targetDocs.leagues, `${realm}_leagues.json`);
  if (!locLeagueRes.ok) {
    return locLeagueRes;
  }
  const locItemsRes = extractTabletItems(targetDocs.items, `${realm}_items.json`);
  if (!locItemsRes.ok) {
    return locItemsRes;
  }
  const locStatsRes = parseStatsDoc(targetDocs.stats, `${realm}_stats.json`);
  if (!locStatsRes.ok) {
    return locStatsRes;
  }

  const locMapping = buildItemsMapping(locItemsRes.value, intlItemsRes.value);
  const targetMeta: RealmMeta = {
    realm,
    league: locLeagueRes.value,
    normalBases: locMapping.normalBases,
    canonicalToLocal: locMapping.canonicalToLocal,
    uniqueToLocal: locMapping.uniqueToLocal,
    explicitById: locStatsRes.value.explicitById,
    explicitEntries: locStatsRes.value.explicitEntries,
    hasPseudoUses: locStatsRes.value.hasPseudoUses,
  };

  return ok({ targetMeta, intlMeta });
}

export function resolveSemanticIntent(
  intent: string,
  targetMeta: RealmMeta,
  intlMeta: RealmMeta,
): ResolvedStat | null {
  const pattern = TABLET_SEMANTIC_INTENTS[intent];
  if (pattern === undefined) {
    return null;
  }
  const seen = new Set<string>();
  for (const entry of intlMeta.explicitEntries) {
    if (seen.has(entry.id)) {
      continue;
    }
    if (pattern.test(entry.text)) {
      seen.add(entry.id);
      const localText = targetMeta.explicitById.get(entry.id) ?? entry.text;
      return { intent, id: entry.id, text: localText };
    }
  }
  return null;
}

export function candidateMapStats(
  targetMeta: RealmMeta,
  intlMeta: RealmMeta,
  limit = 10,
): readonly CandidateStat[] {
  const out: CandidateStat[] = [];
  const seen = new Set<string>();
  const cappedLimit = Math.max(0, Math.min(10, Math.floor(limit)));
  if (cappedLimit === 0) {
    return out;
  }
  for (const entry of intlMeta.explicitEntries) {
    if (seen.has(entry.id)) {
      continue;
    }
    if (MAP_CANDIDATE_RE.test(entry.text)) {
      seen.add(entry.id);
      out.push({
        id: entry.id,
        text: targetMeta.explicitById.get(entry.id) ?? entry.text,
      });
      if (out.length >= cappedLimit) {
        break;
      }
    }
  }
  return out;
}
