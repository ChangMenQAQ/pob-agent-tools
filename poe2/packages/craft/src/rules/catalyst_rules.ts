// SPDX-License-Identifier: GPL-3.0-only
/**
 * Single source of truth for the `Omen of Catalysing Exaltation` weight scalar and for the
 * catalyst refill cost assumption. Pure isomorphic module (0 node:* imports, 0 any).
 *
 * GGG has never published the weight formula behind that omen. The only published text is
 * "consume all Catalyst Quality to increase the chance of the corresponding type of Modifier".
 * `CATALYSING_EXALT_WEIGHT_PER_QUALITY` is therefore a community / Craft of Exile calibration,
 * not a datamined value: CoE's own client constant is `catFullEffect = 0.2` applied as
 * `weight * catFullEffect` at full 20% quality (a +20% swing, i.e. 1.2x at 20%/1.4x at 40%),
 * while the `1 + 0.2 * Q` reading used here implies 5x at 20% quality and 9x at 40%. Both
 * readings are unconfirmed, so every probability that depends on this scalar must be reported
 * as `empirical_estimate` and never as `verified_community` / `exact_deterministic`.
 */

/** Weight multiplier added per 1% of consumed matching Catalyst Quality. */
export const CATALYSING_EXALT_WEIGHT_PER_QUALITY = 0.2;

/** Quality loaded by one 20-Catalyst refill on a Ring/Amulet (the 20% base quality cap). */
export const CATALYST_REFILL_QUALITY = 20;

/**
 * Matching-tag weight scale for `quality` consumed Catalyst Quality (1.0 = no boost).
 */
export function catalysingWeightScalar(quality: number): number {
  if (!Number.isFinite(quality) || quality <= 0) return 1.0;
  return 1.0 + quality * CATALYSING_EXALT_WEIGHT_PER_QUALITY;
}

/** Rounded mod weight under consumed matching Catalyst Quality (applied in one place only). */
export function catalysingModWeight(weight: number, quality: number): number {
  return Math.round(weight * catalysingWeightScalar(quality));
}

/**
 * Default Ex cost of buying 20 Catalysts to restore `CATALYST_REFILL_QUALITY` after a
 * Catalysing Exalt consumes the item's quality. Catalysts have no `PriceBook` entry (they are
 * trade-only consumables with no currency-exchange id), so this is a documented offline
 * baseline, overridable through `--catalyst-refill-cost` / the solver options.
 */
export const DEFAULT_CATALYST_REFILL_COST_EX = 8.0;
