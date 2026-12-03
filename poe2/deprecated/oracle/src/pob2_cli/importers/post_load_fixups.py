# SPDX-License-Identifier: GPL-3.0-only
"""Post-load PoE2 auto-fixups (#2401 false-negative Spirit, #2536 main skill / statSet, Notes strip) (L1)."""

from __future__ import annotations

import logging
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import Any

from ..guardrails import strip_pob_color_codes
from ..han_fold import fold_han
from .res_override import detect_worker_res_override_lines, scan_res_override_lines_in_items

_LOG = logging.getLogger(__name__)

_BONDED_LINE_RE = re.compile(r"(?:^|\})Bonded:\s*", re.IGNORECASE)
_RUNE_HDR_RE = re.compile(r"^Rune:\s*(.+)$", re.IGNORECASE)
_IMPLICITS_HDR_RE = re.compile(r"^Implicits:\s*(\d+)\s*$")
_LEADING_BRACE_TAGS_RE = re.compile(r"^(?:\{[^}]*\}\s*)+")
_FOX_IDOL_ENABLER_RES = (
    re.compile(r"idols\s+socketed\s+in\s+this\s+item\s+gain\s+the\s+benefits\s+of\s+their\s+bonded\s+modifiers", re.I),
    re.compile(r"镶嵌在该物品上的(?:雕像|魔偶)获得其(?:自身的)?(?:绑定|纽带|命定)词缀"),
    re.compile(r"鑲嵌在此物品中的(?:魔偶|雕像)獲得其(?:自身的)?(?:命定|綁定|紐帶)詞綴"),
)
_FOX_IDOL_KEYS = frozenset({"fox idol", "狐狸魔偶", "狐狸雕像"})
_KNOWN_IDOL_KEYS = frozenset(
    fold_han(n).lower()
    for n in (
        "Idol of Sirrius", "Idol of Thruldana", "Idol of Grold", "Idol of Eeshta", "Idol of Egrin",
        "Idol of Maxarius", "Idol of Ralakesh", "Snake Idol", "Primate Idol", "Owl Idol", "Cat Idol",
        "Wolf Idol", "Stag Idol", "Boar Idol", "Bear Idol", "Ox Idol", "Rabbit Idol", "Fox Idol",
        "Idol of Greust", "Idol of Yeena", "Idol of Eramir", "Idol of Oak", "Idol of Alira",
        "Idol of Kraityn", "Idol of Silk", "Idol of the Sycophant", "Idol of the Martyr",
        "Idol of the Pharisee", "Panther Idol", "Hawk Idol", "Stoat Idol",
        "Carved Cunning", "Carved Majesty", "Carved Mischief", "Carved Tenacity",
        "雕纹狡诘", "雕纹威严", "雕纹恶戏", "雕纹坚韧",
    )
)
_BODY_ARMOUR_IDOL_BONDED_LINES: dict[str, tuple[str, ...]] = {
    "fox idol": ("bonded: +5% to quality of all skills",),
    "idol of maxarius": ("bonded: storm skills have +1 to limit",),
    "rabbit idol": ("bonded: 10% increased quantity of gold dropped by slain enemies",),
    "idol of eramir": ("bonded: 15% chance for charms you use to not consume charges",),
    "panther idol": ("bonded: +8% to chaos resistance",),
    "hawk idol": ("bonded: +12% to cold resistance",),
    "stoat idol": ("bonded: +12% to lightning resistance",),
    "carved cunning": ("bonded: 8% increased deflection rating",),
    "carved majesty": ("bonded: 5% increased spirit",),
    "carved mischief": ("bonded: 25% increased stun threshold",),
}
_ALL_BODY_ARMOUR_IDOL_BONDED = frozenset(
    line for lines in _BODY_ARMOUR_IDOL_BONDED_LINES.values() for line in lines
)


