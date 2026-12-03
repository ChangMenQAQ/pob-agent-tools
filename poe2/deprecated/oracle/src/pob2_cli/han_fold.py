# SPDX-License-Identifier: GPL-3.0-only
"""Traditional -> Simplified Chinese character fold for PoE2 search matching (L0 pure module).

The table is ``poe2/assets/data/han_fold.json``: Unicode Unihan_Variants.txt (kSimplifiedVariant),
Unicode 18.0.0 (Unicode License v3), plus PoE term overrides.
"""

from __future__ import annotations

import json
import unicodedata

from .game_profile import bundled_asset_path

_PUNCT_FOLD = str.maketrans({
    "’": "'",
    "‘": "'",
    "“": '"',
    "”": '"',
    "–": "-",
    "—": "-",
    "－": "-",
    "．": "·",
    "・": "·",
})


def _load_han_fold() -> dict[int, str]:
    """Read ``data/han_fold.json``, the fold table the Lua side and the TS core table share."""
    raw: object = json.loads(bundled_asset_path("data", "han_fold.json").read_text(encoding="utf-8"))
    entries = raw.get("entries") if isinstance(raw, dict) else None
    if not isinstance(entries, dict) or not entries:
        raise RuntimeError("PoE2 asset data/han_fold.json has no 'entries' table")
    return {ord(str(t)): str(s) for t, s in entries.items()}


HAN_FOLD: dict[int, str] = _load_han_fold()


def fold_han(text: str | None) -> str:
    """Fold Traditional Chinese characters to Simplified so both scripts compare equal."""
    return str(text).translate(HAN_FOLD) if text else ""


def fold_search_text(text: str | None) -> str:
    """Fold diacritics (NFKD), curly punctuation, case, and Traditional Chinese for matching."""
    if not text:
        return ""
    decomposed = unicodedata.normalize("NFKD", str(text))
    stripped = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    return stripped.translate(_PUNCT_FOLD).lower().translate(HAN_FOLD)
