// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSkeletonCraftSolver, normalizeCraftTargets } from "@pob4agents/craft";

describe("@pob4agents/craft", () => {
  it("deduplicates and sorts craft targets deterministically", () => {
    const targets = normalizeCraftTargets([
      { modId: "LifeMax", slot: "prefix", minTier: 2 },
      { modId: "  CritChance ", slot: "suffix" },
      { modId: "LifeMax", slot: "prefix", minTier: 1 },
      { modId: "   ", slot: "prefix" },
    ]);
    assert.deepEqual(targets, [
      { modId: "CritChance", slot: "suffix" },
      { modId: "LifeMax", slot: "prefix", minTier: 2 },
    ]);
  });

  it("returns typed POE2-NOT-IMPLEMENTED result from skeleton solver", () => {
    const solver = createSkeletonCraftSolver();
    const res = solver.solve({
      caseId: "ring-t1-life",
      baseType: "Breach Ring",
      itemLevel: 82,
      targets: [{ modId: "LifeMax", slot: "prefix" }],
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.error.code, "POE2-NOT-IMPLEMENTED");
    }
  });
});
