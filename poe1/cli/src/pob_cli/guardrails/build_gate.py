# SPDX-License-Identifier: GPL-3.0-or-later
"""Gates 1-3: Build XML, bidirectional URL, and engine root cross-game isolation."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from ..errors import CrossGameHallucinationError
from .warnings import GAME_ID

_XML_NOTES_STRIP_RE = re.compile(r"<Notes\b[^>]*>[\s\S]*?</Notes>", re.IGNORECASE)
_XML_ROOT_TAG_RE = re.compile(r"<\s*(PathOfBuilding2?)\b")
_XML_TREE_VER_RE = re.compile(r'\btreeVersion\s*=\s*["\']([^"\']+)["\']')
_XML_TARGET_VER_RE = re.compile(r'\btargetVersion\s*=\s*["\']([^"\']+)["\']')
_XML_CLASS_RE = re.compile(r'<\s*Build\b[^>]*\bclassName\s*=\s*["\']([^"\']+)["\']')
_XML_SLOT_RE = re.compile(r'<\s*Slot\b[^>]*\bname\s*=\s*["\']([^"\']+)["\']')

POE1_ONLY_CLASSES = frozenset({"marauder", "duelist", "shadow", "templar", "scion"})
_POE1_BUILD_REMEDIATION = "Load a PoE1 build (`<PathOfBuilding>`, treeVersion `3_*`, a PoE1 class)."

POE2_ONLY_CLASSES = frozenset({"warrior", "monk", "mercenary", "sorceress", "huntress", "druid"})


def validate_build_xml(
    xml_text: str,
    *,
    expected_game: str = GAME_ID,
) -> None:
    """Hard-block cross-game PoB2 vs PoB1 XML builds before touching Lua `import_code`."""
    cleaned = _XML_NOTES_STRIP_RE.sub("", (xml_text or "").lstrip("\ufeff").strip())
    if not cleaned.startswith("<"):
        return

    root_m = _XML_ROOT_TAG_RE.search(cleaned[:1024])
    root_tag = root_m.group(1) if root_m else None
    tree_versions = _XML_TREE_VER_RE.findall(cleaned)
    target_versions = _XML_TARGET_VER_RE.findall(cleaned)
    class_m = _XML_CLASS_RE.search(cleaned[:4096])
    class_name = class_m.group(1).strip().lower() if class_m else ""
    slots = _XML_SLOT_RE.findall(cleaned)

    if expected_game == "poe1":
        _validate_xml_for_poe1(root_tag, tree_versions, target_versions, class_name, slots)


def _validate_xml_for_poe1(
    root_tag: str | None,
    tree_versions: list[str],
    target_versions: list[str],
    class_name: str,
    slots: list[str],
) -> None:
    if root_tag == "PathOfBuilding2":
        tv_note = f" (treeVersion={tree_versions[0]!r})" if tree_versions else ""
        raise CrossGameHallucinationError(
            game="poe1",
            detected_game="poe2",
            trigger=f"<PathOfBuilding2>{tv_note}",
            error=(
                f"Build XML uses PoE2 root `<PathOfBuilding2>`{tv_note}; "
                "`pob` only supports PoE1 `<PathOfBuilding>` builds."
            ),
            remediation=_POE1_BUILD_REMEDIATION,
            rule_id="XML_POE2_ROOT_IN_POB1",
        )
    for tv in tree_versions:
        if re.match(r"^0_\d+", tv.strip()):
            raise CrossGameHallucinationError(
                game="poe1",
                detected_game="poe2",
                trigger=f'treeVersion="{tv}"',
                error=f"Build uses PoE2 version `{tv}` (PoE1 uses `3_*`).",
                remediation=_POE1_BUILD_REMEDIATION,
                rule_id="XML_POE2_TREE_IN_POB1",
            )
    for tv in target_versions:
        if re.match(r"^0_\d+", tv.strip()):
            raise CrossGameHallucinationError(
                game="poe1",
                detected_game="poe2",
                trigger=f'targetVersion="{tv}"',
                error=f"Build uses PoE2 targetVersion `{tv}` (PoE1 uses `3_0`).",
                remediation=_POE1_BUILD_REMEDIATION,
                rule_id="XML_POE2_TREE_IN_POB1",
            )
    if class_name in POE2_ONLY_CLASSES:
        raise CrossGameHallucinationError(
            game="poe1",
            detected_game="poe2",
            trigger=f'className="{class_name}"',
            error=f"Build uses PoE2-only class `{class_name}`.",
            remediation=_POE1_BUILD_REMEDIATION,
            rule_id="XML_POE2_CLASS_IN_POB1",
        )
    for sl in slots:
        if sl in ("Charm 1", "Charm 2", "Charm 3"):
            raise CrossGameHallucinationError(
                game="poe1",
                detected_game="poe2",
                trigger=f'Slot name="{sl}"',
                error=f"Build XML contains PoE2 belt slot `{sl}`.",
                remediation=_POE1_BUILD_REMEDIATION,
                rule_id="XML_POE2_SLOT_IN_POB1",
            )


# ---------------------------------------------------------------------------
# Gate 2: Bidirectional URL Domain & Path Gate (`validate_url`)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class UrlGateRule:
    rule_id: str
    belongs_to: str
    pattern: re.Pattern[str]
    label: str
    counterpart_hint: str


URL_GATE_RULES: tuple[UrlGateRule, ...] = (
    UrlGateRule(
        rule_id="URL_POE2_POE2DB",
        belongs_to="poe2",
        pattern=re.compile(r"^(?:https?://)?(?:www\.|cdn\.)?poe2db\.tw(?=[/?#:]|$)", re.IGNORECASE),
        label="poe2db.tw (PoE2 Database)",
        counterpart_hint="Use `https://poedb.tw/...` (`pob poedb`) for PoE1.",
    ),
    UrlGateRule(
        rule_id="URL_POE2_NINJA",
        belongs_to="poe2",
        pattern=re.compile(
            # The optional segment is poe.ninja's language prefix (poe.ninja/zh-tw/poe2/...).
            r"^(?:https?://)?(?:(?:www\.)?poe\.ninja/(?:[a-z]{2}(?:-[a-z]{2})?/)?poe2(?=[/?#]|$)|(?:www\.)?poe2\.ninja(?=[/?#:]|$))",
            re.IGNORECASE,
        ),
        label="poe.ninja/poe2 (PoE2)",
        counterpart_hint="Use `https://poe.ninja/poe1/...` for PoE1.",
    ),
    UrlGateRule(
        rule_id="URL_POE2_TRADE2",
        belongs_to="poe2",
        pattern=re.compile(
            r"^(?:https?://)?(?:[a-z0-9-]+\.)?pathofexile\.com/(?:api/)?trade2(?=[/?#]|$)",
            re.IGNORECASE,
        ),
        label="pathofexile.com/trade2 (PoE2 Trade)",
        counterpart_hint="Use `/trade/` (`pob trade`) for PoE1.",
    ),
    UrlGateRule(
        rule_id="URL_POE2_OFFICIAL_SITE",
        belongs_to="poe2",
        pattern=re.compile(r"^(?:https?://)?(?:[a-z0-9-]+\.)?pathofexile2\.com(?=[/?#:]|$)", re.IGNORECASE),
        label="pathofexile2.com (PoE2 Official Site)",
        counterpart_hint="Use `https://www.pathofexile.com/...` for PoE1.",
    ),
    UrlGateRule(
        rule_id="URL_POE2_WIKI",
        belongs_to="poe2",
        pattern=re.compile(r"^(?:https?://)?(?:www\.)?poe2wiki\.net(?=[/?#:]|$)", re.IGNORECASE),
        label="poe2wiki.net (PoE2 Wiki)",
        counterpart_hint="Use `poewiki.net` (`pob wiki`) for PoE1.",
    ),
    UrlGateRule(
        rule_id="URL_POE2_MAXROLL",
        belongs_to="poe2",
        pattern=re.compile(r"^(?:https?://)?(?:www\.)?maxroll\.gg/poe2(?=[/?#]|$)", re.IGNORECASE),
        label="maxroll.gg/poe2 (PoE2)",
        counterpart_hint="Use `maxroll.gg/poe` for PoE1.",
    ),
    UrlGateRule(
        rule_id="URL_POE2_MOBALYTICS",
        belongs_to="poe2",
        pattern=re.compile(r"^(?:https?://)?(?:www\.)?mobalytics\.gg/poe-2(?=[/?#]|$)", re.IGNORECASE),
        label="mobalytics.gg/poe-2 (PoE2)",
        counterpart_hint="Use `mobalytics.gg/poe` for PoE1.",
    ),
    UrlGateRule(
        rule_id="URL_POE2_URI_SCHEME",
        belongs_to="poe2",
        pattern=re.compile(r"^pob2:(?://|[/\\])", re.IGNORECASE),
        label="pob2:// protocol URI (PoE2)",
        counterpart_hint="Use `pob://` URIs for PoE1.",
    ),
)


def validate_url(
    text: str,
    *,
    expected_game: str = GAME_ID,
) -> None:
    """Block cross-game URLs in `load`, `compare`, `poedb`, `wiki`, `price`, `trade`, or `import_tree_url`."""
    cand = (text or "").strip()
    if not cand:
        return
    for rule in URL_GATE_RULES:
        if rule.belongs_to != expected_game and rule.pattern.search(cand):
            raise CrossGameHallucinationError(
                game=expected_game,
                detected_game=rule.belongs_to,
                trigger=cand,
                error=f"URL matches {rule.label}, which belongs to {rule.belongs_to.upper()}.",
                remediation=rule.counterpart_hint,
                rule_id=rule.rule_id,
            )


# ---------------------------------------------------------------------------
# Gate 3: Engine Root Isolation Gate (`validate_engine_root`)
# ---------------------------------------------------------------------------


def validate_engine_root(
    path: Path | None,
    *,
    expected_game: str = GAME_ID,
    source_label: str = "POB_ROOT",
) -> None:
    """Block an engine directory that contains ONLY the wrong game's subdirectory."""
    if path is None:
        return
    p = Path(path)
    if not p.exists():
        return
    if expected_game == "poe1" and (p / "PoE2").is_dir() and not (p / "PoE1").is_dir():
        raise CrossGameHallucinationError(
            game="poe1",
            detected_game="poe2",
            trigger=f"{source_label}={p}",
            error=f"Engine directory `{p}` contains `PoE2/` only and has no `PoE1/` subdirectory.",
            remediation=(
                "Point `POB_ROOT` to a PoE1 PobTools directory or run `pob bootstrap`."
            ),
            equivalent_command="pob bootstrap",
            rule_id="ENV_POE2_ENGINE_IN_POB1",
        )
