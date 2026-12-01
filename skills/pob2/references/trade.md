# PoE2 Trade2 (`securable` Lock) & Upgrade Recommendations (`pob2 trade`)

## 1. Global Instant Buyout (`securable`) Lock
> **Global Iron Law**: ALL `pob2 trade` links and live searches hard-lock **Instant Buyout (`query.status.option = "securable"`)**. In-Person whisper listings are disabled; never ask for or expose `--status` overrides.

## 2. `pob2 trade link` (Anonymous Weight-Sorted Buyout Link)
```powershell
pob2 trade link --slot S [--league L] [--stat S] [--ehp-weight 0.5] [--budget N --currency exalted|divine] [--max-filters 20] [--min-weight W] [--no-check]
```
- Computes PoB2 stat weights (all enabled skills if none ticked for Full DPS) and generates a Trade2 `?q=` link sorted by weight with `status.option="securable"` locked.
- Runs an anonymous count check first to confirm listings exist; open the resulting link in a browser logged in to `pathofexile.com`.
- **Network behavior**: league lookup (when `--league` omitted) + count check (unless `--no-check`). Passing `--league L --no-check` stays completely local.
- **Locking**: weight generation runs in the daemon and blocks other calls on that build slot until complete (seconds; longer on large builds).

## 3. `pob2 trade recommend` (Logged-In Top-N PoB2 Slot Evaluation)
```powershell
pob2 trade recommend --slot S [--league L] [--stat S] [--ehp-weight 0.5] [--budget N --currency exalted|divine] [--fetch 20] [--limit 5]
```
- **Auth & Cookie Hygiene**: Requires `POB2_POESESSID` (or full `POB2_POE_COOKIE`) in the environment — **NEVER** pass cookies via CLI argv or print them. The cookie is sent only to `pathofexile.com` (keep `POB2_PROXY` trusted) and cleared from process env before any daemon spawn.
- **Evaluation Flow**: Trade2 sorts Instant Buyout (`securable`) listings by PoB2 weight; the top `--fetch` listings are swapped into `--slot S` and evaluated in PoB2 in batches of 10 (holding the daemon slot meanwhile) to return upgrades and best listing per base.
- **Scope Disclosure**: Always tell the user it evaluates only those top `--fetch` listings, not the entire market.
- **Choosing `--ehp-weight` Explicitly (NEVER leave default silently)**:
  - Survival-first user priority -> `1` to `2`
  - Damage-first user priority -> `0` to `0.25`
  - Otherwise infer from the build (thin EHP / uncapped resistances -> higher weight). If unsure, run `0.5` and `1` and compare. Always state which `--ehp-weight` was used and why; DPS% and EHP% deltas are reported either way.
