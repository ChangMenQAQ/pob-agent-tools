// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
import type { Realm } from "../shared/guards.js";
import { runeCount } from "./compressor.js";
import type { WaystoneBricksDoc } from "./types.js";

export interface WaystoneBrickListItem {
  readonly key: string;
  readonly statId?: string | undefined;
  readonly text: string;
  readonly intl: string;
  readonly tw: string;
  readonly cn: string;
  readonly aliases: readonly string[];
}

export interface WaystoneBrickListResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly realm: Realm;
  readonly version: string;
  readonly count: number;
  readonly bricks: readonly WaystoneBrickListItem[];
}

export const WAYSTONE_BRICK_ALIASES: Readonly<Record<string, readonly string[]>> = {
  no_regen: [
    "无法回复",
    "无回复",
    "不回复",
    "不回",
    "不能回复",
    "无法再生",
    "不能再生",
    "無法回復",
    "無法再生",
    "不回血",
    "不回蓝",
    "noregen",
    "no regen",
    "cannot regenerate",
  ],
  less_recovery: [
    "回复率",
    "回复降低",
    "恢复率",
    "恢復率",
    "更少恢复",
    "更少恢復",
    "回复速度",
    "总回复速度",
    "less recovery",
    "recovery rate",
  ],
  minus_max_res: [
    "最大抗性",
    "抗性上限",
    "减最大抗",
    "減最大抗",
    "减抗上限",
    "最大抗",
    "max res",
    "maximum resistances",
    "-max res",
  ],
  ele_pen: [
    "穿透",
    "抗性穿透",
    "元素穿透",
    "怪物穿透",
    "伤害穿透",
    "傷害穿透",
    "pen",
    "penetration",
    "ele pen",
  ],
  crit_multi: ["暴伤", "暴击伤害", "暴擊傷害", "怪物暴伤", "crit multi", "critical damage"],
  temporal_chains: ["时空锁链", "時空鎖鏈", "时空", "時空", "temp chains", "temporal chains"],
  ele_weakness: ["元素要害", "要害", "ele weakness", "elemental weakness"],
  extra_chaos: ["额外混沌", "額外混沌", "混沌伤害", "混沌傷害", "extra chaos"],
  monster_speed: [
    "攻速施速",
    "怪物速度",
    "加速",
    "攻击施法移动速度",
    "怪物加速",
    "monster speed",
    "turbo",
  ],
  burning_ground: [
    "点燃地面",
    "點燃地面",
    "燃烧地面",
    "燃燒地面",
    "火地面",
    "ignited ground",
    "burning ground",
  ],
  shocked_ground: ["感电地面", "感電地面", "电地面", "電地面", "shocked ground"],
  chilled_ground: ["冰缓地面", "冰緩地面", "冰地面", "chilled ground"],
  ailment_threshold: [
    "异常门槛",
    "异常状态门槛",
    "异常阈值",
    "异常状态阈值",
    "異常門檻",
    "異常狀態門檻",
    "ailment threshold",
  ],
  less_armour: [
    "护甲降低",
    "更少护甲",
    "更少護甲",
    "减护甲",
    "減護甲",
    "less armour",
    "less armor",
  ],
  less_evasion: ["闪避降低", "更少闪避", "更少閃避", "减闪避", "減閃避", "less evasion"],
  random_mods: ["随机词缀", "隨機詞綴", "额外词缀", "額外詞綴", "random mods", "random modifier"],
  stun_buildup: [
    "晕眩积累",
    "眩晕积累",
    "怪物晕眩积累",
    "怪物眩晕积累",
    "晕眩积蓄",
    "眩晕积蓄",
    "怪物晕眩积蓄",
    "暈眩累積",
    "怪物暈眩累積",
    "stun",
    "stun buildup",
  ],
  abyss_invulnerable: [
    "深渊",
    "深渊无伤",
    "深渊无敌",
    "深渊无伤循环",
    "深渊怪物无敌",
    "深渊怪物周期性无敌",
    "深淵",
    "深淵無敵",
    "深淵無傷",
    "abyss",
    "abyss invulnerable",
    "invulnerable",
    "invulnerability",
  ],
  monster_crit: [
    "怪物暴击",
    "怪物暴击率",
    "暴击率",
    "暴擊率",
    "怪物暴擊",
    "crit",
    "crit chance",
    "monster crit",
  ],
  armor_break: [
    "破甲",
    "碎甲",
    "粉碎护甲",
    "破坏护甲",
    "破壞護甲",
    "armour_break",
    "armour break",
    "armor break",
    "break armour",
    "break armor",
  ],
  cooldown_recovery: [
    "冷却",
    "冷却回复",
    "冷却回复率",
    "冷却恢复",
    "冷卻",
    "冷卻時間恢復率",
    "cdr",
    "cooldown",
    "cooldown recovery",
  ],
  enfeeble: ["衰弱", "衰弱诅咒", "衰弱詛咒", "enfeeble"],
  vulnerability: ["脆弱", "脆弱诅咒", "脆弱詛咒", "vulnerability"],
};

function normalizeLookupToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "_");
}

function normalizeCompactToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

/**
 * Resolve a user-supplied `--avoid` token against a `WaystoneBricksDoc`:
 * 1. Case-insensitive / separator-normalized English brick key (`MINUS_MAX_RES`, `minus-max-res`).
 * 2. Exact CN / TW / EN alias match (`WAYSTONE_BRICK_ALIASES`).
 * 3. Longest contained alias match (e.g. `怪物晕眩积累` -> `晕眩积累` -> `stun_buildup`).
 * 4. Unique localized text substring fallback across `intl` / `tw` / `cn`.
 */
export function resolveWaystoneBrickKey(
  rawToken: string,
  universe: WaystoneBricksDoc,
): string | null {
  const clean = rawToken.trim();
  if (clean.length === 0) {
    return null;
  }

  const keyByNorm = new Map<string, string>();
  for (const b of universe.bricks) {
    keyByNorm.set(normalizeLookupToken(b.key), b.key);
  }

  const normToken = normalizeLookupToken(clean);
  const directKey = keyByNorm.get(normToken);
  if (directKey !== undefined) {
    return directKey;
  }

  const compactToken = normalizeCompactToken(clean);
  for (const [brickKey, aliases] of Object.entries(WAYSTONE_BRICK_ALIASES)) {
    const resolved = keyByNorm.get(normalizeLookupToken(brickKey));
    if (resolved === undefined) continue;
    for (const alias of aliases) {
      if (
        normalizeLookupToken(alias) === normToken ||
        normalizeCompactToken(alias) === compactToken
      ) {
        return resolved;
      }
    }
  }

  const low = clean.toLowerCase();
  let bestAliasKey: string | null = null;
  let bestAliasLen = 0;
  for (const [brickKey, aliases] of Object.entries(WAYSTONE_BRICK_ALIASES)) {
    const resolved = keyByNorm.get(normalizeLookupToken(brickKey));
    if (resolved === undefined) continue;
    for (const alias of aliases) {
      const aliasLow = alias.toLowerCase();
      const aliasRunes = runeCount(aliasLow);
      if (aliasRunes < 2) continue;
      if (
        (low.includes(aliasLow) || compactToken.includes(normalizeCompactToken(alias))) &&
        aliasRunes > bestAliasLen
      ) {
        bestAliasLen = aliasRunes;
        bestAliasKey = resolved;
      }
    }
  }
  if (bestAliasKey !== null) {
    return bestAliasKey;
  }

  if (runeCount(low) >= 2) {
    const matchedKeys: string[] = [];
    for (const b of universe.bricks) {
      if (
        b.intl.toLowerCase().includes(low) ||
        b.tw.toLowerCase().includes(low) ||
        b.cn.toLowerCase().includes(low)
      ) {
        matchedKeys.push(b.key);
      }
    }
    if (matchedKeys.length === 1 && matchedKeys[0] !== undefined) {
      return matchedKeys[0];
    }
  }

  return null;
}

export function listWaystoneBricks(
  universe: WaystoneBricksDoc,
  realm: Realm = "intl",
): WaystoneBrickListResult {
  const bricks: WaystoneBrickListItem[] = universe.bricks.map((b) => ({
    key: b.key,
    ...(b.statId !== undefined ? { statId: b.statId } : {}),
    text: b[realm],
    intl: b.intl,
    tw: b.tw,
    cn: b.cn,
    aliases: [...(ownValue(WAYSTONE_BRICK_ALIASES, b.key) ?? [])],
  }));

  return {
    ok: true,
    game: "poe2",
    realm,
    version: universe.version ?? "poe2-0.5.5",
    count: bricks.length,
    bricks,
  };
}
