# SPDX-License-Identifier: GPL-3.0-only
"""Regression tests for WeGame 0.5 CN->EN translation, rune socket overflow guard, and Lua CoW/header shields."""

from __future__ import annotations

import os
import re
from pathlib import Path

import pytest

from pob2_cli.importers.wegame_convert import convert_wegame_bundle_to_pob2_xml
from pob2_cli.importers.wegame_stat_patterns import split_leading_mod_tags
from pob2_cli.importers.wegame_template_index import WeGameStatTemplateIndex
from pob2_cli.importers.wegame_translate import WeGameTranslator
from pob2_cli.rune.socket_rules import (
    apply_runes_to_item_raw,
    resolve_item_augment_types,
    strip_replaceable_runes_from_item_raw,
)

_HAS_CJK = re.compile(r"[\u4e00-\u9fff]")
_LUA_DIR = Path(__file__).resolve().parents[2] / "assets" / "lua"


def test_wegame_05_tag_preservation_and_12_parity_entries() -> None:
    assert split_leading_mod_tags("{enchant}{rune}附加 2 - 60 闪电伤害") == (
        "{enchant}{rune}",
        "附加 2 - 60 闪电伤害",
    )
    assert split_leading_mod_tags("{ corrupt }额外装填一支弩箭") == ("{ corrupt }", "额外装填一支弩箭")

    tr = WeGameTranslator()
    for zh, en in (
        ("信念的棱镜", "Prism of Belief"),
        ("拉维安加之灵", "Lavianga's Spirits"),
        ("收缩指令", "Constricting Command"),
        ("贝拉的苦楚", "Beira's Anguish"),
        ("阿维尔之轮", "Arvil's Wheel"),
        ("遍洒晨辉", "Enfolding Dawn"),
        ("双生视界", "Double Vision"),
    ):
        translated, matched = tr.translate_item_name(zh, is_unique=True)
        assert matched, f"unique {zh} should match"
        assert translated == en

    for zh, en in (
        ("额外装填一支弩箭", "Loads an additional bolt"),
        ("无法获得智慧的固有加成", "Gain no inherent bonus from Intelligence"),
        ("此药剂无法使用，但效果持续生效", "This Flask cannot be Used but applies its Effect constantly"),
        ("当你装填时，触发双灵涌动", "When you reload, triggers Gemini Surge to alternately"),
        ("当你被晕眩时使用", "Used when you become Stunned"),
        ("被点燃时自动使用", "Used when you become Ignited"),
        ("陷入冻结时自动使用", "Used when you become Frozen"),
    ):
        translated, matched = tr.translate_stat_line(zh)
        assert matched, f"fixed mod {zh} should match"
        assert translated == en


