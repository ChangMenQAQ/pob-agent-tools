// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
import { encodeTrade2SearchUrl, makeSecurableStatus, type Realm } from "../shared/guards.js";
import { canonicalUniqueName } from "./plan.js";
import {
  type CnL1DegradedNotice,
  ONE_USE_TABLET_UNIQUES,
  type OpenSlots,
  type ParsedTabletMod,
  PSEUDO_USES_REMAINING_ID,
  type RealmMeta,
  type ReverseRollAudit,
  type SecurableTabletQueryBody,
  type SecurableTabletQueryPayload,
  TABLET_BASE_LOCALIZATION_HINTS,
  TABLET_R10_DISCLOSURE,
  TABLET_UNIQUE_BASE_MAP,
  type TabletInspectResult,
  type TabletVerdict,
} from "./types.js";

const PREFIX_PATTERNS: readonly RegExp[] = [
  /increased effectiveness|怪物的效用|怪物的效能/i,
  /increased rarity of items|物品稀有度|物品的稀有度/i,
  /increased pack size|怪物群大小|怪物群规模/i,
  /increased magic monsters|魔法怪物/i,
  /increased number of rare monsters|稀有怪物數量|稀有怪物数量/i,
  /increased gold found|金幣的掉落量|金币数量提高/i,
  /increased experience gain|經驗獲得|经验值提高/i,
  /additional rare chest|額外稀有箱子|额外.*稀有箱子/i,
];

const HIGH_VALUE_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["effectiveness", /monsters have \d+% increased effectiveness|怪物的效用|怪物的效能/i],
  ["random_mods", /additional random modifier|額外.*詞綴|额外的随机词缀/i],
  ["pack_size", /increased pack size|怪物群大小|怪物群规模/i],
  ["wombgifts", /wombgift|胎贈|孕育赠礼/i],
  ["hiveblood", /hiveblood|巢裔之血|虫巢之血/i],
  ["ritual_reroll", /reroll.*favour|重骰恩|重置恩典/i],
  ["ritual_omen", /omen|徵兆|预兆/i],
  ["abyss_extra", /additional abyss|額外.*深淵|额外.*深渊|desecrat|褻瀆|渎灵/i],
  ["delirium_core", /pauses the delirium|simulacrum splinter|幻像斷片|拟像裂片/i],
  ["expedition_core", /duplicate runic|logbook|verisium|維里西姆|维金/i],
  ["boss_core", /dropped by map bosses|地圖頭目掉落|地图首领掉落/i],
  ["temple_core", /additional crystal|vaal beacon|瓦爾烽塔|瓦尔灯塔/i],
  ["experience", /increased experience gain|經驗獲得|经验值提高/i],
];

const RARITY_MAP: Readonly<Record<string, string>> = {
  normal: "Normal",
  magic: "Magic",
  rare: "Rare",
  unique: "Unique",
  普通: "Normal",
  魔法: "Magic",
  稀有: "Rare",
  傳奇: "Unique",
  传奇: "Unique",
};

export function detectTabletRealm(text: string): Realm {
  for (const tok of ["石板", "稀 有 度", "剩余次数", "物品类别"]) {
    if (text.includes(tok)) {
      return "cn";
    }
  }
  for (const tok of ["碑牌", "稀有度", "剩餘", "物品種類"]) {
    if (text.includes(tok)) {
      return "tw";
    }
  }
  return "intl";
}

function matchCanonicalBase(headerLines: readonly string[]): readonly [string, string] {
  const joined = headerLines.join("\n");
  const legacy =
    /\b(Irradiated|Breach|Ritual|Delirium|Expedition|Abyss|Overseer|Temple)\s+Precursor\s+Tablet\b/i.exec(
      joined,
    );
  if (legacy !== null && legacy[1] !== undefined) {
    const kind = legacy[1].charAt(0).toUpperCase() + legacy[1].slice(1).toLowerCase();
    return [legacy[0], `${kind} Tablet`];
  }

  const lowered = joined.toLowerCase();
  for (const [canonical, hints] of Object.entries(TABLET_BASE_LOCALIZATION_HINTS)) {
    for (const hint of hints) {
      if (lowered.includes(hint.toLowerCase())) {
        return [hint, canonical];
      }
    }
  }

  const rawBase = headerLines[headerLines.length - 1] ?? "Unknown Tablet";
  return [rawBase, rawBase];
}

