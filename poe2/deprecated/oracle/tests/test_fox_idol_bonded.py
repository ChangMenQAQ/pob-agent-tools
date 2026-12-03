# SPDX-License-Identifier: GPL-3.0-only
"""Regression tests for Fox Idol (Body Armour) Bonded parity in PoE2 Python oracle."""

from __future__ import annotations

from typing import Any

from pob2_cli.analyzer.deep_audit import _build_resource_and_swap_findings
from pob2_cli.importers.post_load_fixups import _detect_and_sanitize_non_shaman_bonded_runes


class _FakeWorker:
    def __init__(self, xml: str, ascend: str = "Smith of Kitava") -> None:
        self._xml = xml
        self._ascend = ascend
        self.add_item_calls: list[dict[str, Any]] = []

    def call(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if method == "get_build_info":
            return {"ascendClassName": self._ascend}
        if method == "save_xml":
            return {"xml": self._xml}
        if method == "add_item":
            self.add_item_calls.append(dict(params))
            return {"ok": True}
        return {}


def test_fox_idol_body_armour_preserves_idol_bonded_and_flags_rune_and_other_slots() -> None:
    xml = """<PathOfBuilding2>
      <Build level="92" className="Warrior" ascendClassName="Smith of Kitava"/>
      <Items activeItemSet="1">
        <Item id="1">Rarity: RARE
Brimstone Shell
Expert Hexer's Robe
Sockets: S S S
Rune: Fox Idol
Rune: Panther Idol
Rune: Legacy of Foxshade
Implicits: 6
{rune}Idols socketed in this item gain the benefits of their Bonded modifiers
{rune}Bonded: +5% to Quality of all Skills
{rune}+10% of Armour also applies to Chaos Damage
{rune}Bonded: +8% to Chaos Resistance
{rune}10% increased Movement Speed when on Full Life
{rune}Bonded: 20% increased Evasion Rating</Item>
        <Item id="2">Rarity: UNIQUE
Hoghunt
Runemastered Felled Greatclub
Sockets: S
Rune: Idol of Thruldana
Implicits: 2
{rune}25% reduced Poison Duration
{rune}Bonded: Gain 13% of Physical Damage as extra Chaos Damage</Item>
        <ItemSet id="1">
          <Slot name="Body Armour" itemId="1"/>
          <Slot name="Weapon 1" itemId="2"/>
        </ItemSet>
      </Items>
    </PathOfBuilding2>"""
    worker = _FakeWorker(xml)
    fixups, warnings = _detect_and_sanitize_non_shaman_bonded_runes(worker, auto_fix=True)

    assert not worker.add_item_calls
    assert any("[fox-idol-bonded-unsimulated]" in w and "[PoB2未模拟]" in w for w in warnings)
    fox_fixup = next(f for f in fixups if f["issue"] == "fox_idol_bonded_unsimulated")
    assert len(fox_fixup["affectedItems"]) == 1
    assert len(fox_fixup["affectedItems"][0]["localIdolBondedLines"]) == 2

    non_shaman = next(f for f in fixups if f["issue"] == "non_shaman_bonded_runes")
    by_slot = {entry["slot"]: entry for entry in non_shaman["affectedItems"]}
    assert set(by_slot.keys()) == {"Body Armour", "Weapon 1"}
    assert by_slot["Body Armour"]["bondedLines"] == ["{rune}Bonded: 20% increased Evasion Rating"]
    assert by_slot["Weapon 1"]["bondedLines"] == [
        "{rune}Bonded: Gain 13% of Physical Damage as extra Chaos Damage"
    ]


def test_fox_idol_body_armour_raw_paste_without_rune_header_is_never_stripped() -> None:
    xml = """<PathOfBuilding2>
      <Build level="92" className="Warrior" ascendClassName="Smith of Kitava"/>
      <Items activeItemSet="1">
        <Item id="1">Rarity: RARE
Raw Chest
Expert Hexer's Robe
Implicits: 2
Idols socketed in this item gain the benefits of their Bonded modifiers
Bonded: +5% to Quality of all Skills</Item>
        <ItemSet id="1">
          <Slot name="Body Armour" itemId="1"/>
        </ItemSet>
      </Items>
    </PathOfBuilding2>"""
    worker = _FakeWorker(xml)
    fixups, warnings = _detect_and_sanitize_non_shaman_bonded_runes(worker, auto_fix=True)

    assert not worker.add_item_calls
    assert not any(f["issue"] == "non_shaman_bonded_runes" for f in fixups)
    assert any(f["issue"] == "fox_idol_bonded_unsimulated" for f in fixups)
    assert any("[fox-idol-bonded-unsimulated]" in w for w in warnings)


def test_deep_audit_emits_unsimulated_fox_idol_finding_alongside_other_slot_inactive() -> None:
    probe = {
        "bondedRunes": {
            "ascendClassName": "Smith of Kitava",
            "isShaman": False,
            "canUseBonded": False,
            "affectedItemCount": 1,
            "affectedItems": [{"slot": "Weapon 1", "bondedLines": ["Bonded: Gain 13%"]}],
            "foxIdolUnsimulated": [
                {
                    "slot": "Body Armour",
                    "bondedLines": ["Bonded: +5% to Quality of all Skills"],
                }
            ],
        }
    }
    findings = _build_resource_and_swap_findings(probe, {})
    cats = {f["category"]: f for f in findings}
    assert "inactive_bonded_runes" in cats
    assert cats["inactive_bonded_runes"]["affectedSlots"] == ["Weapon 1"]
    assert "pob2_unsimulated_fox_idol_bonded" in cats
    assert cats["pob2_unsimulated_fox_idol_bonded"]["message"].startswith("[PoB2未模拟]")
