// SPDX-License-Identifier: GPL-3.0-only
/**
 * The `ablate` daemon action: parse and validate the request, then hand it to
 * the analyzer on the slot's worker. Kept beside the other handlers so the
 * 650-line budget of `analysis.ts` is not spent on it.
 */
import {
  ABLATE_KINDS,
  type AblateKind,
  type AnalyzerWorker,
  isAblateKind,
  isAblateMetric,
  runAblate,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";

export interface AblateHandlerHost {
  registerRpcHandler(
    action: string,
    handler: (params: Readonly<Record<string, unknown>>) => Promise<Record<string, unknown>>,
  ): void;
}

export type AblateSlotRunner = (
  rawTarget: string | undefined,
  run: (worker: AnalyzerWorker) => Promise<Record<string, unknown>>,
) => Promise<Record<string, unknown>>;

/** Register `ablate`, running it on the slot's worker through `runOnSlot`. */
export function registerAblateHandler(host: AblateHandlerHost, runOnSlot: AblateSlotRunner): void {
  host.registerRpcHandler("ablate", async (params) => {
    const rawKind = (readNonBlankString(params, "kind") ?? "node").trim().toLowerCase();
    if (rawKind !== "all" && !isAblateKind(rawKind)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `ablate --kind must be one of all, ${ABLATE_KINDS.join(", ")}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS, details: { kind: rawKind } },
      );
    }
    const rawMetric = (readNonBlankString(params, "metric") ?? "dps").trim().toLowerCase();
    if (!isAblateMetric(rawMetric)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "ablate --metric must be dps or ehp.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          details: { metric: rawMetric },
        },
      );
    }
    const kind: AblateKind | "all" = rawKind === "all" ? "all" : rawKind;
    return runOnSlot(readNonBlankString(params, "target"), async (worker) =>
      Object.fromEntries(
        Object.entries(
          await runAblate(worker, {
            kind,
            metric: rawMetric,
            top: readOptionalNumber(params, "top"),
            pairs: readOptionalNumber(params, "pairs"),
            maxSingles: readOptionalNumber(params, "max_singles"),
            pairPool: readOptionalNumber(params, "pair_pool"),
            dryRun: readOptionalBoolean(params, "dry_run"),
          }),
        ),
      ),
    );
  });
}
