# PoE2 Build I/O, Audit, CoW What-If, Solvers & Lifecycle Reference

## 1. Input Hygiene & Build I/O
- **Long Share Codes / XML**: NEVER copy or rewrite a pasted long share code into a file or pass a huge raw code inline on the command line (burns context tokens and can hit Windows `WinError 206`). Instead ask the user for a share URL (`pobb.in`, `poe2db.tw`, `poe.ninja/poe2`, `maxroll`, WeGame) or have them save it to a local file and pass the path directly:
  - `pob2 load build.xml` / `pob2 load code.txt` (local XML, PoB2 code, or WeGame JSON file)
  - `pob2 import <url-or-file> --load [--xml-out out.xml]`
- **File-Not-Found Single-Try Stop**: If a local XML/code file path does not exist (`not found` / `POE2-FILE-NOT-FOUND`), stop after **1 attempt**, report the missing file directly, and ask the user for the valid path — never retry or fabricate numbers.
- **WeGame CN Import Warnings**: When importing CN WeGame share links/JSON, always disclose `warnings` verbatim (missing passive nodes, main skill calibration, rune stat thresholds, API omissions); never claim a lossless import.
- **Item Clipboard Input**: `pob2 item inspect --file -`, `pob2 craft inspect --file -`, and `pob2 craft next --file -` accept `-` for stdin.
- **Core Read Commands & Projection**:
  ```powershell
  pob2 load <source> [--target main|ref]
  pob2 import <source> [--load] [--xml-out out.xml] [--target main|ref]
  pob2 diagnose [--target main] [--overcap 20] [--chaos-floor 0] [--node-power] [--section S] [--fields F]
  pob2 summary [--target main] [--section S] [--fields F]     # Fast snapshot with PoB2 patch stamp
  pob2 audit [--target main] [--overcap 20] [--chaos-floor 0] [--section S] [--fields F]
  pob2 compare [REF_SOURCE] [--ref-target ref] [--target main] [--section S] [--fields F]
  pob2 diff <source> [--target main]                          # Structural diff against another source
  pob2 items [--slot S] | pob2 skills | pob2 tree | pob2 config | pob2 notes | pob2 export [--xml]
  pob2 ground "<kw>" [--category C] [--limit 10]              # <15ms daemon-free grounding
  ```
- `--section <s1,s2>` and `--fields <p1,p2>` project core read responses; invalid field paths fail fast with exit `1` (`POE2-INVALID-FIELD`).

## 2. CoW Zero-Residue What-If
All `what-if` subcommands execute inside an in-memory CoW snapshot and roll back by default (`applied=false`; original build/level remains unchanged). Pass `--apply` to persist the mutation, and use `pob2 undo` / `pob2 redo` to revert. No-op mutations fail fast (`POE2-NO-OP`, exit `1`) instead of silently reporting zero delta.
- **`restoreFallback` Honest Disclosure**: If `what-if` returns a non-empty `restoreFallback` (CoW verification detected residual drift and restored the baseline by `re-importing the build`), you MUST relay that `restoreFallback` / re-import recovery note verbatim to the user — never omit it.
```powershell
pob2 what-if equip --slot "Weapon 1" (--item-text "<txt>" | --item-file f | --unequip) [--weapon-swap true|false] [--apply]
# Shorthand unequip: pob2 what-if equip --unequip "Body Armour"
pob2 what-if tree --tree-node <id> [--alloc-mode 0|1|2] [--isolated-node] [--attribute-node <id> --attribute str|dex|int] [--apply]
pob2 what-if skill --gem-group G [--gem-index I] [--gem-level N] [--gem-quality Q] [--gem-enabled true|false] [--set1 true|false] [--set2 true|false] [--apply]
pob2 what-if config [--level N] [--config-key K --config-value V] [--custom-mods "<txt>"] [--apply]
pob2 what-if apply --spec '{"config":{"level":95,"enemyLevel":82},"tree":{"tree_node":331}}' [--apply]
# Also accepts `--spec @file` or `--spec-file <path>` with flat or nested JSON specs (`--apply`/`--commit`)
```

## 3. Core Solvers (`fix-gaps`, `spirit`, `instill`, `rune`)
```powershell
# 5-stage zero-buy attribute & resistance cap+overcap solver (NEVER equalizes Fire/Cold/Lightning)
pob2 fix-gaps [--overcap 20] [--chaos-target 0] [--apply]

# Discrete Spirit deficit rescue or forward persistent-buff knapsack
pob2 spirit [--budget 220] [--apply]

# Pareto cost-efficiency across 875 ordered amulet instillations & Distilled/Liquid emotion bridge
pob2 instill rank [--metric M] [--budget N] [--limit 15]
pob2 instill lookup "<kw>"
pob2 instill bridge "<emotion>"

# Socketable runes & Soul Cores (`--type` auto-maps armour/Focus/Shield/Buckler/Quiver; pass `--slot` for weapons/rings)
pob2 rune rank --slot S [--type T] [--base B] [--shaman]
pob2 rune inspect "<name>"
```
- **Resistance Policy Lock**: Always cap elemental resistances and add overcap headroom (`--overcap 20` default) against exposure, curses, and minus-max maps; never waste affixes equalizing three resistances.
- **Spirit Deficit & Weapon-Swap Audit**: If unreserved Spirit is negative (`< 0`), explicitly verdict **cannot enter maps** and audit both Weapon Sets (WS1/WS2, `allocMode 0|1|2`) for Spirit reservation and survival deltas.

## 4. Lifecycle, Sandbox Recovery & CN Mirror Install
```powershell
pob2 bootstrap [--from-dir DIR] [--proxy URL] [--mirror URL] [--force]
pob2 status [--no-start] | pob2 lang [zh-CN|zh-TW|en] | pob2 update [--check] [--mirror URL] | pob2 stop | pob2 help --brief
```
- **Restricted Sandbox Permissions**: If default user data directory (`%LOCALAPPDATA%` / `~/.local/share`) returns `EACCES`/`EPERM`/`WinError 5`, set `POB2_RUNTIME_DIR=<workspace-writable-dir>` and retry. Never fabricate downloaders if `pob2 bootstrap` fails connectivity; configure `POB2_PROXY`, `POB2_SOURCE=gitcode`, `POB2_GITHUB_MIRROR`, or `--from-dir` instead.
- **CN Direct Install via Official GitCode Mirror (Ed25519 + SHA256 enforced)**:
  ```powershell
  # Windows PowerShell
  $env:POB2_SOURCE="gitcode"; $env:POB2_GITHUB_MIRROR="https://gh-proxy.com"
  irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex
  pob2 bootstrap
  ```
  ```bash
  # macOS / Linux
  POB2_SOURCE=gitcode POB2_GITHUB_MIRROR=https://gh-proxy.com bash -c \
    'curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | bash && pob2 bootstrap'
  ```