def _detect_and_fix_2401_spirit(worker: Any, *, auto_fix: bool) -> tuple[list[dict[str, Any]], list[str]]:
    """Detect (#2401) false-negative Spirit caused by inactive weapon-set aura/persistent groups."""
    fixups: list[dict[str, Any]] = []
    warnings: list[str] = []
    try:
        stats = (worker.call("get_stats", {}) or {}).get("stats") or {}
        ws_state = worker.call("get_weapon_set_state", {}) or {}
        skills = worker.call("list_skills", {}) or {}
    except (RuntimeError, OSError, ValueError) as exc:
        _LOG.debug("Post-load #2401 Spirit check skipped: %s", exc)
        return fixups, warnings

    spirit_total = float(stats.get("Spirit") or 0)
    spirit_unres = float(stats.get("SpiritUnreserved") if stats.get("SpiritUnreserved") is not None else spirit_total)
    if spirit_unres >= 0:
        return fixups, warnings

    active_ws = 2 if ws_state.get("useSecondWeaponSet") else 1
    ws_groups = ws_state.get("skillWeaponSets") or []
    groups = skills.get("groups") or []
    off_set_indices: list[dict[str, Any]] = []

    for idx, g_ws in enumerate(ws_groups, 1):
        if not isinstance(g_ws, dict) or not g_ws.get("enabled"):
            continue
        grp_info = groups[idx - 1] if idx - 1 < len(groups) else {}
        slot_name = str(grp_info.get("slot") or "")
        set1 = g_ws.get("set1")
        set2 = g_ws.get("set2")
        eg1 = g_ws.get("gem1EnableGlobal1")
        eg2 = g_ws.get("gem1EnableGlobal2")

        is_off_slot = (active_ws == 1 and "Swap" in slot_name) or (
            active_ws == 2 and slot_name in ("Weapon 1", "Weapon 2")
        )
        is_off_binding = (
            (active_ws == 1 and set1 is False and set2 is True)
            or (active_ws == 2 and set2 is False and set1 is True)
            or (active_ws == 1 and eg1 is False and eg2 is True)
            or (active_ws == 2 and eg2 is False and eg1 is True)
        )
        if is_off_slot or is_off_binding:
            off_set_indices.append(
                {
                    "index": idx,
                    "label": str(g_ws.get("label") or grp_info.get("label") or f"Group #{idx}"),
                    "slot": slot_name,
                    "reason": "off_weapon_set_slot" if is_off_slot else "off_weapon_set_binding",
                }
            )

    if not off_set_indices:
        is_wegame = False
        try:
            notes_raw = str((worker.call("get_notes", {}) or {}).get("text") or "")
            is_wegame = "WeGame PoE2 CN Import" in notes_raw
        except (RuntimeError, OSError, ValueError) as exc:
            _LOG.debug("Post-load negative-Spirit notes check skipped: %s", exc)
        fixups.append(
            {
                "issue": "spirit_negative_active_set",
                "kind": "negative_spirit_active_set",
                "activeWeaponSet": active_ws,
                "spiritTotal": spirit_total,
                "spiritUnreserved": spirit_unres,
                "isWeGameImport": is_wegame,
                "autoFixed": False,
            }
        )
        if is_wegame:
            warnings.append(
                f"[spirit-negative] SpiritUnreserved={spirit_unres:.0f} (Spirit={spirit_total:.0f}): "
                "WeGame API 不导出常驻精魂开关态，请核对已启用光环。"
            )
        else:
            warnings.append(
                f"[spirit-negative] SpiritUnreserved={spirit_unres:.0f} (Spirit={spirit_total:.0f}): "
                "主武器套常驻精魂为负，请核对已启用光环。"
            )
        return fixups, warnings

    disabled_groups: list[dict[str, Any]] = []
    after_unres = spirit_unres
    if auto_fix:
        for cand in off_set_indices:
            try:
                worker.call("set_group", {"index": cand["index"], "enabled": False})
                disabled_groups.append(cand)
            except (RuntimeError, OSError, ValueError) as exc:
                _LOG.debug("Failed to disable off-set group #%s: %s", cand["index"], exc)
                continue
        if disabled_groups:
            after_stats = (worker.call("get_stats", {}) or {}).get("stats") or {}
            after_unres = float(after_stats.get("SpiritUnreserved") or after_unres)

    fixups.append(
        {
            "issue": "#2401",
            "kind": "false_negative_spirit_offset_aura",
            "activeWeaponSet": active_ws,
            "spiritUnreservedBefore": spirit_unres,
            "spiritUnreservedAfter": after_unres,
            "detectedGroups": off_set_indices,
            "autoFixed": bool(disabled_groups),
            "disabledGroups": disabled_groups,
        }
    )
    if disabled_groups:
        warnings.append(
            f"[#2401] Disabled {len(disabled_groups)} inactive weapon-set aura/persistent group(s) "
            f"(SpiritUnreserved {spirit_unres:.0f} -> {after_unres:.0f})."
        )
    else:
        warnings.append(
            f"[#2401] Detected {len(off_set_indices)} inactive weapon-set aura/persistent group(s) "
            f"causing negative SpiritUnreserved ({spirit_unres:.0f})."
        )
    return fixups, warnings


