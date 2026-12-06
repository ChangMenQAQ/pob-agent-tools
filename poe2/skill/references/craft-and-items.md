# PoE2 Item Inspection & Crafting Solver (`pob2 item` / `pob2 craft`)

## 1. Equipment & Unique Database (`pob2 item`)
```powershell
# Inspect mod pool, open prefix/suffix slots, and PoE2 0.5.5+ legality
pob2 item inspect [--slot S | --text "<txt>" | --file f] [--base B] [--ilvl 82]

# Rank unique items for a slot (JSON output key: `results`)
pob2 item db --slot S [--sort CombinedDPS|TotalEHP] [--limit 15] [--no-sanctified]
```

## 2. PoE2 `0.5.5+` Crafting Solver (`pob2 craft`)
> **Flag Contract**: Crafting target mods use repeatable `--want` (v2 `plan-v2`/`next-v2` accept `--want`, `--flex`, or both; NEVER `--target`, which selects the daemon build slot `main`/`ref`).

```powershell
# Standalone base summary works via `--base` without clipboard text
pob2 craft inspect [--text "<txt>" | --file f | --base B [--ilvl 82]]

# Single-step hit probability or full outcome breakdown
pob2 craft odds --base "<Base>" --ilvl 82 (--want "T1 Spell Damage" [--want ...] | --outcomes) [--lever L] [--omen O]

# Multi-step MDP crafting route from a base item (supports Buy-vs-Craft `--buy-price`)
pob2 craft plan --base "<Base>" --ilvl 82 --want "<mod>" [--want ...] [--base-cost 2] [--buy-price P] [--exclude X]

# Optimal next action on an existing rare/magic item (`--protect-existing` guards current keeper mods)
pob2 craft next (--text "<txt>" | --file f) --want "<mod>" [--want ...] [--protect-existing] [--buy-price P]

# Standalone Hypergraph SSP v2 alternative (accepts --want, --flex, or both; --base-rarity magic|any requires --compare-market and is reference-only—pass --base-cost <ex> manually or use craft next-v2 for an existing magic item)
pob2 craft plan-v2 --base "<Base>" --ilvl 82 [--want "<mod>"]... [--flex "[K:]<a|b>"]... [--base-cost N] [--compare-market [--base-rarity normal|magic|any]] [--buy-price P] [--fractured-buyout P [--fractured-target "<mod>"]] [--jackpot] [--jackpot-resale <id>=<ex>] [--compare-v1]
pob2 craft plan-v2 --base "<Base>" --ilvl 82 --want "T2 maximum Life" --flex "2:T1 Fire Resistance|T1 Cold Resistance|T1 Lightning Resistance"
pob2 craft next-v2 (--text "<txt>" | --file f | --clipboard) [--want "<mod>"]... [--flex "[K:]<a|b>"]... [--base-cost N] [--compare-market [--base-rarity normal|magic|any]] [--buy-price P] [--fractured-buyout P [--fractured-target "<mod>"]] [--jackpot] [--compare-v1]
```

## 3. PoE2 `0.5.5+` Crafting Legality & Clipboard Guardrails
- **Tier Order & Currency Floors (`0.2.1+`)**:
  - `T1` is the **strongest** tier (`0.2.1+` convention).
  - Greater / Perfect orb minimum mod-level floors: Transmutation & Augmentation `55 / 70`; Regal, Exalted & Chaos `35 / 50`.
  - Orb of Alchemy accepts **Normal (white) items only** and upgrades directly to a 4-mod Rare.
- **Mod Slot Limits**:
  - Maximum **1 `Crafted` mod slot** per item; a **Fractured** mod still occupies that `Crafted` lock slot.
  - **`Desecrated`** mod is tracked independently (max 1).
- **Removed / Non-Existent PoE1 & Legacy Tools**:
  - Orb of Scouring, Orb of Alteration, Homogenising Omens, and Recombinator do **not** exist in PoE2 `0.5.5+`.
  - Respect `0.5.5+` resistance override lines and **`Sanctified` (`0.78x-1.22x`)** roll bounds.
- **Legacy `0.1` `stale-base` Warning**:
  - Bases carrying removed `0.1` prefixes (`Expert ...`, `Advanced ...`, e.g., `Expert Hexer's Robe`) emit a structured `stale-base` warning and must not be treated as live `0.5.5+`/`1.0` bases.
- **Tri-Realm Clipboard Parsing (`intl` / `tw` / `cn`)**:
  - CN/TW localized prefixes (`该装备的`, `此物品的`, `該裝備的`, `此裝備的`, `此物品的`) are normalized before tier matching, and numeric values determine exact `displayTier` / `modId`.
  - Localized Map Device Tablet bases (`INTL: Tablet` / `TW: 碑牌` / `CN: 石板`, e.g., `驱灵仪式石板`) and Sekhema Relic bases are supported natively; inspect tablet charge boundaries and strategies in `references/trade-and-tablets.md`.
