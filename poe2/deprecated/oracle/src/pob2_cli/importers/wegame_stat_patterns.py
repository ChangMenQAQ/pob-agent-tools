# SPDX-License-Identifier: GPL-3.0-only
"""Rich-text cleaner, tag splitter, and built-in CN/TW -> EN regex stat patterns for WeGame imports (L1)."""

from __future__ import annotations

import re
from collections.abc import Callable

from ..han_fold import fold_han
from .wegame_template_index import WeGameStatTemplateIndex, strip_dup_sign

HAS_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
CATALYST_PAREN_RE = re.compile(r"^品质\s*[（(]([^）)]+)[）)]$")

_LEADING_TAGS_RE = re.compile(r"^((?:\{\s*[^{}]+\s*\})+)\s*")
_LOCAL_PREFIX_RE = re.compile(r"^(?:该装备的|此物品的|此装备的|该物品的)")
_ROLL_RANGE_RE = re.compile(r" \(([0-9.+\-]+)\)")
_LEADING_INT_RE = re.compile(r"^\s*\+?(\d+)")
_ROMAN_FULLWIDTH = str.maketrans({"Ⅰ": "I", "Ⅱ": "II", "Ⅲ": "III", "Ⅳ": "IV", "Ⅴ": "V"})
_PUNCT_TRANS = str.maketrans({"，": ",", "：": ":", "（": "(", "）": ")", "％": "%", "、": ","})
_SHAMAN_PREFIX_RE = re.compile(r"^(?:羁绊|羈絆|Bonded)\s*[:：]\s*", re.IGNORECASE)
_PROGRESS_COUNTER_RE = re.compile(r"(?:BrokenFace|毁面首领|毀面首領|Broken Boss Faces)", re.IGNORECASE)


def _sign(val: str) -> str:
    return val if val.startswith(("+", "-")) else f"+{val}"


def split_leading_mod_tags(raw: str) -> tuple[str, str]:
    """Strip leading PoB2 tags (e.g. `{enchant}{rune}`, `{crafted}`) before CN normalization."""
    trimmed = (raw or "").strip()
    m = _LEADING_TAGS_RE.match(trimmed)
    if m is not None:
        return m.group(1), trimmed[m.end() :].strip()
    return "", trimmed


def norm_wegame_key(text: str) -> str:
    """Fold Traditional/Simplified Han characters and fullwidth Roman numerals."""
    return fold_han(text.translate(_ROMAN_FULLWIDTH)).strip()


def has_shaman_bonded_marker(raw: str) -> bool:
    """Return True if *raw* represents a Shaman-only Bonded rune modifier line."""
    text = (raw or "").strip()
    if "ShamanOnlyMods" in text:
        return True
    _, body = split_leading_mod_tags(text)
    cleaned = clean_wegame_text(body)
    return bool(_SHAMAN_PREFIX_RE.match(cleaned)) or cleaned.startswith(("羁绊", "羈絆"))


def strip_shaman_bonded_prefix(cleaned: str) -> str:
    """Strip leading `羁绊：` / `Bonded:` prefix so the inner stat can be translated."""
    return _SHAMAN_PREFIX_RE.sub("", cleaned.strip())


def is_progress_counter_stat(raw: str) -> bool:
    """Return True for non-stat campaign progress counters in quest_stats (e.g. Broken Boss Faces)."""
    return bool(_PROGRESS_COUNTER_RE.search(raw or ""))


def clean_wegame_text(raw: str) -> str:
    """Strip GGG `[Key|Display]` markup and informational jewel `(min-max)` roll ranges."""
    if not raw:
        return ""
    out_parts: list[str] = []
    rest = raw
    while True:
        start = rest.find("[")
        if start < 0:
            out_parts.append(rest)
            break
        out_parts.append(rest[:start])
        end = rest.find("]", start)
        if end < 0:
            out_parts.append(rest[start:])
            break
        inner = rest[start + 1 : end]
        out_parts.append(inner.rsplit("|", 1)[-1])
        rest = rest[end + 1 :]
    text = "".join(out_parts)

    def _strip_range(match: re.Match[str]) -> str:
        inner = match.group(1)
        return "" if "-" in inner else match.group(0)

    return _ROLL_RANGE_RE.sub(_strip_range, text).strip()


