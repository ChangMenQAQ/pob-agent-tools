// SPDX-License-Identifier: GPL-3.0-only
import {
  parseWithSchema,
  type RelicBaseDictEntry,
  type TabletBaseDictEntry,
  type TabletUniqueDictEntry,
  type TriRealmTabletRelicDict,
  TriRealmTabletRelicDictSchema,
} from "../schemas.js";
import type { Trade2Realm } from "../types.js";

const RAW_TABLET_BASES: readonly TabletBaseDictEntry[] = [
  {
    canonicalEn: "Irradiated Tablet",
    slug: "Irradiated_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_4041853756",
    baseUsesMax: 10,
    realmNames: {
      intl: "Irradiated Tablet",
      tw: "輻照碑牌",
      cn: "能量辐照石板",
    },
    legacyAliases: ["Irradiated Precursor Tablet", "Precursor Tablet"],
  },
  {
    canonicalEn: "Breach Tablet",
    slug: "Breach_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_2219129443",
    baseUsesMax: 10,
    realmNames: {
      intl: "Breach Tablet",
      tw: "裂痕碑牌",
      cn: "裂隙石板",
    },
    legacyAliases: ["Breach Precursor Tablet"],
  },
  {
    canonicalEn: "Ritual Tablet",
    slug: "Ritual_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_3166002380",
    baseUsesMax: 10,
    realmNames: {
      intl: "Ritual Tablet",
      tw: "祭祀碑牌",
      cn: "驱灵仪式石板",
    },
    legacyAliases: ["Ritual Precursor Tablet", "祭祀石板"],
  },
  {
    canonicalEn: "Delirium Tablet",
    slug: "Delirium_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_3879011313",
    baseUsesMax: 10,
    realmNames: {
      intl: "Delirium Tablet",
      tw: "譫妄碑牌",
      cn: "惊悸迷雾石板",
    },
    legacyAliases: ["Delirium Precursor Tablet", "谵妄石板"],
  },
  {
    canonicalEn: "Expedition Tablet",
    slug: "Expedition_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_1714888636",
    baseUsesMax: 10,
    realmNames: {
      intl: "Expedition Tablet",
      tw: "探險碑牌",
      cn: "先祖秘藏石板",
    },
    legacyAliases: ["Expedition Precursor Tablet", "探险石板"],
  },
  {
    canonicalEn: "Abyss Tablet",
    slug: "Abyss_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_2369421690",
    baseUsesMax: 10,
    realmNames: {
      intl: "Abyss Tablet",
      tw: "深淵碑牌",
      cn: "深渊石板",
    },
    legacyAliases: ["Abyss Precursor Tablet"],
  },
  {
    canonicalEn: "Overseer Tablet",
    slug: "Overseer_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_3376302538",
    baseUsesMax: 10,
    realmNames: {
      intl: "Overseer Tablet",
      tw: "總督碑牌",
      cn: "霸主石板",
    },
    legacyAliases: ["Overseer Precursor Tablet", "总督石板"],
  },
  {
    canonicalEn: "Temple Tablet",
    slug: "Temple_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_3035440454",
    baseUsesMax: 10,
    realmNames: {
      intl: "Temple Tablet",
      tw: "神廟碑牌",
      cn: "神庙石板",
    },
    legacyAliases: ["Temple Precursor Tablet"],
  },
] as const;

