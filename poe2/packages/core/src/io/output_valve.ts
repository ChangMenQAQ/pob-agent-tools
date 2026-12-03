// SPDX-License-Identifier: GPL-3.0-only
export const OUTPUT_HIGH_WATER_CHARS = 48_000 as const;
export const OUTPUT_REPEAT_FOLD_CHARS = 8_000 as const;
export const OUTPUT_REPEAT_FOLD_THRESHOLD = 3 as const;
export const DEFAULT_HIGH_WATER_PREVIEW_CHARS = 2_000 as const;
export const DEFAULT_REPEAT_FOLD_PREVIEW_CHARS = 1_200 as const;

export type OutputValveAction = "passthrough" | "high_water_guided" | "repeat_folded";

export interface TextOutputValveOptions {
  readonly isJson?: boolean;
  readonly rev?: string | number;
  readonly commandKey?: string;
  readonly repeatCount?: number;
  readonly highWaterChars?: number;
  readonly repeatFoldChars?: number;
  readonly repeatFoldThreshold?: number;
  readonly previewChars?: number;
}

export interface TextOutputValveResult {
  readonly text: string;
  readonly action: OutputValveAction;
  readonly codepoints: number;
  readonly repeatCount: number;
  readonly truncated: boolean;
  readonly folded: boolean;
}

/**
 * Count Unicode scalar values (codepoints) accurately without splitting surrogate pairs
 * or raw UTF-8 byte sequences.
 */
export function countCodepoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
    }
    count += 1;
  }
  return count;
}

/**
 * Slice a string to at most `maxCodepoints` Unicode codepoints (NEVER splitting a UTF-16 surrogate pair).
 */
export function sliceCodepoints(text: string, maxCodepoints: number): string {
  if (maxCodepoints <= 0 || text.length === 0) {
    return "";
  }
  let count = 0;
  let idx = 0;
  while (idx < text.length && count < maxCodepoints) {
    const code = text.charCodeAt(idx);
    if (code >= 0xd800 && code <= 0xdbff && idx + 1 < text.length) {
      const next = text.charCodeAt(idx + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        idx += 2;
        count += 1;
        continue;
      }
    }
    idx += 1;
    count += 1;
  }
  return text.slice(0, idx);
}

/**
 * `#TG-TS4` pure high-water output safety valve:
 * - NEVER alters `--json` output (`options.isJson === true`).
 * - Strictly counts Unicode codepoints (never raw UTF-8 byte slicing).
 * - NEVER writes spill files to disk or `%LOCALAPPDATA%`.
 * - At `>= 48,000` codepoints: returns bounded preview + guidance to narrow via `--fields`/`--section`/`--slot`.
 * - On 3rd+ repeat `> 8,000` codepoints for the same `(rev, commandKey)`: folds into concise summary.
 */
export function applyTextOutputValve(
  text: string,
  options: TextOutputValveOptions = {},
): TextOutputValveResult {
  const codepoints = countCodepoints(text);
  const repeatCount = options.repeatCount ?? 1;

  if (options.isJson === true) {
    return {
      text,
      action: "passthrough",
      codepoints,
      repeatCount,
      truncated: false,
      folded: false,
    };
  }

  const highWaterChars = options.highWaterChars ?? OUTPUT_HIGH_WATER_CHARS;
  const repeatFoldChars = options.repeatFoldChars ?? OUTPUT_REPEAT_FOLD_CHARS;
  const repeatFoldThreshold = options.repeatFoldThreshold ?? OUTPUT_REPEAT_FOLD_THRESHOLD;

  if (codepoints >= highWaterChars) {
    const previewLimit = options.previewChars ?? DEFAULT_HIGH_WATER_PREVIEW_CHARS;
    const preview = sliceCodepoints(text, previewLimit).trimEnd();
    const guidance = [
      `[POE2-OUTPUT-VALVE] Human-readable output (${codepoints} chars) reached the ${highWaterChars}-char high-water limit.`,
      "Narrow the query with `--fields <path1,path2>`, `--section <name>`, or `--slot <slot>` (or pass `--json` for full machine-readable output).",
      "--- Preview ---",
      preview,
      `... [omitted ${codepoints - countCodepoints(preview)} chars; re-run with --fields / --section / --slot]`,
    ].join("\n");
    return {
      text: guidance,
      action: "high_water_guided",
      codepoints,
      repeatCount,
      truncated: true,
      folded: false,
    };
  }

  if (repeatCount >= repeatFoldThreshold && codepoints > repeatFoldChars) {
    const previewLimit = options.previewChars ?? DEFAULT_REPEAT_FOLD_PREVIEW_CHARS;
    const preview = sliceCodepoints(text, previewLimit).trimEnd();
    const revLabel = options.rev !== undefined ? String(options.rev) : "unknown";
    const cmdLabel = options.commandKey ?? "command";
    const foldedText = [
      `[POE2-OUTPUT-FOLDED] Repeated output #${repeatCount} for (${revLabel}, ${cmdLabel}) (${codepoints} chars > ${repeatFoldChars}-char repeat threshold).`,
      "Reuse prior output or narrow with `--fields`, `--section`, or `--slot`.",
      "--- Summary Preview ---",
      preview,
      `... [folded ${codepoints - countCodepoints(preview)} chars on unchanged rev=${revLabel}]`,
    ].join("\n");
    return {
      text: foldedText,
      action: "repeat_folded",
      codepoints,
      repeatCount,
      truncated: false,
      folded: true,
    };
  }

  return {
    text,
    action: "passthrough",
    codepoints,
    repeatCount,
    truncated: false,
    folded: false,
  };
}

export interface OutputValveTracker {
  evaluate(
    text: string,
    options: Omit<TextOutputValveOptions, "repeatCount"> & {
      readonly rev: string | number;
      readonly commandKey: string;
    },
  ): TextOutputValveResult;
  getCount(rev: string | number, commandKey: string): number;
  reset(): void;
}

/**
 * In-memory tracker for `#TG-TS4` repeat-output folding keyed by `(rev, commandKey)`.
 * Pure isomorphic (zero disk writes, zero `%LOCALAPPDATA%` spill files).
 */
export function createOutputValveTracker(): OutputValveTracker {
  const counts = new Map<string, number>();

  function makeKey(rev: string | number, commandKey: string): string {
    return `${String(rev)}\u0000${commandKey}`;
  }

  return {
    evaluate(text, options) {
      if (options.isJson === true) {
        return applyTextOutputValve(text, { ...options, isJson: true, repeatCount: 0 });
      }
      const key = makeKey(options.rev, options.commandKey);
      const nextCount = (counts.get(key) ?? 0) + 1;
      counts.set(key, nextCount);
      return applyTextOutputValve(text, { ...options, repeatCount: nextCount });
    },
    getCount(rev, commandKey) {
      return counts.get(makeKey(rev, commandKey)) ?? 0;
    },
    reset() {
      counts.clear();
    },
  };
}