def parse_leading_int(raw: str | None) -> int | None:
    """Parse leading integer from values like `20(最高等级)`, `+20%`, or `19`."""
    if not raw:
        return None
    m = _LEADING_INT_RE.match(str(raw).strip())
    return int(m.group(1)) if m else None


_DMG_TYPE_ZH: dict[str, str] = {
    "物理": "Physical",
    "火焰": "Fire",
    "冰霜": "Cold",
    "冰冷": "Cold",
    "闪电": "Lightning",
    "混沌": "Chaos",
    "元素": "Elemental",
}

_WEAPON_PLURAL_ZH: dict[str, str] = {
    "战弩": "Crossbows",
    "十字弓": "Crossbows",
    "弓": "Bows",
    "法杖": "Wands",
    "长杖": "Staves",
    "细杖": "Quarterstaves",
    "长锋": "Quarterstaves",
    "战矛": "Spears",
    "长矛": "Spears",
    "单手锤": "One Handed Maces",
    "双手锤": "Two Handed Maces",
    "锤": "Maces",
    "护身符": "Talismans",
    "魔符": "Talismans",
    "权杖": "Sceptres",
}

_SKILL_CAT_ZH: dict[str, str] = {
    "攻击": "Attack",
    "法术": "Spell",
    "投射物": "Projectile",
    "近战": "Melee",
    "召唤生物": "Minion",
    "印记": "Mark",
    "战吼": "Warcry",
    "火焰": "Fire",
    "冰霜": "Cold",
    "冰冷": "Cold",
    "闪电": "Lightning",
    "混沌": "Chaos",
    "物理": "Physical",
    "火焰法术": "Fire Spell",
    "冰霜法术": "Cold Spell",
    "冰冷法术": "Cold Spell",
    "闪电法术": "Lightning Spell",
    "混沌法术": "Chaos Spell",
    "物理法术": "Physical Spell",
}

_FIXED_STAT_EXACT: dict[str, str] = {
    "额外装填一支弩箭": "Loads an additional bolt",
    "无法获得智慧的固有加成": "Gain no inherent bonus from Intelligence",
    "此药剂无法使用,但效果持续生效": "This Flask cannot be Used but applies its Effect constantly",
    "当你装填时,触发双灵涌动": "When you reload, triggers Gemini Surge to alternately",
    "当你被晕眩时使用": "Used when you become Stunned",
    "被晕眩时自动使用": "Used when you become Stunned",
    "被点燃时自动使用": "Used when you become Ignited",
    "当你被点燃时使用": "Used when you become Ignited",
    "陷入冻结时自动使用": "Used when you become Frozen",
    "当你被冻结时使用": "Used when you become Frozen",
    "当你被感电时使用": "Used when you become Shocked",
    "被感电时自动使用": "Used when you become Shocked",
    "当你中毒时使用": "Used when you become Poisoned",
    "中毒时自动使用": "Used when you become Poisoned",
    "流血时自动使用": "Used when you start Bleeding",
    "当你开始流血时使用": "Used when you start Bleeding",
    "被冰缓时自动使用": "Used when you become Chilled",
    "被减速时自动使用": "Used when you become Slowed",
    "被诅咒时自动使用": "Used when you are Cursed",
    "被暴击时自动使用": "Used when you take a Critical Hit",
}

_N = r"(\d+(?:\.\d+)?)"
_SN = r"([+-]?\d+(?:\.\d+)?)"