const RAW_TABLET_UNIQUES: readonly TabletUniqueDictEntry[] = [
  {
    canonicalEn: "Clear Skies",
    canonicalBase: "Delirium Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: true,
    realmNames: { intl: "Clear Skies", tw: "蒼空", cn: "万里晴空" },
    riskNote: "(-10 to 10)% reduced Deliriousness: positive values lower delirium risk.",
  },
  {
    canonicalEn: "Cruel Hegemony",
    canonicalBase: "Overseer Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: false,
    realmNames: { intl: "Cruel Hegemony", tw: "殘暴霸權", cn: "残酷霸权" },
    riskNote: "Map Boss gains +1 additional modifier; high one-shot risk amplifier.",
  },
  {
    canonicalEn: "Season of the Hunt",
    canonicalBase: "Overseer Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: false,
    realmNames: { intl: "Season of the Hunt", tw: "狩獵季節", cn: "狩猎时节" },
    riskNote: "Map Boss possessed by Azmeri spirit; high lethality amplifier.",
  },
  {
    canonicalEn: "Forgotten By Time",
    canonicalBase: "Expedition Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: false,
    realmNames: { intl: "Forgotten By Time", tw: "時間之遺", cn: "时光的埋没" },
    riskNote: "Duplicates Runic Monsters in Expedition encounters.",
  },
  {
    canonicalEn: "Freedom of Faith",
    canonicalBase: "Ritual Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: true,
    realmNames: { intl: "Freedom of Faith", tw: "信仰的自由", cn: "信念的自由" },
    riskNote: "(10 to 15)% increased Tribute cost: lower roll is strictly better.",
  },
  {
    canonicalEn: "Wraeclast Besieged",
    canonicalBase: "Breach Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: true,
    realmNames: { intl: "Wraeclast Besieged", tw: "被圍攻的瓦爾克拉斯", cn: "围困瓦尔克拉斯" },
    riskNote: "(-10 to 20)% reduced Pack Size: negative roll increases pack size.",
  },
  {
    canonicalEn: "Mastered Domain",
    canonicalBase: "Irradiated Tablet",
    usesMax: 1,
    isOneUseFullCharge: true,
    minUsesTradeFilter: 1,
    reverseBetterRoll: false,
    realmNames: { intl: "Mastered Domain", tw: "主宰領地", cn: "疆域主宰" },
    riskNote: "Native 1-use full-charge unique; NEVER lock uses >= 10 in Trade2.",
  },
  {
    canonicalEn: "The Grand Project",
    canonicalBase: "Irradiated Tablet",
    usesMax: 1,
    isOneUseFullCharge: true,
    minUsesTradeFilter: 1,
    reverseBetterRoll: false,
    realmNames: { intl: "The Grand Project", tw: "偉大計劃", cn: "宏伟计划" },
    riskNote: "Tower-only native 1-use full-charge unique; NEVER lock uses >= 10 in Trade2.",
  },
  {
    canonicalEn: "Visions of Paradise",
    canonicalBase: "Irradiated Tablet",
    usesMax: 1,
    isOneUseFullCharge: true,
    minUsesTradeFilter: 1,
    reverseBetterRoll: false,
    realmNames: { intl: "Visions of Paradise", tw: "天堂異象", cn: "乐园幻象" },
    riskNote: "Native 1-use full-charge unique; NEVER lock uses >= 10 in Trade2.",
  },
  {
    canonicalEn: "Unforeseen Consequences",
    canonicalBase: "Abyss Tablet",
    usesMax: 1,
    isOneUseFullCharge: true,
    minUsesTradeFilter: 1,
    reverseBetterRoll: false,
    realmNames: { intl: "Unforeseen Consequences", tw: "始料未及的後果", cn: "无常因果" },
    riskNote: "Adds 14-18 Abysses; native 1-use full-charge unique; NEVER lock uses >= 10.",
  },
] as const;