def test_wegame_05_stat_templates_dynamic_gems_runes_and_frame14() -> None:
    tr = WeGameTranslator()
    cases = (
        ("{enchant}{rune}附加 2 - 60 闪电伤害", "{enchant}{rune}Adds 2 to 60 Lightning Damage"),
        ("{crafted}+85 生命上限", "{crafted}+85 to maximum Life"),
        ("生命上限提高 5%", "5% increased maximum Life"),
        ("+120 魔力上限", "+120 to maximum Mana"),
        ("魔力再生率提高 42%", "42% increased Mana Regeneration Rate"),
        ("生命每秒再生 18.5", "18.5 Life Regeneration per second"),
        ("+15 全属性", "+15 to all Attributes"),
        ("+90 晕眩阈值", "+90 to Stun Threshold"),
        ("该装备的护甲与能量护盾提高 82%", "82% increased Armour and Energy Shield"),
        ("全局护甲，闪避与能量护盾提高 30%", "30% increased Global Armour, Evasion and Energy Shield"),
        ("攻击附加 4 - 48 基础闪电伤害", "Adds 4 to 48 Lightning Damage to Attacks"),
        ("暴击几率 +2.5%", "+2.5% to Critical Hit Chance"),
        ("暴击伤害加成提高 34%", "34% increased Critical Damage Bonus"),
        ("暴击伤害加成 +34%", "+34% to Critical Damage Bonus"),
        ("装填速度提高 28%", "28% increased Reload Speed"),
        ("战弩的攻击速度提高 14%", "14% increased Attack Speed with Crossbows"),
        ("战弩的伤害提高 22%", "22% increased Damage with Crossbows"),
        ("获得相当于伤害 12% 的额外火焰伤害", "Gain 12% of Damage as Extra Fire Damage"),
        ("伤害穿透 15% 的闪电抗性", "Damage Penetrates 15% Lightning Resistance"),
        ("物理攻击伤害的 5% 转化为魔力偷取", "Leech 5% of Physical Attack Damage as Mana"),
        ("12 - 24 物理荆棘伤害", "12 to 24 Physical Thorns damage"),
        ("所有冰川弩箭技能等级 +2", "+2 to Level of all Glacial Bolt Skills"),
        ("所有冰霜法术技能等级 +2", "+2 to Level of all Cold Spell Skills"),
        ("所有投射物技能等级 +3", "+3 to Level of all Projectile Skills"),
        ("具有 3 个咒符位", "Has 3 Charm Slots"),
        ("被包围需要的敌人减少 5 名", "Require 5 fewer enemies to be Surrounded"),
        ("交替获得 3 次冰霜涌动或 3 次火焰涌动", "gain 3 Cold Surges or 3 Fire Surges"),
        ("回复量提高 35%", "35% increased Amount Recovered"),
        ("同时获得 150 防卫", "Also grants 150 Guard"),
    )
    for zh, expected in cases:
        translated, matched = tr.translate_stat_line(zh)
        assert matched, f"stat {zh} should match"
        assert translated == expected
        assert not _HAS_CJK.search(translated)

    for zh, expected in (
        ("高级风暴符文", "Greater Storm Rune"),
        ("高级坚毅符文", "Greater Resolve Rune"),
        ("高级钢铁符文", "Greater Iron Rune"),
        ("提卡巴的灵核", "Soul Core of Ticaba"),
    ):
        r_en, matched = tr.translate_rune(zh)
        assert matched
        assert r_en == expected

    idx = WeGameStatTemplateIndex()
    idx.register("+{0} 全属性", "+{0} to all Attributes")
    idx.register("附加 {0} - {1} 闪电伤害", "Adds {0} to {1} Lightning Damage")
    assert idx.translate("+15 全属性") == "+15 to all Attributes"
    assert idx.translate("附加 66 - 129 闪电伤害") == "Adds 66 to 129 Lightning Damage"

    bundle = {
        "format": "wegame",
        "version": 1,
        "role": {"level": 90, "class_name": "猎巫人"},
        "talent_tree": {
            "quest_stats": ["+20 生命上限", "生命上限提高 5%", "全局护甲，闪避与能量护盾提高 30%"],
        },
        "equipments": [
            {
                "inventoryId": "BodyArmour",
                "frameType": 14,
                "name": "遍洒晨辉",
                "baseType": "符文师匠朝圣者法衣",
                "ilvl": 82,
                "requirements": [
                    {"name": "等级", "values": [["72", 0]]},
                    {"name": "力量", "values": [["35", 0]]},
                    {"name": "智慧", "values": [["35", 0]]},
                ],
                "sockets": [{"group": 0, "attr": "S"}, {"group": 0, "attr": "S"}],
                "socketedItems": [
                    {"socket": 0, "baseType": "高级坚毅符文"},
                    {"socket": 1, "baseType": "高级风暴符文"},
                ],
                "runeMods": ["+12 智慧", "+18% 闪电抗性"],
                "explicitMods": ["无法获得智慧的固有加成", "+100 精魂"],
            }
        ],
    }
    res = convert_wegame_bundle_to_pob2_xml(bundle, translator=tr)
    assert [w for w in res.warnings if "untranslated" in w.lower()] == []
    item_m = re.search(r"<Item\b[^>]*>([\s\S]*?)</Item>", res.xml)
    assert item_m is not None
    assert not _HAS_CJK.search(item_m.group(1)), f"residual CJK in <Item>: {item_m.group(1)}"
    custom_m = re.search(r'name="customMods"\s+string="([^"]*)"', res.xml)
    assert custom_m is not None and custom_m.group(1)
    assert not _HAS_CJK.search(custom_m.group(1)), f"residual CJK in customMods: {custom_m.group(1)}"
    assert "Rarity: UNIQUE" in res.xml
    assert "Runemastered Pilgrim Vestments" in res.xml
    assert "LevelReq: 72" in res.xml
    assert "\nStr: 35" not in res.xml
    assert "\nInt: 35" not in res.xml
    assert "Rune: Greater Resolve Rune" in res.xml
    assert "Rune: Greater Storm Rune" in res.xml