const USES_REMAINING_EN_SUFFIX_RE = /uses?\s+remaining/gi;
const USES_REMAINING_ZH_PATTERNS: readonly RegExp[] = [
  /剩餘\s*(\d+)\s*次使用/,
  /剩余次数[：:]\s*(\d+)/,
  /使用剩余\s*(\d+)\s*次/,
];
const REDUCED_PACK_SIZE_SUFFIX_RE = /%\s*reduced\s+pack\s+size/gi;
const REDUCED_DELIRIOUSNESS_SUFFIX_RE = /%\s*reduced\s+deliriousness/gi;
const INCREASED_TRIBUTE_SUFFIX_RE = /%\s*increased\s+tribute/gi;
const LINE_BREAK_RE = /[\r\n\u2028\u2029]/;

function matchIntBeforeWhitespaceAndSuffix(text: string, suffixRe: RegExp): number | null {
  for (const m of text.matchAll(suffixRe)) {
    let end = m.index;
    const beforeWs = end;
    while (end > 0 && /\s/.test(text.charAt(end - 1))) {
      end -= 1;
    }
    if (end === beforeWs) {
      continue;
    }
    let start = end;
    while (start > 0) {
      const code = text.charCodeAt(start - 1);
      if (code >= 48 && code <= 57) {
        start -= 1;
      } else {
        break;
      }
    }
    if (start < end) {
      return Number.parseInt(text.slice(start, end), 10);
    }
  }
  return null;
}

function matchIntBeforePercentSuffix(
  text: string,
  suffixRe: RegExp,
  allowSignedParen: boolean,
): number | null {
  for (const m of text.matchAll(suffixRe)) {
    let end = m.index;
    if (allowSignedParen && end > 0 && text.charCodeAt(end - 1) === 41) {
      end -= 1;
    }
    let start = end;
    while (start > 0) {
      const code = text.charCodeAt(start - 1);
      if (code >= 48 && code <= 57) {
        start -= 1;
      } else {
        break;
      }
    }
    if (start === end) {
      continue;
    }
    if (allowSignedParen && start > 0 && text.charCodeAt(start - 1) === 45) {
      start -= 1;
    }
    return Number.parseInt(text.slice(start, end), 10);
  }
  return null;
}

function parseRarityHeaderLine(ln: string): string | null {
  const asciiColon = ln.indexOf(":");
  const fullColon = ln.indexOf("：");
  const sep =
    asciiColon >= 0 && fullColon >= 0
      ? Math.min(asciiColon, fullColon)
      : Math.max(asciiColon, fullColon);
  if (sep <= 0) {
    return null;
  }
  const rawKey = ln.slice(0, sep).trim();
  const isRarityKey =
    rawKey.toLowerCase() === "rarity" ||
    rawKey === "稀有度" ||
    rawKey.replace(/\s+/g, "") === "稀有度";
  if (!isRarityKey) {
    return null;
  }
  const val = ln.slice(sep + 1).trim();
  if (val.length === 0 || LINE_BREAK_RE.test(val)) {
    return null;
  }
  return val;
}

function parseUsesRemaining(text: string): number {
  const enVal = matchIntBeforeWhitespaceAndSuffix(text, USES_REMAINING_EN_SUFFIX_RE);
  if (enVal !== null) {
    return enVal;
  }
  for (const pat of USES_REMAINING_ZH_PATTERNS) {
    const m = pat.exec(text);
    if (m !== null && m[1] !== undefined) {
      return Number.parseInt(m[1], 10);
    }
  }
  return 10;
}

export function auditReverseRoll(
  uniqueName: string | null,
  modLines: readonly string[],
): ReverseRollAudit | null {
  if (uniqueName === null) {
    return null;
  }
  const joined = modLines.join("\n");

  if (uniqueName === "Wraeclast Besieged") {
    const val = matchIntBeforePercentSuffix(joined, REDUCED_PACK_SIZE_SUFFIX_RE, true);
    if (val !== null) {
      const assessment =
        val <= -5 ? "TOP_ROLL_GOOD" : val < 0 ? "GOOD" : val === 0 ? "NEUTRAL" : "WORSE_ROLL";
      return {
        applies: true,
        uniqueName,
        stat: "reduced Pack Size",
        value: val,
        direction: "lower_is_better",
        assessment,
        note: "Negative reduced Pack Size increases effective monster Pack Size.",
      };
    }
  }

  if (uniqueName === "Clear Skies") {
    const val = matchIntBeforePercentSuffix(joined, REDUCED_DELIRIOUSNESS_SUFFIX_RE, true);
    if (val !== null) {
      const assessment =
        val >= 5 ? "SAFER_TOP_ROLL" : val > 0 ? "SAFER" : val === 0 ? "NEUTRAL" : "RISKIER_ROLL";
      return {
        applies: true,
        uniqueName,
        stat: "reduced Deliriousness",
        value: val,
        direction: "higher_is_safer",
        assessment,
        note: "Positive reduced Deliriousness lowers incoming Delirium difficulty.",
      };
    }
  }

  if (uniqueName === "Freedom of Faith") {
    const val = matchIntBeforePercentSuffix(joined, INCREASED_TRIBUTE_SUFFIX_RE, false);
    if (val !== null) {
      const assessment =
        val <= 11
          ? "TOP_ROLL_BETTER"
          : val <= 12
            ? "BETTER"
            : val >= 14
              ? "WORSE_ROLL"
              : "MID_ROLL";
      return {
        applies: true,
        uniqueName,
        stat: "increased Tribute cost",
        value: val,
        direction: "lower_is_better",
        assessment,
        note: "Lower Tribute cost increase preserves Ritual purchasing power.",
      };
    }
  }

  return null;
}

