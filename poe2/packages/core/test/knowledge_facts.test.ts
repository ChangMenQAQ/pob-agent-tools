// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AppError,
  auditFactKnowledge,
  classifyFactProvenance,
  EXIT_CODES,
  type FactCard,
  parseFactCards,
  unquotableFactSlugs,
} from "@pob4agents/core";
import { validateFactProvenance } from "../src/guardrails/fact_cards.js";

function card(slug: string, sourceRef: string, patchVerified = "0.5.5"): FactCard {
  return {
    slug,
    title: slug,
    category: "mechanics",
    tags: [],
    poe1OrStaleTrap: "trap",
    poe2LiveRule: "rule",
    formulaExpr: "1",
    sourceRef,
    patchVerified,
  };
}

describe("knowledge fact trust classification", () => {
  it("marks a PoB2 Lua source official and a wiki source manual", () => {
    const engine = classifyFactProvenance(card("a", "PoB2 v0.23.1 CalcOffence.lua"));
    assert.equal(engine.trust, "official");
    assert.equal(engine.sourceKind, "engine-lua");

    const wiki = classifyFactProvenance(card("b", "https://www.poe2wiki.net/wiki/Flux"));
    assert.equal(wiki.trust, "manual");
    assert.equal(wiki.sourceKind, "wiki");
    assert.equal(wiki.url, "https://www.poe2wiki.net/wiki/Flux");

    const patch = classifyFactProvenance(card("c", "Patch 0.5.5 notes"));
    assert.equal(patch.trust, "manual");
    assert.equal(patch.sourceKind, "patch-notes");

    for (const ref of ["Patch 1.0 Notes", "Patch 1.0.0", "Patch 2.1.3 hotfix"]) {
      const nextPatch = classifyFactProvenance(card("p10", ref, "1.0.0"));
      assert.equal(nextPatch.trust, "manual", ref);
      assert.equal(nextPatch.sourceKind, "patch-notes", ref);
    }
  });

  it("accepts PoE2 1.0+ patch provenance and rejects missing or unverifiable sources", () => {
    for (const sourceRef of [
      "Patch 0.5.5 Notes",
      "Patch 1.0 Notes",
      "Patch 1.0.0",
      "Patch 1.2.3 Balance Manifesto",
    ]) {
      const parsed = parseFactCards([
        {
          slug: "patch_provenance_ok",
          title: "Patch provenance check",
          category: "mechanics",
          tags: ["patch"],
          poe1_or_stale_trap: "Old 0.5 behavior",
          poe2_live_rule: "Updated 1.0 behavior",
          formula_expr: "1",
          source_ref: sourceRef,
          patch_verified: "1.0.0",
        },
      ]);
      assert.equal(parsed.length, 1, sourceRef);
      assert.equal(parsed[0]?.sourceRef, sourceRef);
    }

    for (const badRef of ["", "   ", "Patch Notes", "Patch 1", "somewhere in my notes"]) {
      assert.throws(
        () => validateFactProvenance(card("missing_ref", badRef, "1.0.0")),
        (caught: unknown) => {
          assert.ok(caught instanceof AppError, badRef);
          assert.equal(caught.code, "POE2-MISSING-PROVENANCE", badRef);
          assert.equal(caught.exitCode, EXIT_CODES.INVALID_ARGS, badRef);
          return true;
        },
      );
    }

    assert.throws(
      () => validateFactProvenance(card("missing_patch_verified", "Patch 1.0.0", "   ")),
      (caught: unknown) =>
        caught instanceof AppError &&
        caught.code === "POE2-MISSING-PROVENANCE" &&
        caught.exitCode === EXIT_CODES.INVALID_ARGS,
    );
  });

  it("refuses to promote a repo-local or unrecognised reference", () => {
    for (const ref of ["repo://docs/PHASE1_MVP.md", "somewhere in my notes"]) {
      const provenance = classifyFactProvenance(card("x", ref));
      assert.equal(provenance.trust, "unverified", ref);
    }
  });

  it("counts coverage and reports every card without a review date", () => {
    const cards = [
      card("a", "PoB2 CalcOffence.lua"),
      card("b", "https://poe2db.tw/us/Flux"),
      card("c", "docs/PHASE1_MVP.md"),
    ];
    const coverage = auditFactKnowledge(cards);
    assert.equal(coverage.total, 3);
    assert.equal(coverage.byTrust.official, 1);
    assert.equal(coverage.byTrust.manual, 1);
    assert.equal(coverage.byTrust.unverified, 1);
    assert.deepEqual([...coverage.unknownAge], ["a", "b", "c"]);

    const reviewed = auditFactKnowledge(cards, ["b"]);
    assert.deepEqual([...reviewed.unknownAge], ["a", "c"]);
  });

  it("lists unquotable cards by trust and by weak patch tier", () => {
    const cards = [
      card("official", "PoB2 CalcOffence.lua"),
      card("manual", "https://poe2wiki.net/wiki/Omen"),
      card("repo", "docs/x.md"),
      card("estimate", "PoB2 CalcOffence.lua", "empirical_estimate"),
    ];
    const slugs = unquotableFactSlugs(cards, ["empirical_estimate"]);
    assert.deepEqual([...slugs].sort(), ["estimate", "repo"]);
  });
});