def test_socket_rules_guards_against_duplicated_post_implicits_rune_lines() -> None:
    corrupted_raw = "\n".join(
        [
            "Rarity: RARE",
            "Test Brigandine",
            "Brigandine",
            "Sockets: S S",
            "Rune: Glacial Rune",
            "Rune: Glacial Rune",
            "Implicits: 2",
            "{enchant}{rune}+14% to Cold Resistance",
            "{enchant}{rune}+14% to Cold Resistance",
            "Sockets: S S",
            "Rune: Glacial Rune",
            "Rune: Glacial Rune",
            "Rune: Glacial Rune",
            "Rune: Glacial Rune",
            "Implicits: 2",
            "+80 to maximum Life",
        ]
    )
    parity = resolve_item_augment_types("Body Armour", raw_text=corrupted_raw, base_name="Brigandine")
    assert parity.rune_socket_count == 2
    assert len(parity.existing_runes) == 2

    stripped_raw, stripped_runes, bound = strip_replaceable_runes_from_item_raw(
        corrupted_raw, item_type="Body Armour", base_name="Brigandine"
    )
    assert len(stripped_runes) == 2
    assert bound == []
    assert "\nRune:" not in stripped_raw
    assert "{rune}" not in stripped_raw
    assert sum(1 for ln in stripped_raw.splitlines() if ln.strip().startswith("Sockets:")) == 1
    assert sum(1 for ln in stripped_raw.splitlines() if ln.strip().startswith("Implicits:")) == 1

    updated = apply_runes_to_item_raw(
        corrupted_raw,
        ["Greater Storm Rune", "Greater Storm Rune"],
        item_type="Body Armour",
        base_name="Brigandine",
    )
    assert "Rune: Greater Storm Rune" in updated
    assert "+80 to maximum Life" in updated


def test_lua_shields_and_cow_contain_header_sanitizer_and_weapon_swap_reconcile() -> None:
    shields = (_LUA_DIR / "poe2_shields.lua").read_text(encoding="utf-8")
    cow = (_LUA_DIR / "fast_calc_cow.lua").read_text(encoding="utf-8")
    assert "sanitize_item_raw_headers" in shields
    assert "wrap_item_class" in shields
    assert "weaponSetValidityCache" in cow
    assert "ReconcileSocketGroupWeaponSets" in cow


def test_live_weapon_swap_cow_rollback_has_zero_drift(tmp_path: Path) -> None:
    if os.environ.get("POB2_OFFLINE") == "1":
        pytest.skip("offline mode")
    from pob2_cli import bridge_protocol, updater
    from pob2_cli.bridge_client import BridgeWorker
    from pob2_cli.snapshot import load_build

    eng_raw = os.environ.get("POB2_ENGINE_DIR", "").strip()
    eng = Path(eng_raw) if eng_raw else None
    if eng is None or not updater.is_valid_engine_dir(eng):
        pytest.skip("Set POB2_ENGINE_DIR to run live PoE2 weapon-swap CoW rollback test.")

    xml = """<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Mercenary" ascendClassName="Witchhunter" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="9" ascendClassId="1" nodes="50859"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Armour
Brigandine
Str: 35
Dex: 35
Sockets: S S
Rune: Glacial Rune
Rune: Glacial Rune
Implicits: 2
{enchant}{rune}+14% to Cold Resistance
{enchant}{rune}+14% to Cold Resistance
+80 to maximum Life</Item>
    <ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet>
  </Items>
</PathOfBuilding2>"""
    worker = BridgeWorker(slot_name="test_ws_cow", pob_dir=eng, runtime_dir=tmp_path / "rt")
    try:
        worker.start()
        load_build(worker, xml_code=bridge_protocol.encode_xml_share_code(xml))
        before = worker.call("get_stats", {})["stats"]
        snap_id = worker.call("cow_snapshot", {})["snapId"]
        worker.call("set_weapon_swap", {"on": True})
        worker.call("get_stats", {})
        worker.call("cow_restore", {"snapId": snap_id})
        after = worker.call("get_stats", {})["stats"]
        for key in ("ColdResistTotal", "ColdResistOverCap", "Life", "CombinedDPS"):
            assert after.get(key) == before.get(key), f"CoW drift on {key}: {before.get(key)} -> {after.get(key)}"
    finally:
        worker.stop()
