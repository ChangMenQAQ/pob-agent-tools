// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type {
  ActionEval,
  BasePoolInspectionReport,
  CraftPlan,
  NextStepOutcomesReport,
  StaleBaseWarning,
} from "@pob4agents/craft";
import {
  type BasePoolInspection,
  type CraftActionEval,
  CraftInspectBaseOutputSchema,
  CraftOddsOutputSchema,
  type CraftPlanDto,
  CraftPlanOutputSchema,
  type CraftStaleBaseWarning,
  CraftStaleBaseWarningSchema,
  type NextStepOutcomesReport as NextStepOutcomesDto,
} from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

// Compile-time half of the contract: the schema type and craft's result type must accept
// each other and have the same keys at every depth (so a nested optional field counts too),
// and `tsc` fails when a field is added, removed or retyped on one side. Limit: inside a union
// of objects (or of a primitive and an object) or a tuple, only the outer type is compared;
// none of the compared types has one, so add union handling before one appears.
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type SameKeys<A, B> =
  Mutual<keyof A, keyof B> extends true
    ? false extends {
        [K in keyof A & keyof B]-?: Same<NonNullable<A[K]>, NonNullable<B[K]>>;
      }[keyof A & keyof B]
      ? false
      : true
    : false;
type Same<A, B> =
  Mutual<A, B> extends true
    ? [A] extends [readonly (infer EA)[]]
      ? [B] extends [readonly (infer EB)[]]
        ? Same<NonNullable<EA>, NonNullable<EB>>
        : false
      : [A] extends [object]
        ? SameKeys<A, B>
        : true
    : false;
const typesMatch: readonly true[] = [
  true satisfies Same<CraftPlan, CraftPlanDto>,
  true satisfies Same<ActionEval, CraftActionEval>,
  true satisfies Same<NextStepOutcomesReport, NextStepOutcomesDto>,
  true satisfies Same<BasePoolInspectionReport, BasePoolInspection>,
  true satisfies Same<StaleBaseWarning, CraftStaleBaseWarning>,
];

/**
 * Runtime half: `schema` accepts `stdout` and has a field for every key at every depth. A
 * non-strict Zod object drops keys it does not know, so any extra key makes the two differ.
 */
function parseExact<T>(schema: { parse(raw: unknown): T }, stdout: string): T {
  const raw: unknown = JSON.parse(stdout);
  const parsed = schema.parse(raw);
  assert.deepEqual(parsed, raw);
  return parsed;
}

describe("@pob4agents/pob2-cli craft --json contract", () => {
  it("plan, odds and inspect --base match their schemas", async () => {
    assert.equal(typesMatch.length, 5);
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-craft-contract-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const base = ["craft", "plan", "--base", "Sapphire Ring", "--ilvl", "82"];
      const want = ["--want", "Cold Resistance", "--sims", "50", "--json"];

      const plain = await captureCli([...base, ...want], { env });
      assert.equal(plain.code, 0, plain.stdout + plain.stderr);
      const parsed = parseExact(CraftPlanOutputSchema, plain.stdout);
      assert.equal(parsed.baseType, "Sapphire Ring");
      assert.ok(parsed.policySteps.length > 0);
      assert.equal(parsed.buyVsCraft, null);

      const withBuy = await captureCli([...base, "--buy-price", "5", ...want], { env });
      assert.equal(withBuy.code, 0, withBuy.stdout + withBuy.stderr);
      const parsedBuy = parseExact(CraftPlanOutputSchema, withBuy.stdout);
      assert.equal(parsedBuy.buyPriceEx, 5);
      assert.notEqual(parsedBuy.buyVsCraft, null);

      const odds = await captureCli(
        [
          "craft",
          "odds",
          "--base",
          "Sapphire Ring",
          "--ilvl",
          "82",
          "--want",
          "Cold Resistance",
          "--json",
        ],
        { env },
      );
      assert.equal(odds.code, 0, odds.stdout + odds.stderr);
      const parsedOdds = parseExact(CraftOddsOutputSchema, odds.stdout);
      assert.ok(parsedOdds.actions.length > 0);
      assert.ok(parsedOdds.matchedTiers.length > 0);

      const inspect = await captureCli(
        ["craft", "inspect", "--base", "Sapphire Ring", "--ilvl", "82", "--json"],
        { env },
      );
      assert.equal(inspect.code, 0, inspect.stdout + inspect.stderr);
      const parsedInspect = parseExact(CraftInspectBaseOutputSchema, inspect.stdout);
      assert.ok(parsedInspect.outcomesReport.outcomes.length > 0);

      const staleFile = path.join(runtimeDir, "stale.txt");
      fs.writeFileSync(
        staleFile,
        "Rarity: RARE\nDoom Shell\nExpert Hexer's Robe\n--------\nItem Level: 82\n--------\n+90 to maximum Life\n",
      );
      const stale = await captureCli(["craft", "inspect", "--file", staleFile, "--json"], { env });
      assert.equal(stale.code, 0, stale.stdout + stale.stderr);
      const staleJson: unknown = JSON.parse(stale.stdout);
      assert.ok(
        typeof staleJson === "object" && staleJson !== null && "staleBaseWarning" in staleJson,
      );
      const warning = parseExact(
        CraftStaleBaseWarningSchema,
        JSON.stringify(staleJson.staleBaseWarning),
      );
      assert.equal(warning.deprecatedPrefix, "Expert");

      // `odds` and `plan` map a stale `--base` too, and say so the same way.
      const staleBase = ["--base", "Expert Hexer's Robe", "--want", "Life", "--json"];
      const staleOdds = await captureCli(["craft", "odds", ...staleBase], { env });
      assert.equal(staleOdds.code, 0, staleOdds.stdout + staleOdds.stderr);
      const oddsWarning = parseExact(CraftOddsOutputSchema, staleOdds.stdout).staleBaseWarning;
      assert.equal(oddsWarning?.resolvedBase, "Hexer's Robe");
      const stalePlan = await captureCli(["craft", "plan", ...staleBase, "--sims", "50"], { env });
      assert.equal(stalePlan.code, 0, stalePlan.stdout + stalePlan.stderr);
      const planWarning = parseExact(CraftPlanOutputSchema, stalePlan.stdout).staleBaseWarning;
      assert.equal(planWarning?.code, "STALE_BASE_PREFIX");
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
