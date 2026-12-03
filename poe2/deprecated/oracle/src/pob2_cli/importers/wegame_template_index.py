# SPDX-License-Identifier: GPL-3.0-only
"""Skeleton-based CN/TW -> EN stat template index for WeGame imports (L1)."""

from __future__ import annotations

import re
from dataclasses import dataclass

from ..han_fold import fold_han

_RICH_LINK_RE = re.compile(r"\[[^\]|]+\|([^\]]+)\]|\[([^\]]+)\]")
_ROLL_RANGE_RE = re.compile(r" \(([0-9.+\-]+)\)")
_SLOT_RE = re.compile(r"\{(\d+)\}")
_RANGE_NUM_RE = re.compile(r"(\d+(?:\.\d+)?)\s*[-–~至到]\s*(\d+(?:\.\d+)?)")
_NUM_OR_TOKEN_RE = re.compile(r"__RNG__|[+-]?\d+(?:\.\d+)?")
_PLUS_SPACE_RE = re.compile(r"[+\s]+")
_LEADING_TO_RE = re.compile(r"^\d+(?:\.\d+)?%?\s+to\s+", re.IGNORECASE)
_LOCAL_PREFIX_RE = re.compile(r"^(?:该装备的|此物品的|此装备的|该物品的)")
_PUNCT_TRANS = str.maketrans({"，": ",", "：": ":", "（": "(", "）": ")", "％": "%", "、": ","})


def strip_dup_sign(text: str) -> str:
    """Collapse duplicate leading signs (`++15` -> `+15`, `+-15` -> `-15`)."""
    return text.replace("++", "+").replace("+-", "-").replace("-+", "-")


def build_stat_skeleton(text: str) -> tuple[str, list[str]]:
    """Normalize a CN/TW stat line into a `#` placeholder skeleton and extracted numeric values."""
    cleaned = _RICH_LINK_RE.sub(lambda m: m.group(1) or m.group(2) or "", text)
    cleaned = _ROLL_RANGE_RE.sub(lambda m: "" if "-" in m.group(1) else m.group(0), cleaned)
    folded = fold_han(cleaned).strip()
    vals: list[str] = []
    if "{" in folded and _SLOT_RE.search(folded):
        pat = _SLOT_RE.sub("#", folded)
    else:
        range_vals: list[str] = []

        def _mark_range(m: re.Match[str]) -> str:
            range_vals.extend((m.group(1), m.group(2)))
            return "__RNG__-__RNG__"

        marked = _RANGE_NUM_RE.sub(_mark_range, folded)
        r_idx = 0

        def _collect_tok(m: re.Match[str]) -> str:
            nonlocal r_idx
            tok = m.group(0)
            if tok == "__RNG__":
                vals.append(range_vals[r_idx])
                r_idx += 1
            else:
                vals.append(tok)
            return "#"

        pat = _NUM_OR_TOKEN_RE.sub(_collect_tok, marked)
    pat = _PLUS_SPACE_RE.sub("", pat).lower().translate(_PUNCT_TRANS)
    return pat, vals


@dataclass(frozen=True, slots=True)
class _TemplateEntry:
    en_tmpl: str
    mode: str
    slot_order: tuple[int, ...]


class WeGameStatTemplateIndex:
    """Skeleton-based CN/TW -> EN stat template index fed by `poe2_craft_l10n.json.gz`."""

    def __init__(self) -> None:
        self._by_pat: dict[str, _TemplateEntry] = {}

    def register(self, zh_tmpl: str, en_tmpl: str, *, overwrite: bool = False) -> None:
        if not zh_tmpl or not en_tmpl:
            return
        pat, _ = build_stat_skeleton(zh_tmpl)
        if not pat or (not overwrite and pat in self._by_pat):
            return
        slots = tuple(int(x) for x in _SLOT_RE.findall(zh_tmpl))
        if slots:
            self._by_pat[pat] = _TemplateEntry(en_tmpl=en_tmpl, mode="indexed", slot_order=slots)
        elif "#" in zh_tmpl and "#" in en_tmpl:
            self._by_pat[pat] = _TemplateEntry(en_tmpl=en_tmpl, mode="hash", slot_order=())
        else:
            self._by_pat[pat] = _TemplateEntry(en_tmpl=en_tmpl, mode="literal", slot_order=())

    def _render(self, entry: _TemplateEntry, vals: list[str]) -> str | None:
        if entry.mode == "indexed":
            if len(vals) != len(entry.slot_order):
                return None
            by_slot = {s: v for s, v in zip(entry.slot_order, vals, strict=True)}
            out = _SLOT_RE.sub(lambda m: by_slot.get(int(m.group(1)), "0"), entry.en_tmpl)
        elif entry.mode == "hash":
            it = iter(vals)
            out = re.sub(r"#", lambda _m: next(it, "#"), entry.en_tmpl)
        else:
            out = entry.en_tmpl
        out = strip_dup_sign(out)
        if _LEADING_TO_RE.match(out):
            out = f"+{out}"
        return out

    def _lookup_once(self, folded_line: str) -> str | None:
        pat, vals = build_stat_skeleton(folded_line)
        entry = self._by_pat.get(pat)
        return self._render(entry, vals) if entry is not None else None

    def translate(self, folded_line: str) -> str | None:
        direct = self._lookup_once(folded_line)
        if direct is not None:
            return direct
        stripped = _LOCAL_PREFIX_RE.sub("", folded_line).strip()
        if stripped and stripped != folded_line:
            return self._lookup_once(stripped)
        return None


__all__ = [
    "WeGameStatTemplateIndex",
    "build_stat_skeleton",
    "strip_dup_sign",
]
