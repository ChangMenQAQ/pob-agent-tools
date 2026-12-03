// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "../errors.js";
import { countCodepoints } from "./output_valve.js";

export const MAX_INLINE_INPUT_CHARS = 4_096 as const;

const HTTP_URL_RE = /^https?:\/\//i;

export interface InlineInputGuardOptions {
  readonly maxChars?: number;
  readonly isExistingLocalPath?: boolean;
}

/**
 * `#TG-TS1` pure inline input guard:
 * Rejects bare inline strings exceeding 4,096 Unicode codepoints (unless `@file`,
 * `http(s)://`, `-` stdin, or an existing local file path) with `POE2-INPUT-TOO-LARGE`
 * (exit 1) and ZERO echo of the raw input text.
 */
export function checkInlineInputGuard(raw: string, options: InlineInputGuardOptions = {}): void {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "-" ||
    trimmed.startsWith("@") ||
    HTTP_URL_RE.test(trimmed) ||
    options.isExistingLocalPath === true
  ) {
    return;
  }

  const maxChars = options.maxChars ?? MAX_INLINE_INPUT_CHARS;
  const charCount = countCodepoints(trimmed);
  if (charCount > maxChars) {
    throw new AppError(
      "POE2-INPUT-TOO-LARGE",
      "InputTooLarge",
      `Inline input length (${charCount} chars) exceeds the ${maxChars}-char CLI inline guard. Pass the build via --clipboard, @<file>, or '-' (stdin) instead of echoing raw share codes or XML on the command line.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Use --clipboard, @<file>, or '-' (stdin) to avoid shell limits and context bloat.",
        remediation: "Re-run with --clipboard, @<path-to-file>, or pipe via stdin ('-').",
        details: {
          charCount,
          maxChars,
        },
      },
    );
  }
}
