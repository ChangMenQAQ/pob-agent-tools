// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { parseJsonSafely } from "../guards.js";
import { isRecord } from "../types.js";

// Compact Traditional -> Simplified fold map covering high-frequency PoE2 terms
const TRAD_CHARS =
  "靈魂核心鐵熱隔傷凍電護禦閃避風雲霧淵儀驅祭跡裂痕總督廟聖遺甕紙罐經寶爐劍錘杖弓盾鎧靴盔帶環鍊寶石輔質精屬點抗壓擊毀滅變異終結傳奇強盜試煉殘暴圍攻蒼規劃異象無常";
const SIMP_CHARS =
  "灵魂核心铁热隔伤冻电护御闪避风云雾渊仪驱祭迹裂痕总督庙圣遗瓮纸罐经宝炉剑锤杖弓盾铠靴盔带环链宝石辅质精属点抗压击毁灭变异终结传奇强盗试炼残暴围攻苍规划异象无常";

const FOLD_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  const t = Array.from(TRAD_CHARS);
  const s = Array.from(SIMP_CHARS);
  const len = Math.min(t.length, s.length);
  for (let i = 0; i < len; i += 1) {
    const tc = t[i];
    const sc = s[i];
    if (tc !== undefined && sc !== undefined) {
      map.set(tc, sc);
    }
  }
  return map;
})();

export function foldHanLite(text: string): string {
  if (text.length === 0) {
    return "";
  }
  let out = "";
  for (const ch of text) {
    out += FOLD_MAP.get(ch) ?? ch;
  }
  return out;
}

export interface PobToolsZhPack {
  readonly cnItems: Readonly<Record<string, string>>;
  readonly twItems: Readonly<Record<string, string>>;
  readonly cnUniques?: Readonly<Record<string, string>>;
  readonly twUniques?: Readonly<Record<string, string>>;
  readonly cnGems: Readonly<Record<string, string>>;
  readonly twGems: Readonly<Record<string, string>>;
  readonly cnPassives: Readonly<Record<string, string>>;
  readonly twPassives: Readonly<Record<string, string>>;
  readonly cnStats: Readonly<Record<string, string>>;
  readonly twStats: Readonly<Record<string, string>>;
  readonly twStatsById: Readonly<Record<string, string>>;
}

export const EMPTY_POBTOOLS_ZH_PACK: PobToolsZhPack = {
  cnItems: {},
  twItems: {},
  cnUniques: {},
  twUniques: {},
  cnGems: {},
  twGems: {},
  cnPassives: {},
  twPassives: {},
  cnStats: {},
  twStats: {},
  twStatsById: {},
};

function readEntriesRecord(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const raw = parseJsonSafely(fs.readFileSync(filePath, "utf8"), filePath);
  if (!isRecord(raw)) {
    return {};
  }
  const target = isRecord(raw.entries) ? raw.entries : raw;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(target)) {
    if (typeof v === "string" && k.trim().length > 0 && v.trim().length > 0) {
      out[k] = v.trim();
    }
  }
  return out;
}

/**
 * Loads a `PobTools-zh` PoE2 bilingual pack directory containing `zh-rCN/*.json` and `zh-rTW/*.json`.
 * Accepts either the directory directly holding `zh-rCN`/`zh-rTW` or its parent `Data/poe2` root.
 */
export function loadPobToolsZhDir(zhDir: string): PobToolsZhPack {
  const absDir = path.resolve(zhDir);
  if (!fs.existsSync(absDir)) {
    return EMPTY_POBTOOLS_ZH_PACK;
  }

  const candidateRoot = fs.existsSync(path.join(absDir, "zh-rCN"))
    ? absDir
    : fs.existsSync(path.join(absDir, "poe2", "zh-rCN"))
      ? path.join(absDir, "poe2")
      : fs.existsSync(path.join(absDir, "Data", "poe2", "zh-rCN"))
        ? path.join(absDir, "Data", "poe2")
        : absDir;

  const cnDir = path.join(candidateRoot, "zh-rCN");
  const twDir = path.join(candidateRoot, "zh-rTW");

  return {
    cnItems: readEntriesRecord(path.join(cnDir, "items.json")),
    twItems: readEntriesRecord(path.join(twDir, "items.json")),
    cnUniques: readEntriesRecord(path.join(cnDir, "uniques.json")),
    twUniques: readEntriesRecord(path.join(twDir, "uniques.json")),
    cnGems: readEntriesRecord(path.join(cnDir, "gems.json")),
    twGems: readEntriesRecord(path.join(twDir, "gems.json")),
    cnPassives: readEntriesRecord(path.join(cnDir, "passives.json")),
    twPassives: readEntriesRecord(path.join(twDir, "passives.json")),
    cnStats: readEntriesRecord(path.join(cnDir, "stats.json")),
    twStats: readEntriesRecord(path.join(twDir, "stats.json")),
    twStatsById: readEntriesRecord(path.join(twDir, "stats_by_id.json")),
  };
}
