// SPDX-License-Identifier: GPL-3.0-only
/**
 * Expectation checking for `pob2 verify`.
 *
 * `what-if` reports what changed; `verify` additionally checks the change
 * against a prediction. The maths is pure so it can be tested without an
 * engine, and the metric selection mirrors `summary`'s primary DPS key so a
 * prediction means the same number the user reads in `summary`.
 */

/** What the caller predicted. */
export type VerifyExpectation = "up" | "down" | "flat";

export interface ExpectationOptions {
  /** Override the primary metric, e.g. `TotalEHP` or `Spirit`. */
  readonly metric?: string | undefined;
  /** Absolute tolerance for `flat`; defaults to {@link DEFAULT_FLAT_TOLERANCE}. */
  readonly tolerance?: number | undefined;
}

export interface ExpectationOutcome {
  readonly expect: VerifyExpectation;
  readonly metric: string;
  readonly before: number;
  readonly after: number;
  readonly delta: number;
  readonly deltaPct: number | null;
  readonly tolerance: number;
  readonly met: boolean;
  /** Why the prediction did not hold, when `met` is false. */
  readonly reason?: string | undefined;
}

export const DEFAULT_FLAT_TOLERANCE = 1e-6;
const UP_DOWN_RELATIVE_TOLERANCE = 1e-4;

/**
 * Primary metric, in the order `summary` reports it: a build that deals DPS is
 * judged on DPS, a support build on EHP or Life.
 */
export const PRIMARY_METRIC_ORDER: readonly string[] = [
  "FullDPS",
  "CombinedDPS",
  "MinionCombinedDPS",
  "TotalDPS",
  "TotalDotDPS",
  "TotalEHP",
  "Life",
];

/** The first metric of {@link PRIMARY_METRIC_ORDER} present in `stats`. */
export function selectPrimaryMetric(stats: Readonly<Record<string, unknown>>): string | null {
  for (const key of PRIMARY_METRIC_ORDER) {
    if (typeof stats[key] === "number") {
      return key;
    }
  }
  return null;
}

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export interface ExpectationInput {
  readonly before: Readonly<Record<string, unknown>>;
  readonly after: Readonly<Record<string, unknown>>;
  /** Explicit metric override; when absent the primary metric is chosen. */
  readonly metric?: string | undefined;
}

/** Pick the metric to judge, or explain why there is none. */
export function resolveVerifyMetric(input: ExpectationInput): string | null {
  const explicit = input.metric?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return numeric(input.before[explicit]) === null && numeric(input.after[explicit]) === null
      ? null
      : explicit;
  }
  return selectPrimaryMetric(input.before) ?? selectPrimaryMetric(input.after);
}

function relativeTolerance(before: number): number {
  return Math.max(Math.abs(before) * UP_DOWN_RELATIVE_TOLERANCE, DEFAULT_FLAT_TOLERANCE);
}

/**
 * Check one prediction against the before/after stat maps.
 *
 * `flat` passes when |delta| is within `tolerance`; `up`/`down` pass when the
 * change exceeds a relative tolerance, so float noise cannot satisfy them.
 */
export function evaluateExpectation(
  input: ExpectationInput,
  expect: VerifyExpectation,
  options: ExpectationOptions = {},
): ExpectationOutcome {
  const metric = resolveVerifyMetric({
    before: input.before,
    after: input.after,
    ...(options.metric === undefined ? {} : { metric: options.metric }),
  });
  if (metric === null) {
    return {
      expect,
      metric: options.metric ?? "(none)",
      before: 0,
      after: 0,
      delta: 0,
      deltaPct: null,
      tolerance: options.tolerance ?? DEFAULT_FLAT_TOLERANCE,
      met: false,
      reason: "No comparable stat was reported before or after the change.",
    };
  }
  const before = numeric(input.before[metric]) ?? 0;
  const after = numeric(input.after[metric]) ?? 0;
  const delta = after - before;
  const deltaPct = before === 0 ? null : (delta / Math.abs(before)) * 100;
  const flatTolerance = options.tolerance ?? DEFAULT_FLAT_TOLERANCE;
  const tolerance = expect === "flat" ? flatTolerance : relativeTolerance(before);

  let met: boolean;
  let reason: string | undefined;
  if (expect === "flat") {
    met = Math.abs(delta) <= tolerance;
    reason = met
      ? undefined
      : `${metric} moved by ${delta}, beyond the flat tolerance ${tolerance}`;
  } else if (expect === "up") {
    met = delta > tolerance;
    reason = met ? undefined : `${metric} did not rise (delta ${delta}, tolerance ${tolerance})`;
  } else {
    met = delta < -tolerance;
    reason = met ? undefined : `${metric} did not fall (delta ${delta}, tolerance ${tolerance})`;
  }

  return {
    expect,
    metric,
    before,
    after,
    delta,
    deltaPct,
    tolerance,
    met,
    ...(reason === undefined ? {} : { reason }),
  };
}

/** Parse `--expect`; an unknown value is refused rather than defaulted. */
export function parseExpectation(raw: string | undefined): VerifyExpectation | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "up" || value === "down" || value === "flat") {
    return value;
  }
  return null;
}