BUILTIN_STAT_PATTERNS: tuple[tuple[re.Pattern[str], Callable[[re.Match[str]], str | None]], ...] = (
    (re.compile(rf"^{_SN}\s*(?:最大生命|点最大生命|生命上限|点生命上限)$"), lambda m: f"{_sign(m.group(1))} to maximum Life"),
    (re.compile(rf"^(?:最大生命|生命上限)\s*{_SN}$"), lambda m: f"{_sign(m.group(1))} to maximum Life"),
    (re.compile(rf"^(?:最大生命|生命上限)提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased maximum Life"),
    (re.compile(rf"^{_SN}\s*(?:最大魔力|点最大魔力|魔力上限|点魔力上限)$"), lambda m: f"{_sign(m.group(1))} to maximum Mana"),
    (re.compile(rf"^(?:最大魔力|魔力上限)\s*{_SN}$"), lambda m: f"{_sign(m.group(1))} to maximum Mana"),
    (re.compile(rf"^(?:最大魔力|魔力上限)提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased maximum Mana"),
    (re.compile(rf"^{_SN}\s*(?:最大能量护盾|点最大能量护盾|能量护盾上限)$"), lambda m: f"{_sign(m.group(1))} to maximum Energy Shield"),
    (re.compile(rf"^{_SN}\s*(?:点)?闪避值$"), lambda m: f"{_sign(m.group(1))} to Evasion Rating"),
    (re.compile(rf"^{_SN}\s*(?:点)?护甲$"), lambda m: f"{_sign(m.group(1))} to Armour"),
    (re.compile(rf"^{_SN}\s*(?:点)?命中值$"), lambda m: f"{_sign(m.group(1))} to Accuracy Rating"),
    (re.compile(rf"^{_SN}\s*(?:精魂|灵魂)$"), lambda m: f"{_sign(m.group(1))} to Spirit"),
    (re.compile(rf"^(?:精魂|灵魂)\s*{_SN}$"), lambda m: f"{_sign(m.group(1))} to Spirit"),
    (re.compile(rf"^{_SN}\s*力量$"), lambda m: f"{_sign(m.group(1))} to Strength"),
    (re.compile(rf"^力量\s*{_SN}$"), lambda m: f"{_sign(m.group(1))} to Strength"),
    (re.compile(rf"^{_SN}\s*敏捷$"), lambda m: f"{_sign(m.group(1))} to Dexterity"),
    (re.compile(rf"^敏捷\s*{_SN}$"), lambda m: f"{_sign(m.group(1))} to Dexterity"),
    (re.compile(rf"^{_SN}\s*(?:智慧|智力)$"), lambda m: f"{_sign(m.group(1))} to Intelligence"),
    (re.compile(rf"^(?:智慧|智力)\s*{_SN}$"), lambda m: f"{_sign(m.group(1))} to Intelligence"),
    (re.compile(rf"^{_SN}\s*(?:所有属性|全属性)$"), lambda m: f"{_sign(m.group(1))} to all Attributes"),
    (re.compile(rf"^(?:所有属性|全属性)\s*{_SN}$"), lambda m: f"{_sign(m.group(1))} to all Attributes"),
    (re.compile(rf"^{_SN}\s*(?:晕眩阈值|眩晕门槛)$"), lambda m: f"{_sign(m.group(1))} to Stun Threshold"),
    (re.compile(rf"^(?:晕眩阈值|眩晕门槛)提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Stun Threshold"),
    (re.compile(rf"^元素异常状态(?:阈值|门槛)提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Elemental Ailment Threshold"),
    (re.compile(rf"^生命每秒再生\s*{_N}$"), lambda m: f"{m.group(1)} Life Regeneration per second"),
    (re.compile(rf"^每秒再生\s*{_N}%\s*(?:最大生命|生命上限)$"), lambda m: f"Regenerate {m.group(1)}% of Life per second"),
    (re.compile(rf"^魔力(?:再生|回复)率提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Mana Regeneration Rate"),
    (re.compile(rf"^{_SN}%\s*(火焰|冰霜|冰冷|闪电|混沌)抗性$"), lambda m: f"{_sign(m.group(1))}% to {_DMG_TYPE_ZH[m.group(2)]} Resistance"),
    (re.compile(rf"^(火焰|冰霜|冰冷|闪电|混沌)抗性\s*{_SN}%$"), lambda m: f"{_sign(m.group(2))}% to {_DMG_TYPE_ZH[m.group(1)]} Resistance"),
    (re.compile(rf"^{_SN}%\s*所有元素抗性$"), lambda m: f"{_sign(m.group(1))}% to all Elemental Resistances"),
    (re.compile(rf"^所有元素抗性\s*{_SN}%$"), lambda m: f"{_sign(m.group(1))}% to all Elemental Resistances"),
    (re.compile(rf"^{_SN}%\s*(火焰|冰霜|冰冷|闪电|混沌)与(火焰|冰霜|冰冷|闪电|混沌)抗性$"), lambda m: f"{_sign(m.group(1))}% to {_DMG_TYPE_ZH[m.group(2)]} and {_DMG_TYPE_ZH[m.group(3)]} Resistances"),
    (re.compile(rf"^{_SN}%\s*(火焰|冰霜|冰冷|闪电|混沌)抗性上限$"), lambda m: f"{_sign(m.group(1))}% to Maximum {_DMG_TYPE_ZH[m.group(2)]} Resistance"),
    (re.compile(rf"^护甲提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Armour"),
    (re.compile(rf"^闪避值?提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Evasion Rating"),
    (re.compile(rf"^能量护盾提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Energy Shield"),
    (re.compile(rf"^护甲(?:与|和)能量护盾提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Armour and Energy Shield"),
    (re.compile(rf"^护甲(?:与|和)闪避值?提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Armour and Evasion"),
    (re.compile(rf"^闪避值?(?:与|和)能量护盾提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Evasion and Energy Shield"),
    (re.compile(rf"^护甲[,，、]闪避值?(?:与|和)能量护盾提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Armour, Evasion and Energy Shield"),
    (re.compile(rf"^全局护甲[,，、]闪避值?(?:与|和)能量护盾提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Global Armour, Evasion and Energy Shield"),
    (re.compile(rf"^攻击附加\s*{_N}\s*[-–~至到]\s*{_N}\s*(?:基础|点)*(物理|火焰|冰霜|冰冷|闪电|混沌)伤害$"), lambda m: f"Adds {m.group(1)} to {m.group(2)} {_DMG_TYPE_ZH[m.group(3)]} Damage to Attacks"),
    (re.compile(rf"^附加\s*{_N}\s*[-–~至到]\s*{_N}\s*(?:基础|点)*(物理|火焰|冰霜|冰冷|闪电|混沌)伤害$"), lambda m: f"Adds {m.group(1)} to {m.group(2)} {_DMG_TYPE_ZH[m.group(3)]} Damage"),
    (re.compile(rf"^移动速度提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Movement Speed"),
    (re.compile(rf"^攻击速度提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Attack Speed"),
    (re.compile(rf"^施法速度提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Cast Speed"),
    (re.compile(rf"^技能速度提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Skill Speed"),
    (re.compile(rf"^装填速度提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Reload Speed"),
    (re.compile(rf"^装填速度降低\s*{_N}%$"), lambda m: f"{m.group(1)}% reduced Reload Speed"),
    (re.compile(rf"^暴击(?:几率|率)\s*{_SN}%$"), lambda m: f"{_sign(m.group(1))}% to Critical Hit Chance"),
    (re.compile(rf"^暴击(?:几率|率)提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Critical Hit Chance"),
    (re.compile(rf"^暴击伤害加成提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Critical Damage Bonus"),
    (re.compile(rf"^{_SN}%\s*暴击伤害加成$"), lambda m: f"{_sign(m.group(1))}% to Critical Damage Bonus"),
    (re.compile(rf"^暴击伤害加成\s*{_SN}%$"), lambda m: f"{_sign(m.group(1))}% to Critical Damage Bonus"),
    (re.compile(rf"^(战弩|十字弓|弓|法杖|长杖|细杖|长锋|战矛|长矛|单手锤|双手锤|锤|护身符|魔符|权杖)的攻击速度提高\s*{_N}%$"), lambda m: f"{m.group(2)}% increased Attack Speed with {_WEAPON_PLURAL_ZH[m.group(1)]}"),
    (re.compile(rf"^(战弩|十字弓|弓|法杖|长杖|细杖|长锋|战矛|长矛|单手锤|双手锤|锤|护身符|魔符|权杖)的伤害提高\s*{_N}%$"), lambda m: f"{m.group(2)}% increased Damage with {_WEAPON_PLURAL_ZH[m.group(1)]}"),
    (re.compile(rf"^(物理|火焰|冰霜|冰冷|闪电|混沌|元素)伤害提高\s*{_N}%$"), lambda m: f"{m.group(2)}% increased {_DMG_TYPE_ZH[m.group(1)]} Damage"),
    (re.compile(rf"^法术伤害提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Spell Damage"),
    (re.compile(rf"^攻击伤害提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Attack Damage"),
    (re.compile(rf"^投射物伤害提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Projectile Damage"),
    (re.compile(rf"^近战伤害提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Melee Damage"),
    (re.compile(rf"^危害伤害提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Hazard Damage"),
    (re.compile(rf"^印记技能的施法速度提高\s*{_N}%$"), lambda m: f"Mark Skills have {m.group(1)}% increased Use Speed"),
    (re.compile(rf"^获得相当于伤害\s*{_N}%\s*的额外(火焰|冰霜|冰冷|闪电|混沌|物理)伤害$"), lambda m: f"Gain {m.group(1)}% of Damage as Extra {_DMG_TYPE_ZH[m.group(2)]} Damage"),
    (re.compile(rf"^获得相当于伤害\s*{_N}%\s*的所有元素额外伤害$"), lambda m: f"Gain {m.group(1)}% of Damage as Extra Damage of all Elements"),
    (re.compile(rf"^{_N}%\s*额外(火焰|冰霜|冰冷|闪电|混沌|物理)伤害$"), lambda m: f"Gain {m.group(1)}% of Damage as Extra {_DMG_TYPE_ZH[m.group(2)]} Damage"),
    (re.compile(rf"^伤害穿透\s*{_N}%\s*的(火焰|冰霜|冰冷|闪电|混沌|元素)抗性$"), lambda m: f"Damage Penetrates {m.group(1)}% {_DMG_TYPE_ZH[m.group(2)]} Resistance"),
    (re.compile(rf"^物理攻击伤害的\s*{_N}%\s*转化为(魔力|生命)偷取$"), lambda m: f"Leech {m.group(1)}% of Physical Attack Damage as {'Life' if m.group(2) == '生命' else 'Mana'}"),
    (re.compile(rf"^物理伤害的\s*{_N}%\s*转化为(魔力|生命)偷取$"), lambda m: f"Leech {m.group(1)}% of Physical Damage as {'Life' if m.group(2) == '生命' else 'Mana'}"),
    (re.compile(rf"^{_N}\s*[-–~至到]\s*{_N}\s*物理荆棘伤害$"), lambda m: f"{m.group(1)} to {m.group(2)} Physical Thorns damage"),
    (re.compile(rf"^所有(火焰法术|冰霜法术|冰冷法术|闪电法术|混沌法术|物理法术|攻击|法术|投射物|近战|召唤生物|印记|战吼|火焰|冰霜|冰冷|闪电|混沌|物理)技能等级\s*{_SN}$"), lambda m: f"{_sign(m.group(2))} to Level of all {_SKILL_CAT_ZH[m.group(1)]} Skills"),
    (re.compile(rf"^(?:咒符|护符)栏\s*\+{_N}$"), lambda m: f"+{m.group(1)} Charm Slot{'' if m.group(1) == '1' else 's'}"),
    (re.compile(rf"^(?:具有|拥有)\s*{_N}\s*个(?:咒符|护符)(?:位|栏)$"), lambda m: f"Has {m.group(1)} Charm Slot{'' if m.group(1) == '1' else 's'}"),
    (re.compile(rf"^获得的(?:咒符|护符)充能提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Charm Charges gained"),
    (re.compile(rf"^(?:咒符|护符)效果的持续时间提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Charm Effect Duration"),
    (re.compile(rf"^药剂的(生命|魔力)回复提高\s*{_N}%$"), lambda m: f"{m.group(2)}% increased {'Life' if m.group(1) == '生命' else 'Mana'} Recovery from Flasks"),
    (re.compile(rf"^回复量提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Amount Recovered"),
    (re.compile(rf"^回复量降低\s*{_N}%$"), lambda m: f"{m.group(1)}% reduced Amount Recovered"),
    (re.compile(rf"^同时获得\s*{_N}\s*防卫$"), lambda m: f"Also grants {m.group(1)} Guard"),
    (re.compile(rf"^获得的充能提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Charges gained"),
    (re.compile(rf"^充能次数提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Charges"),
    (re.compile(rf"^击败敌人时有\s*{_N}%\s*的几率获得一个能量球$"), lambda m: f"{m.group(1)}% Chance to gain a Charge when you kill an enemy"),
    (re.compile(rf"^属性需求降低\s*{_N}%$"), lambda m: f"{m.group(1)}% reduced Attribute Requirements"),
    (re.compile(rf"^属性需求提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Attribute Requirements"),
    (re.compile(rf"^物品稀有度提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Rarity of Items found"),
    (re.compile(rf"^技能效果持续时间提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Skill Effect Duration"),
    (re.compile(rf"^每击败一名敌人获得\s*{_N}\s*点?(魔力|生命)$"), lambda m: f"Gain {m.group(1)} {'Life' if m.group(2) == '生命' else 'Mana'} per Enemy Killed"),
    (re.compile(rf"^(生命|魔力)在击败敌人时失去\s*{_N}%$"), lambda m: f"Lose {m.group(2)}% of maximum {'Life' if m.group(1) == '生命' else 'Mana'} on Kill"),
    (re.compile(rf"^被包围需要的敌人减少\s*{_N}\s*名$"), lambda m: f"Require {m.group(1)} fewer enemies to be Surrounded"),
    (re.compile(rf"^交替获得\s*{_N}\s*次冰霜涌动或\s*{_N}\s*次火焰涌动$"), lambda m: f"gain {m.group(1)} Cold Surges or {m.group(2)} Fire Surges"),
    (re.compile(rf"^使用时造成持续\s*{_N}\s*秒的燃烧地面,地面点燃敌人时造成等同你生命上限\s*{_N}%\s*的火焰伤害$"), lambda m: f"Creates Ignited Ground for {m.group(1)} seconds when used, Igniting enemies as though dealing Fire damage equal to {m.group(2)}% of your maximum Life"),
    (re.compile(rf"^冷却回复率提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Cooldown Recovery Rate"),
    (re.compile(rf"^在场范围效果提高\s*{_N}%$"), lambda m: f"{m.group(1)}% increased Presence Area Of Effect"),
)


def _match_once(folded_key: str) -> str | None:
    norm = folded_key.translate(_PUNCT_TRANS).strip()
    exact = _FIXED_STAT_EXACT.get(norm)
    if exact is not None:
        return exact
    for pattern, formatter in BUILTIN_STAT_PATTERNS:
        m = pattern.match(norm)
        if m is not None:
            out = formatter(m)
            if out is not None:
                return strip_dup_sign(str(out))
    return None


def match_builtin_stat_pattern(folded_key: str) -> str | None:
    """Match a folded Chinese modifier line against built-in PoE2 stat patterns."""
    direct = _match_once(folded_key)
    if direct is not None:
        return direct
    stripped = _LOCAL_PREFIX_RE.sub("", folded_key).strip()
    if stripped and stripped != folded_key:
        return _match_once(stripped)
    return None


__all__ = [
    "BUILTIN_STAT_PATTERNS",
    "CATALYST_PAREN_RE",
    "HAS_CJK_RE",
    "WeGameStatTemplateIndex",
    "clean_wegame_text",
    "has_shaman_bonded_marker",
    "is_progress_counter_stat",
    "match_builtin_stat_pattern",
    "norm_wegame_key",
    "parse_leading_int",
    "split_leading_mod_tags",
    "strip_shaman_bonded_prefix",
]