def _detect_and_fix_2536_main_skill(worker: Any, *, auto_fix: bool) -> tuple[list[dict[str, Any]], list[str]]:
    """Detect (#2536) 0-DPS main skill group or wrong statSetIndex (e.g. aura group #1 or Tempest Bell statSets[1])."""
    fixups: list[dict[str, Any]] = []
    warnings: list[str] = []
    caps = getattr(worker, "caps", None) or {}
    if not caps.get("deepAuditProbe"):
        return fixups, warnings
    try:
        res = worker.call("select_best_main_skill", {"apply": bool(auto_fix)}) or {}
    except (RuntimeError, OSError, ValueError) as exc:
        _LOG.debug("Post-load #2536 main-skill check skipped: %s", exc)
        return fixups, warnings
    if res.get("changed") or res.get("recommended"):
        fixups.append(
            {
                "issue": "#2536",
                "kind": "smart_main_skill_stat_set",
                "applied": bool(res.get("applied")),
                "beforeGroup": res.get("beforeGroup"),
                "afterGroup": res.get("afterGroup"),
                "beforeStatSet": res.get("beforeStatSet"),
                "afterStatSet": res.get("afterStatSet"),
                "skillName": res.get("skillName"),
                "statSetLabel": res.get("statSetLabel"),
                "beforeDps": res.get("beforeDps", 0),
                "afterDps": res.get("afterDps", 0),
            }
        )
        warnings.append(
            f"[#2536] Main skill calibrated to group #{res.get('afterGroup')} "
            f"`{res.get('skillName')}` (statSet={res.get('afterStatSet')}, "
            f"DPS {res.get('beforeDps', 0):.0f} -> {res.get('afterDps', 0):.0f})."
        )
    return fixups, warnings


def fetch_clean_notes(worker: Any) -> dict[str, Any]:
    """Read author Notes from PoB2 and strip PoB colour codes (`^xRRGGBB`, `^0..^9`)."""
    try:
        res = worker.call("get_notes", {}) or {}
    except (RuntimeError, OSError, ValueError) as exc:
        _LOG.debug("Could not fetch build notes: %s", exc)
        return {"text": "", "rawLength": 0, "hasNotes": False}
    raw_text = str(res.get("text") or "")
    clean = strip_pob_color_codes(raw_text)
    lines = [ln for ln in clean.splitlines() if ln.strip()]
    return {
        "text": clean,
        "preview": "\n".join(lines[:12]),
        "lineCount": len(lines),
        "rawLength": len(raw_text),
        "hasNotes": bool(clean),
    }


def _is_idol_socketable_name(rune_name: str) -> bool:
    key = fold_han(rune_name.strip()).lower()
    if not key:
        return False
    if key in _KNOWN_IDOL_KEYS:
        return True
    return bool(re.search(r"\bidol\b", key)) or "魔偶" in key or "雕像" in key


@dataclass(frozen=True)
class _BondedPartition:
    has_fox_idol_on_body_armour: bool
    has_rune_header: bool
    idol_runes: list[str]
    non_idol_runes: list[str]
    local_idol_bonded_lines: list[str]
    inactive_bonded_lines: list[str]
    cleaned_raw: str


