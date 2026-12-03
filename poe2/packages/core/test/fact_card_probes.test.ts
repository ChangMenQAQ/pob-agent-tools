// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateFactCardAssertionValue,
  FACT_CARD_PROBE_ASSERTIONS,
  getFactCardProbeAssertions,
} from "@pob4agents/core";

describe("@pob4agents/core #38 fact card probe assertions", () => {
  it("provides deterministic probe assertions and evaluates eq/gte/lte/contains/exists", () => {
    assert.ok(FACT_CARD_PROBE_ASSERTIONS.length >= 20);
    const armourAssertions = getFactCardProbeAssertions("armour_formula_and_before_resistances");
    assert.equal(armourAssertions.length, 1);
    const armourRule = armourAssertions[0];
    assert.ok(armourRule !== undefined);

    const pass = evaluateFactCardAssertionValue(armourRule, 10);
    assert.equal(pass.passed, true);
    assert.equal(pass.actual, 10);

    const fail = evaluateFactCardAssertionValue(armourRule, 12);
    assert.equal(fail.passed, false);
    assert.equal(fail.actual, 12);
    assert.ok((fail.detail ?? "").includes("Expected ArmourRatio"));

    const missing = evaluateFactCardAssertionValue(armourRule, null);
    assert.equal(missing.passed, false);
    assert.equal(missing.actual, null);

    const gtePass = evaluateFactCardAssertionValue(
      {
        id: "t_gte",
        slug: "test",
        kind: "tree_classes",
        description: "classes >= 8",
        target: "TreeData/tree.lua",
        key: "classCount",
        expected: 8,
        comparator: "gte",
      },
      10,
    );
    assert.equal(gtePass.passed, true);

    const containsPass = evaluateFactCardAssertionValue(
      {
        id: "t_contains",
        slug: "test",
        kind: "lua_pattern",
        description: "contains text",
        target: "Data/Misc.lua",
        key: "foo",
        expected: "spirit",
        comparator: "contains",
      },
      "+30 to Spirit",
    );
    assert.equal(containsPass.passed, true);
  });
});
