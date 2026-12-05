// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  enrichGemsWithSkills,
  parseGeneratedUniquesLua,
  parseSupportRomanTier,
} from "../src/lua/parsers_extended.js";

describe("@pob4agents/data-pipeline linear Roman tier and Generated.lua parsing", () => {
  it("parses and strips support Roman tiers linearly on normal and adversarial spaces", () => {
    assert.equal(parseSupportRomanTier("Clarity II"), 2);
    assert.equal(parseSupportRomanTier("Vitality IV"), 4);
    assert.equal(parseSupportRomanTier("II"), undefined);
    assert.equal(parseSupportRomanTier(`Support${" ".repeat(20_000)}`), undefined);

    const enriched = enrichGemsWithSkills(
      [],
      new Map([
        [
          "ClarityI",
          {
            skillId: "ClarityI",
            name: "Clarity I",
            support: true,
            isLineage: false,
            gemFamily: [],
            spiritReservationFlat: 10,
            qualityStats: [],
          },
        ],
        [
          "ClarityII",
          {
            skillId: "ClarityII",
            name: "Clarity II",
            support: true,
            isLineage: false,
            gemFamily: [],
            spiritReservationFlat: 20,
            qualityStats: [],
          },
        ],
        [
          "SpacedSupport",
          {
            skillId: "SpacedSupport",
            name: `Spaced${" ".repeat(20_000)}Support`,
            support: true,
            isLineage: false,
            gemFamily: [],
            spiritReservationFlat: 15,
            qualityStats: [],
          },
        ],
      ]),
    );
    const clarity2 = enriched.spiritSupports.find((s) => s.skillId === "ClarityII");
    assert.equal(clarity2?.downgradeTo, "Clarity I");
  });

  it("parses Generated.lua unique tables linearly on normal and adversarial unclosed inputs", () => {
    const sample = `
local prism = {
  "Prism of Belief",
  "Diamond",
  "League: Dawn of the Hunt",
  "+1 to Level of all \\"Spark\\" Skills",
}
table.insert(data.uniques.generated, table.concat(prism, "\\n"))
`;
    const parsed = parseGeneratedUniquesLua(sample);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.name, "Prism of Belief");
    assert.equal(parsed[0]?.mods[0], '+1 to Level of all "Spark" Skills');

    const unclosedTables = `local A={{${"local a={{a".repeat(5_000)}`;
    assert.deepEqual(parseGeneratedUniquesLua(unclosedTables), []);

    const unclosedQuotes = `local x = { "${'\\"!'.repeat(5_000)} }`;
    assert.deepEqual(parseGeneratedUniquesLua(unclosedQuotes), []);
  });
});