const RAW_RELIC_BASES: readonly RelicBaseDictEntry[] = [
  {
    canonicalEn: "Urn Relic",
    slug: "Urn_Relic",
    itemClassId: "sanctum.relic",
    width: 1,
    height: 2,
    sizeCategory: "small",
    realmNames: { intl: "Urn Relic", tw: "古甕聖物", cn: "壶瓮遗物" },
    aliases: ["古瓮圣物", "壶瓮圣物", "甕聖物"],
  },
  {
    canonicalEn: "Seal Relic",
    slug: "Seal_Relic",
    itemClassId: "sanctum.relic",
    width: 2,
    height: 1,
    sizeCategory: "small",
    realmNames: { intl: "Seal Relic", tw: "草紙聖物", cn: "封印遗物" },
    aliases: ["草纸圣物", "封印圣物", "封印聖物"],
  },
  {
    canonicalEn: "Amphora Relic",
    slug: "Amphora_Relic",
    itemClassId: "sanctum.relic",
    width: 1,
    height: 3,
    sizeCategory: "medium",
    realmNames: { intl: "Amphora Relic", tw: "陶罐聖物", cn: "土罐遗物" },
    aliases: ["陶罐圣物", "土罐圣物", "双耳瓶圣物", "雙耳瓶聖物"],
  },
  {
    canonicalEn: "Tapestry Relic",
    slug: "Tapestry_Relic",
    itemClassId: "sanctum.relic",
    width: 3,
    height: 1,
    sizeCategory: "medium",
    realmNames: { intl: "Tapestry Relic", tw: "聖經聖物", cn: "挂毯遗物" },
    aliases: ["圣经圣物", "挂毯圣物", "掛毯聖物"],
  },
  {
    canonicalEn: "Coffer Relic",
    slug: "Coffer_Relic",
    itemClassId: "sanctum.relic",
    width: 2,
    height: 2,
    sizeCategory: "large",
    realmNames: { intl: "Coffer Relic", tw: "寶箱聖物", cn: "匣柜遗物" },
    aliases: ["宝箱圣物", "宝匣圣物", "匣柜圣物"],
  },
  {
    canonicalEn: "Vase Relic",
    slug: "Vase_Relic",
    itemClassId: "sanctum.relic",
    width: 1,
    height: 4,
    sizeCategory: "large",
    realmNames: { intl: "Vase Relic", tw: "器皿聖物", cn: "花瓶遗物" },
    aliases: ["器皿圣物", "花瓶圣物", "花瓶聖物"],
  },
  {
    canonicalEn: "Incense Relic",
    slug: "Incense_Relic",
    itemClassId: "sanctum.relic",
    width: 4,
    height: 1,
    sizeCategory: "large",
    realmNames: { intl: "Incense Relic", tw: "香爐聖物", cn: "熏香遗物" },
    aliases: ["香炉圣物", "熏香圣物", "香炉遗物"],
  },
] as const;

export function buildTriRealmTabletRelicDict(): TriRealmTabletRelicDict {
  const oneUseUniqueNames = RAW_TABLET_UNIQUES.filter((u) => u.isOneUseFullCharge).map(
    (u) => u.canonicalEn,
  );
  return parseWithSchema(
    TriRealmTabletRelicDictSchema,
    {
      schemaVersion: "1.0.0",
      usesPseudoStat: "pseudo.pseudo_number_of_uses_remaining",
      usesLabels: {
        intl: "# uses remaining (Tablets)",
        tw: "# 次剩餘使用次數（碑牌）",
        cn: "使用剩余 # 次（石板）",
      },
      buyoutStatusLock: "securable",
      tabletBases: RAW_TABLET_BASES.map((b) => ({
        ...b,
        realmNames: { ...b.realmNames },
        legacyAliases: [...b.legacyAliases],
      })),
      tabletUniques: RAW_TABLET_UNIQUES.map((u) => ({
        ...u,
        realmNames: { ...u.realmNames },
      })),
      oneUseUniqueNames,
      relicBases: RAW_RELIC_BASES.map((r) => ({
        ...r,
        realmNames: { ...r.realmNames },
        aliases: [...r.aliases],
      })),
    },
    "TriRealmTabletRelicDict",
  );
}

export const TRI_REALM_TABLET_RELIC_DICT: TriRealmTabletRelicDict = buildTriRealmTabletRelicDict();

function normalizeLookupKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export interface ResolvedTabletOrRelicBase {
  readonly kind: "tablet" | "relic";
  readonly canonicalEn: string;
  readonly slug: string;
  readonly matchedRealm: Trade2Realm | "alias";
  readonly realmNames: { readonly intl: string; readonly tw: string; readonly cn: string };
}

