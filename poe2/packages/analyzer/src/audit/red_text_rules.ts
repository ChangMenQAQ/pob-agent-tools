// SPDX-License-Identifier: GPL-3.0-only
import type {
  RedTextAffectedDimension,
  RedTextDirectionHint,
  RedTextModEntry,
  RedTextModKind,
  RedTextSourceKind,
} from "@pob4agents/schema";

export const RED_TEXT_CORE_CAP = 3;

export const RED_TEXT_GUARDRAIL_NOTICE =
  "以上红字/未模拟词条未计入 PoB2 面板数值；严禁凭空估算 DPS/EHP 倍率，也严禁在未经用户明确要求时写入 --custom-mods 冒充原生计算。";

export const INACTIVE_NON_SHAMAN_BONDED_SUMMARY =
  "非萨满构筑未激活该槽位 Bonded 词缀（非胸甲 Fox Idol），当前不生效。";

const LEADING_MOD_TAGS_RE = /^(?:\{[^{}]*\}\s*)+/;
const BONDED_PREFIX_RE = /^bonded\s*:/i;

const QOL_NOISE_PATTERNS: readonly RegExp[] = [
  /^(?:mirrored|corrupted|split)$/i,
  /^[+-]?\d+(?:\.\d+)?%?\s+(?:increased|reduced|to)\s+light radius$/i,
  /\b(?:gold found|quantity of gold|increased gold|rarity of items found)\b/i,
  /\b(?:pickup radius|item pickup|extra gore|character size|cosmetic|footprints?)\b/i,
  /\b(?:open(?:s|ing)? nearby chests|destructible|pots and barrels)\b/i,
  /\bsells? for much more to vendors\b/i,
];

const ZERO_VALUE_PATTERNS: readonly RegExp[] = [
  /^\+?0(?:\.0+)?%?\s+(?:to|increased|reduced|more|less)\b/i,
  /\badds\s+0(?:\.0+)?\s+to\s+0(?:\.0+)?\b/i,
  /^0(?:\.0+)?%\s+chance\b/i,
];

export const CORE_MECHANIC_VERB_RE =
  /\b(?:instead|counts as|triggers?|cast on|meta|energy(?!\s+shield\b)|converted|gain\b[^\n]{0,40}\bas extra|taken as|before life|cannot die|bonded)\b/i;

export const FOX_IDOL_ENABLER_RE =
  /(?:idols?\s+socketed\s+in\s+this\s+item\s+gain\s+the\s+benefits\s+of\s+their\s+bonded\s+modifiers|镶嵌在该物品上的|鑲嵌在此物品中的)/i;

const DPS_RE =
  /\b(?:damage|critical|crit|attack speed|cast speed|penetrat|exposure|impale|bleed|ignite|poison|shock|chill|freeze|electrocute|armour break|as extra|more damage|trigger|cast on|meta|energy(?!\s+shield\b)|combo|bell|exert|volley|cooldown|lucky)\b/i;
const EHP_RE =
  /\b(?:taken as|before life|cannot die|armour|evasion|energy shield|block|deflect|resistance|max(?:imum)? life|ward|guard|mitigat|less damage taken|reduced damage taken|suppress|stun|ailment)\b/i;
const SUSTAIN_RE =
  /\b(?:recover|leech|regenerat|recoup|life on|mana on|flask|charm|mana cost|life cost|spirit)\b/i;
const DOWNSIDE_RE =
  /\b(?:cannot\s+(?:regenerate|leech|evade|block|crit|deal|gain)|take(?:s)?\s+\d+%?\s+(?:more|increased)\s+damage|less\s+(?:damage|armour|evasion|energy shield|life|recovery)|reduced\s+(?:damage|armour|evasion|energy shield|life|recovery)|lose\s+\d+|enemies?\s+(?:deal|gain|have)\b)\b/i;
const UPSIDE_RE =
  /\b(?:gain\b|more\s+damage|increased\s+damage|adds\s+\d|as extra|penetrat|lucky|recover|leech|regenerat|recoup|cannot die|less damage taken|reduced damage taken|bonded|trigger|cast on)\b/i;

export function normalizeRedTextLine(line: string): string {
  return line.replace(/\s+/g, " ").trim().toLowerCase();
}

function stripLeadingModTags(line: string): string {
  return line.trim().replace(LEADING_MOD_TAGS_RE, "").trim();
}