def _partition_item_bonded_lines(slot_name: str, raw: str) -> _BondedPartition:
    """Partition ``Bonded:`` lines into Fox Idol Body Armour active-in-game vs truly inactive lines."""
    lines = raw.replace("\r\n", "\n").replace("\r", "\n").splitlines()
    rune_headers = [
        m.group(1).strip()
        for ln in lines
        if (m := _RUNE_HDR_RE.match(ln.strip())) and m.group(1).strip()
    ]
    has_rune_header = bool(rune_headers)
    idol_runes = [r for r in rune_headers if _is_idol_socketable_name(r)]
    non_idol_runes = [r for r in rune_headers if not _is_idol_socketable_name(r)]
    is_body_armour = slot_name.strip().lower() == "body armour"
    has_fox_idol = is_body_armour and (
        any(fold_han(r.strip()).lower() in _FOX_IDOL_KEYS for r in rune_headers)
        or any(rx.search(raw) for rx in _FOX_IDOL_ENABLER_RES)
    )
    socketed_idol_bonded = {
        bl
        for r in idol_runes
        for bl in _BODY_ARMOUR_IDOL_BONDED_LINES.get(fold_han(r.strip()).lower(), ())
    }

    local_idol_bonded: list[str] = []
    inactive_bonded: list[str] = []
    out_lines: list[str] = []
    impl_idx: int | None = None
    impl_count: int | None = None
    impl_removed = 0
    seen_after_impl = 0

    for ln in lines:
        stripped = ln.strip()
        m_imp = _IMPLICITS_HDR_RE.match(stripped)
        if m_imp:
            impl_idx = len(out_lines)
            impl_count = int(m_imp.group(1))
            out_lines.append(ln)
            continue
        if _BONDED_LINE_RE.search(stripped):
            is_local_idol = False
            if has_fox_idol:
                norm = re.sub(r"\s+", " ", _LEADING_BRACE_TAGS_RE.sub("", stripped)).lower()
                if has_rune_header:
                    if not non_idol_runes or norm in socketed_idol_bonded or norm in _ALL_BODY_ARMOUR_IDOL_BONDED:
                        is_local_idol = True
                else:
                    is_local_idol = True
            if is_local_idol:
                local_idol_bonded.append(stripped)
                if impl_count is not None and seen_after_impl < impl_count:
                    seen_after_impl += 1
                out_lines.append(ln)
            else:
                inactive_bonded.append(stripped)
                if impl_count is not None and seen_after_impl < impl_count:
                    impl_removed += 1
                    seen_after_impl += 1
            continue
        if impl_count is not None and seen_after_impl < impl_count and stripped:
            seen_after_impl += 1
        out_lines.append(ln)

    if impl_idx is not None and impl_count is not None and impl_removed > 0:
        out_lines[impl_idx] = f"Implicits: {max(0, impl_count - impl_removed)}"
    return _BondedPartition(
        has_fox_idol_on_body_armour=has_fox_idol,
        has_rune_header=has_rune_header,
        idol_runes=idol_runes,
        non_idol_runes=non_idol_runes,
        local_idol_bonded_lines=local_idol_bonded,
        inactive_bonded_lines=inactive_bonded,
        cleaned_raw="\n".join(out_lines),
    )


def _strip_bonded_lines_from_item_raw(raw: str, *, slot_name: str = "") -> tuple[str, list[str]]:
    """Strip inactive ``Bonded:`` mod lines from raw item text while preserving Fox Idol Body Armour Idols."""
    part = _partition_item_bonded_lines(slot_name, raw)
    return part.cleaned_raw, list(part.inactive_bonded_lines)