export function resolveTabletOrRelicBase(rawName: string): ResolvedTabletOrRelicBase | null {
  const key = normalizeLookupKey(rawName);
  if (key.length === 0) {
    return null;
  }

  for (const tablet of TRI_REALM_TABLET_RELIC_DICT.tabletBases) {
    if (normalizeLookupKey(tablet.realmNames.intl) === key) {
      return {
        kind: "tablet",
        canonicalEn: tablet.canonicalEn,
        slug: tablet.slug,
        matchedRealm: "intl",
        realmNames: tablet.realmNames,
      };
    }
    if (normalizeLookupKey(tablet.realmNames.tw) === key) {
      return {
        kind: "tablet",
        canonicalEn: tablet.canonicalEn,
        slug: tablet.slug,
        matchedRealm: "tw",
        realmNames: tablet.realmNames,
      };
    }
    if (normalizeLookupKey(tablet.realmNames.cn) === key) {
      return {
        kind: "tablet",
        canonicalEn: tablet.canonicalEn,
        slug: tablet.slug,
        matchedRealm: "cn",
        realmNames: tablet.realmNames,
      };
    }
    if (tablet.legacyAliases.some((a) => normalizeLookupKey(a) === key)) {
      return {
        kind: "tablet",
        canonicalEn: tablet.canonicalEn,
        slug: tablet.slug,
        matchedRealm: "alias",
        realmNames: tablet.realmNames,
      };
    }
  }

  for (const relic of TRI_REALM_TABLET_RELIC_DICT.relicBases) {
    if (normalizeLookupKey(relic.realmNames.intl) === key) {
      return {
        kind: "relic",
        canonicalEn: relic.canonicalEn,
        slug: relic.slug,
        matchedRealm: "intl",
        realmNames: relic.realmNames,
      };
    }
    if (normalizeLookupKey(relic.realmNames.tw) === key) {
      return {
        kind: "relic",
        canonicalEn: relic.canonicalEn,
        slug: relic.slug,
        matchedRealm: "tw",
        realmNames: relic.realmNames,
      };
    }
    if (normalizeLookupKey(relic.realmNames.cn) === key) {
      return {
        kind: "relic",
        canonicalEn: relic.canonicalEn,
        slug: relic.slug,
        matchedRealm: "cn",
        realmNames: relic.realmNames,
      };
    }
    if (relic.aliases.some((a) => normalizeLookupKey(a) === key)) {
      return {
        kind: "relic",
        canonicalEn: relic.canonicalEn,
        slug: relic.slug,
        matchedRealm: "alias",
        realmNames: relic.realmNames,
      };
    }
  }

  return null;
}

export function formatBaseForRealm(canonicalEn: string, realm: Trade2Realm): string | null {
  const resolved = resolveTabletOrRelicBase(canonicalEn);
  if (resolved === null) {
    return null;
  }
  return resolved.realmNames[realm];
}

export function resolveTabletUnique(rawName: string): TabletUniqueDictEntry | null {
  const key = normalizeLookupKey(rawName);
  if (key.length === 0) {
    return null;
  }
  for (const unique of TRI_REALM_TABLET_RELIC_DICT.tabletUniques) {
    if (
      normalizeLookupKey(unique.realmNames.intl) === key ||
      normalizeLookupKey(unique.realmNames.tw) === key ||
      normalizeLookupKey(unique.realmNames.cn) === key
    ) {
      return unique;
    }
  }
  return null;
}

export function getOneUseUniqueTablets(): readonly TabletUniqueDictEntry[] {
  return TRI_REALM_TABLET_RELIC_DICT.tabletUniques.filter((u) => u.isOneUseFullCharge);
}

export function buildZhToBaseOverlay(): Record<string, string> {
  const overlay: Record<string, string> = {};
  for (const tablet of TRI_REALM_TABLET_RELIC_DICT.tabletBases) {
    overlay[tablet.realmNames.tw] = tablet.canonicalEn;
    overlay[tablet.realmNames.cn] = tablet.canonicalEn;
    for (const alias of tablet.legacyAliases) {
      overlay[alias] = tablet.canonicalEn;
    }
  }
  for (const relic of TRI_REALM_TABLET_RELIC_DICT.relicBases) {
    overlay[relic.realmNames.tw] = relic.canonicalEn;
    overlay[relic.realmNames.cn] = relic.canonicalEn;
    for (const alias of relic.aliases) {
      overlay[alias] = relic.canonicalEn;
    }
  }
  return overlay;
}