function extractExplicitLines(sections: readonly string[]): readonly string[] {
  const explicitLines: string[] = [];
  for (let i = 1; i < sections.length; i += 1) {
    const sec = sections[i];
    if (sec === undefined) {
      continue;
    }
    const lines = sec
      .split(/\r?\n/)
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0);
    if (lines.length === 0) {
      continue;
    }
    if (lines.every((ln) => /^(?:Item Level|物品等級|物品等级)\s*[:：]/i.test(ln))) {
      continue;
    }
    if (lines.every((ln) => /^(?:Corrupted|已汙染|已污染|已腐化)$/i.test(ln))) {
      continue;
    }
    if (lines.some((ln) => ln.toLowerCase().includes("(implicit)"))) {
      continue;
    }
    if (lines.every((ln) => /uses?\s+remaining|剩餘\d+次使用|剩余次数|使用剩余/i.test(ln))) {
      continue;
    }
    explicitLines.push(...lines);
  }
  return explicitLines;
}

export function buildCnL1DegradedNotice(
  tradeUrl: string,
  httpStatus: number | null,
  errorCode?: number | null,
): CnL1DegradedNotice {
  if (httpStatus === 401 || httpStatus === 403 || errorCode === 8) {
    return {
      tier: "L0",
      authFallback: true,
      httpStatus: httpStatus ?? 401,
      degradedReason: "cn_session_expired",
      tradeUrl,
      note: "CN Trade2 session rejected (401/403/code=8); degraded cleanly to securable L0 short-link.",
    };
  }
  if (httpStatus === null) {
    return {
      tier: "L0",
      authFallback: false,
      httpStatus: null,
      degradedReason: "offline",
      tradeUrl,
      note: "L0 zero-quota securable short-link generated.",
    };
  }
  return {
    tier: "L0",
    authFallback: false,
    httpStatus,
    degradedReason: "http_error",
    tradeUrl,
    note: `CN Trade2 HTTP ${httpStatus}; degraded cleanly to securable L0 short-link.`,
  };
}

export interface InspectTabletOptions {
  readonly text: string;
  readonly targetMeta: RealmMeta;
  readonly realm?: Realm | undefined;
}