def _detect_and_sanitize_non_shaman_bonded_runes(
    worker: Any,
    *,
    auto_fix: bool,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Detect (and strip when unbacked by Rune: header) inactive ``Bonded:`` lines on non-Shaman builds."""
    fixups: list[dict[str, Any]] = []
    warnings: list[str] = []
    try:
        info = worker.call("get_build_info", {}) or {}
    except (RuntimeError, OSError, ValueError) as exc:
        _LOG.debug("Non-Shaman bonded check skipped (get_build_info): %s", exc)
        return fixups, warnings
    asc = str(info.get("ascendClassName") or "").strip()
    if asc.lower() == "shaman":
        return fixups, warnings

    try:
        xml_res = worker.call("save_xml", {}) or {}
    except (RuntimeError, OSError, ValueError) as exc:
        _LOG.debug("Non-Shaman bonded check skipped (save_xml): %s", exc)
        return fixups, warnings
    xml_text = xml_res.get("xml")
    if not isinstance(xml_text, str) or "Bonded:" not in xml_text:
        return fixups, warnings

    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return fixups, warnings
    items_el = root.find("Items")
    if items_el is None:
        return fixups, warnings

    equipped_slot_by_id: dict[int, str] = {}
    for slot_el in items_el.iter("Slot"):
        sname = (slot_el.attrib.get("name") or "").strip()
        try:
            iid = int(slot_el.attrib.get("itemId") or 0)
        except ValueError:
            iid = 0
        if sname and iid > 0 and iid not in equipped_slot_by_id:
            equipped_slot_by_id[iid] = sname

    affected: list[dict[str, Any]] = []
    fox_idol_unsimulated: list[dict[str, object]] = []
    stripped_slots: list[str] = []
    for item_el in items_el.findall("Item"):
        try:
            iid = int(item_el.attrib.get("id") or 0)
        except ValueError:
            continue
        slot_name = equipped_slot_by_id.get(iid)
        if not slot_name:
            continue
        raw_txt = (item_el.text or "").strip()
        if "Bonded:" not in raw_txt:
            continue
        part = _partition_item_bonded_lines(slot_name, raw_txt)
        if part.has_fox_idol_on_body_armour and part.local_idol_bonded_lines:
            fox_idol_unsimulated.append(
                {
                    "slot": slot_name,
                    "itemId": iid,
                    "idolRunes": part.idol_runes,
                    "localIdolBondedLines": part.local_idol_bonded_lines,
                }
            )
        removed = list(part.inactive_bonded_lines)
        if not removed:
            continue
        has_rune_header = part.has_rune_header
        cleaned_raw = part.cleaned_raw
        sanitized = False
        if auto_fix and not has_rune_header:
            try:
                worker.call("add_item", {"raw": cleaned_raw, "slotName": slot_name})
                sanitized = True
                stripped_slots.append(slot_name)
            except Exception:
                sanitized = False
        affected.append(
            {
                "slot": slot_name,
                "itemId": iid,
                "bondedLines": removed,
                "hasRuneHeader": has_rune_header,
                "stripped": sanitized,
                "gatedByEngine": has_rune_header and not sanitized,
            }
        )

    if fox_idol_unsimulated:
        total_local = 0
        idols_seen: list[str] = []
        for entry in fox_idol_unsimulated:
            lines_obj = entry["localIdolBondedLines"]
            if isinstance(lines_obj, list):
                total_local += len(lines_obj)
            idols_obj = entry["idolRunes"]
            if isinstance(idols_obj, list):
                for idol in idols_obj:
                    if isinstance(idol, str) and idol not in idols_seen:
                        idols_seen.append(idol)
        fixups.append(
            {
                "issue": "fox_idol_bonded_unsimulated",
                "kind": "fox_idol_body_armour_bonded_unsimulated",
                "ascendClassName": asc or "None",
                "affectedItems": fox_idol_unsimulated,
                "autoFixed": False,
            }
        )
        idol_summary = f" ({', '.join(idols_seen)})" if idols_seen else ""
        warnings.append(
            f"[fox-idol-bonded-unsimulated] [PoB2未模拟] Non-Shaman build ({asc or 'None'}) sockets Fox Idol in "
            f"Body Armour{idol_summary}: in-game this activates Bonded modifiers of all Idols socketed in Body Armour "
            f"({total_local} line(s); preserved on load, not stripped), but upstream PoB2 0.23.1 does not yet "
            "simulate local Idol Bonded activation."
        )

    if not affected:
        return fixups, warnings
    fixups.append(
        {
            "issue": "non_shaman_bonded_runes",
            "kind": "inactive_bonded_rune_lines",
            "ascendClassName": asc or "None",
            "affectedItems": affected,
            "strippedSlots": stripped_slots,
        }
    )
    warnings.append(
        f"[bonded-non-shaman] Non-Shaman build ({asc or 'None'}) has inactive `Bonded:` rune line(s) on "
        f"{len(affected)} equipped item(s) — Bonded modifiers require Shaman's 'Wisdom of the Maji' "
        f"(CanUseBondedModifiers){f'; stripped explicit lines on {stripped_slots}' if stripped_slots else ' (gated off by engine)'}."
    )
    return fixups, warnings


def apply_post_load_fixups(worker: Any, *, auto_fix: bool = True) -> dict[str, Any]:
    """Run #2401 Spirit check, #2536 main-skill/statSet calibration, non-Shaman Bonded check, res-override check, and Notes."""
    fixups: list[dict[str, Any]] = []
    warnings: list[str] = []

    f1, w1 = _detect_and_fix_2401_spirit(worker, auto_fix=auto_fix)
    fixups.extend(f1)
    warnings.extend(w1)

    f2, w2 = _detect_and_fix_2536_main_skill(worker, auto_fix=auto_fix)
    fixups.extend(f2)
    warnings.extend(w2)

    f3, w3 = _detect_and_sanitize_non_shaman_bonded_runes(worker, auto_fix=auto_fix)
    fixups.extend(f3)
    warnings.extend(w3)

    res_scan = detect_worker_res_override_lines(worker)
    if res_scan["matches"]:
        fixups.append(
            {
                "issue": "res_override_lines",
                "kind": "asymmetric_resistance_is_lines",
                "affectedElements": res_scan["affectedElements"],
                "affectedSlots": res_scan["affectedSlots"],
                "matches": res_scan["matches"],
            }
        )
        warnings.extend(res_scan["warnings"])

    notes = fetch_clean_notes(worker)
    return {"fixups": fixups, "warnings": warnings, "notes": notes}


__all__ = [
    "apply_post_load_fixups",
    "detect_worker_res_override_lines",
    "fetch_clean_notes",
    "scan_res_override_lines_in_items",
    "strip_pob_color_codes",
]