export function normalizeBondedLine(line: string): string {
  return normalizeRedTextLine(stripLeadingModTags(line));
}

export function isBondedPrefixedLine(line: string): boolean {
  return BONDED_PREFIX_RE.test(stripLeadingModTags(line));
}

export function isQolNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  return QOL_NOISE_PATTERNS.some((re) => re.test(trimmed));
}

export function isZeroValueRedLine(line: string): boolean {
  const trimmed = line.trim();
  return ZERO_VALUE_PATTERNS.some((re) => re.test(trimmed));
}

export function isCoreMechanicLine(line: string): boolean {
  return CORE_MECHANIC_VERB_RE.test(line);
}

export function isFoxIdolEnablerLine(line: string): boolean {
  return FOX_IDOL_ENABLER_RE.test(line);
}

export function classifyAffectedDimensions(
  line: string,
  kind: RedTextModKind,
): readonly RedTextAffectedDimension[] {
  if (kind === "invalid_custom_mod") {
    return ["config_error"];
  }
  if (kind === "untranslated_item") {
    return ["mechanics"];
  }
  const dims: RedTextAffectedDimension[] = [];
  if (DPS_RE.test(line)) {
    dims.push("dps");
  }
  if (EHP_RE.test(line)) {
    dims.push("ehp");
  }
  if (SUSTAIN_RE.test(line)) {
    dims.push("sustain");
  }
  if (dims.length === 0 || CORE_MECHANIC_VERB_RE.test(line) || kind === "unsimulated_mechanic") {
    dims.push("mechanics");
  }
  return dims;
}

export function classifyDirectionHint(line: string, kind: RedTextModKind): RedTextDirectionHint {
  if (kind === "invalid_custom_mod" || kind === "untranslated_item") {
    return "uncertain";
  }
  if (kind === "unsimulated_mechanic") {
    return "likely_understated";
  }
  const hasDown = DOWNSIDE_RE.test(line);
  const hasUp = UPSIDE_RE.test(line);
  if (hasDown && !hasUp) {
    return "likely_overstated";
  }
  if (
    hasUp &&
    !hasDown &&
    !/\b(?:instead|counts as|converted|taken as|before life)\b/i.test(line)
  ) {
    return "likely_understated";
  }
  return "uncertain";
}

export function describeImpactSummary(
  kind: RedTextModKind,
  sourceKind: RedTextSourceKind,
  dimensions: readonly RedTextAffectedDimension[],
  direction: RedTextDirectionHint,
  untranslatedCount?: number,
): string {
  if (kind === "invalid_custom_mod") {
    return "Configuration 自定义词条语法无法被 PoB2 解析，当前完全未生效，请修正语法或删除该行。";
  }
  if (kind === "untranslated_item") {
    const cnt = untranslatedCount ?? 1;
    return `物品包含 ${cnt} 条非英文未翻译词条，PoB2 英文解析器未计算；请切换英文导出或人工核对原词条。`;
  }
  const dimText = dimensions
    .map((d) => {
      switch (d) {
        case "dps":
          return "输出";
        case "ehp":
          return "生存/承伤";
        case "sustain":
          return "回复/资源";
        case "config_error":
          return "配置";
        default:
          return "机制联动";
      }
    })
    .join("、");
  const dirText =
    direction === "likely_understated"
      ? "面板可能偏低"
      : direction === "likely_overstated"
        ? "面板可能偏高（未计入负面代价）"
        : "面板偏差方向取决于实战条件";
  if (kind === "unsimulated_mechanic") {
    return `该${sourceKind === "skill_loop" ? "技能循环" : "局部魔偶 Bonded 机制"}未被 PoB2 原生模拟，影响${dimText}，${dirText}。`;
  }
  return `PoB2 未解析该词条，涉及${dimText}，${dirText}。`;
}

export function buildConfirmPrompts(coreSuspects: readonly RedTextModEntry[]): readonly string[] {
  if (coreSuspects.length === 0) {
    return [];
  }
  const labels = coreSuspects.map((entry) =>
    entry.slot ? `${entry.slot}（${entry.sourceName}）` : entry.sourceName,
  );
  return [
    `请确认 ${labels.join("、")} 的红字/未模拟机制在实战中如何触发，以及哪些槽位或关键天赋在优化时必须锁死保护。`,
    "确认触发条件与保护范围后，是否继续按约束执行优化、换装或市集推荐？",
  ];
}