export function inspectTablet(opts: InspectTabletOptions): TabletInspectResult {
  const effectiveRealm = opts.realm ?? detectTabletRealm(opts.text);

  const rawSections = opts.text
    .trim()
    .split(/-{4,}/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const firstSection = rawSections[0] ?? "";
  const headerLines = firstSection
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);

  let rarity = "Normal";
  const nameLines: string[] = [];
  for (const ln of headerLines) {
    const rawRar = parseRarityHeaderLine(ln);
    if (rawRar !== null) {
      rarity = ownValue(RARITY_MAP, rawRar.toLowerCase()) ?? rawRar;
      continue;
    }
    if (/^(?:Item Class|物品種類|物品類別|物品类别)\s*[:：]/i.test(ln)) {
      continue;
    }
    nameLines.push(ln);
  }

  let [baseType, canonicalBase] = matchCanonicalBase(nameLines);
  let uniqueName: string | null = null;
  if (rarity === "Unique" && nameLines[0] !== undefined) {
    uniqueName = canonicalUniqueName(nameLines[0]);
    const mappedBase =
      uniqueName !== null ? ownValue(TABLET_UNIQUE_BASE_MAP, uniqueName) : undefined;
    if (mappedBase !== undefined) {
      canonicalBase = mappedBase;
    }
  }

  const usesRemaining = parseUsesRemaining(opts.text);
  const maxUses: 1 | 10 = uniqueName !== null && ONE_USE_TABLET_UNIQUES.has(uniqueName) ? 1 : 10;
  const corrupted = /^(?:Corrupted|已汙染|已污染|已腐化)$/im.test(opts.text);
  const explicitLines = extractExplicitLines(rawSections);

  const mods: ParsedTabletMod[] = [];
  let prefixCount = 0;
  let suffixCount = 0;
  const hvTags = new Set<string>();

  for (const ln of explicitLines) {
    let tag: string | null = null;
    for (const [hvName, hvPat] of HIGH_VALUE_PATTERNS) {
      if (hvPat.test(ln)) {
        tag = hvName;
        hvTags.add(hvName);
        break;
      }
    }
    let slot: "prefix" | "suffix" | "unique";
    if (rarity === "Unique") {
      slot = "unique";
    } else if (PREFIX_PATTERNS.some((p) => p.test(ln))) {
      slot = "prefix";
      prefixCount += 1;
    } else {
      slot = "suffix";
      suffixCount += 1;
    }
    mods.push({ text: ln, slot, highValue: tag !== null, tag });
  }

  const maxPrefix = rarity === "Magic" ? 1 : rarity === "Rare" ? 2 : 0;
  const maxSuffix = rarity === "Magic" ? 1 : rarity === "Rare" ? 2 : 0;
  const openPrefix = Math.max(0, maxPrefix - prefixCount);
  const openSuffix = Math.max(0, maxSuffix - suffixCount);
  const openSlots: OpenSlots = {
    maxPrefix,
    maxSuffix,
    openPrefix,
    openSuffix,
    summary: `${maxPrefix}P+${maxSuffix}S`,
  };

  const synergyTags: string[] = [];
  if (hvTags.has("effectiveness") && hvTags.has("random_mods")) {
    synergyTags.push("effectiveness_plus_random_mods");
  }
  if (hvTags.size >= 2) {
    synergyTags.push("double_core_synergy");
  }
  if (
    uniqueName === "Unforeseen Consequences" ||
    explicitLines.some((ln) => ln.toLowerCase().includes("overrun by the abyssal"))
  ) {
    synergyTags.push("high_risk_abyss_amplifier");
  }
  if (uniqueName === "Cruel Hegemony" || uniqueName === "Season of the Hunt") {
    synergyTags.push("high_risk_boss_amplifier");
  }

  const reverseRollAudit = auditReverseRoll(uniqueName, explicitLines);

  let verdict: TabletVerdict;
  if (
    rarity === "Unique" ||
    synergyTags.includes("effectiveness_plus_random_mods") ||
    synergyTags.includes("double_core_synergy")
  ) {
    verdict = "KEEP_OR_SELL";
  } else if (
    (rarity === "Magic" || rarity === "Rare") &&
    (openPrefix > 0 || openSuffix > 0) &&
    hvTags.size >= 1 &&
    !corrupted
  ) {
    verdict = "UPGRADE_CANDIDATE";
  } else if (corrupted) {
    verdict = "RUN_TO_DRAIN";
  } else if (rarity === "Normal") {
    verdict = usesRemaining >= 8 ? "UPGRADE_CANDIDATE" : "LOW_VALUE";
  } else if (usesRemaining <= 5) {
    verdict = "LOW_VALUE";
  } else {
    verdict = "RUN_TO_DRAIN";
  }

  const localBase = opts.targetMeta.canonicalToLocal.get(canonicalBase) ?? baseType;
  let queryName: string | undefined;
  if (uniqueName !== null) {
    const locU = opts.targetMeta.uniqueToLocal.get(uniqueName);
    queryName = locU !== undefined ? locU[0] : uniqueName;
  }

  const queryObj: SecurableTabletQueryBody = {
    status: makeSecurableStatus(),
    type: localBase,
    ...(queryName !== undefined ? { name: queryName } : {}),
    stats: [
      {
        type: "and",
        filters: [{ id: PSEUDO_USES_REMAINING_ID, value: { min: usesRemaining } }],
      },
    ],
    filters: { type_filters: { filters: { category: { option: "map.tablet" } } } },
  };
  const payload: SecurableTabletQueryPayload = {
    query: queryObj,
    sort: { price: "asc" },
  };
  const tradeUrl = encodeTrade2SearchUrl(effectiveRealm, opts.targetMeta.league, {
    query: payload.query,
    sort: payload.sort,
  });

  return {
    ok: true,
    game: "poe2",
    realm: effectiveRealm,
    baseType,
    canonicalBase,
    rarity,
    uniqueName,
    usesRemaining,
    maxUses,
    corrupted,
    cannotUseStandardVaalOrb: true,
    prefixCount,
    suffixCount,
    openSlots,
    mods,
    synergyTags,
    reverseRollAudit,
    verdict,
    weightDisclosure: TABLET_R10_DISCLOSURE,
    queryPayload: payload,
    tradeUrl,
  };
}
