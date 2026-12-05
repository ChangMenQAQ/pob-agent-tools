// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CraftL10nIndex } from "../src/catalog/l10n_index.js";
import { normKey, stripNumbersToPattern } from "../src/catalog/slug_compiler.js";
import { cleanRichMarkup } from "../src/item/clipboard_parser.js";
import { cleanModPhrase, rankTargetSuggestions } from "../src/pool/math.js";
import { resolveTargetSpec } from "../src/pool/target_resolver.js";
import type { ModEntry } from "../src/types.js";

function sampleLifeMod(overrides: Partial<ModEntry> = {}): ModEntry {
  return {
    modId: "IncreasedLife1_",
    modType: "IncreasedLife",
    familyId: "IncreasedLife",
    families: ["IncreasedLife"],
    baseGroupSlug: "Body_Armours_str",
    sourcePool: "normal",
    affixSide: "prefix",
    affixName: "Athlete's",
    internalRankAsc: 1,
    displayTier: 1,
    requiredLevel: 54,
    weight: 1000,
    weightConfidence: "verified_community",
    bossTag: null,
    currencyName: null,
    isAlloy: false,
    removesMod: false,
    addsTags: [],
    modTags: ["life"],
    statText: "+(90-99) to maximum Life",
    isCraftedPool: false,
    ...overrides,
  };
}

describe("@pob4agents/craft linear parsing and target resolution", () => {
  it("parses EN/CN/TW waystone tiers and handles adversarial spaces linearly", () => {
    const l10n = new CraftL10nIndex();
    assert.equal(l10n.lookupExactBase("Waystone (Tier 15)")?.slug, "Waystones_top_tier");
    assert.equal(l10n.lookupExactBase("引路石 (阶级 12 阶)")?.slug, "Waystones_top_tier");
    assert.equal(l10n.lookupExactBase("换界石（6阶）")?.slug, "Waystones_mid_tier");
    assert.equal(l10n.lookupExactBase(`引路石(0${" ".repeat(20_000)}`), null);
  });

  it("normalizes keys, patterns, and rich markup without quadratic backtracking", () => {
    assert.equal(normKey("___Fire_Res___"), "fire_res");
    assert.equal(normKey(`${"_".repeat(20_000)}a`), "a");
    assert.equal(stripNumbersToPattern("+(10-20) to maximum Life"), "# to maximum life");
    assert.equal(stripNumbersToPattern("(".repeat(20_000)), "(".repeat(20_000));
    assert.equal(cleanRichMarkup("[Fire|Fire Damage]"), "Fire Damage");
    assert.equal(cleanRichMarkup("[".repeat(20_000)), "[".repeat(20_000));
  });

  it("cleans mod phrases, ranks suggestions, and resolves targets linearly", () => {
    assert.equal(cleanModPhrase("+(10-20)% to Fire Resistance", "fallback"), "Fire Resistance");
    assert.equal(cleanModPhrase("(".repeat(20_000), "fallback"), "(".repeat(20_000));

    const mods = [sampleLifeMod()];
    const ranked = rankTargetSuggestions(mods, `T1 ${" ".repeat(20_000)}maximum life`);
    assert.ok(ranked.length > 0);
    assert.ok(ranked[0]?.includes("maximum Life"));

    const byId = resolveTargetSpec(mods, "Body_Armours_str", "IncreasedLife1");
    assert.equal(byId.modType, "IncreasedLife");

    const byTier = resolveTargetSpec(mods, "Body_Armours_str", "T1 maximum life");
    assert.equal(byTier.modType, "IncreasedLife");

    assert.throws(() => resolveTargetSpec(mods, "Body_Armours_str", `T0 ${"  ".repeat(10_000)}`));
    assert.throws(() =>
      resolveTargetSpec(mods, "Body_Armours_str", `${"_".repeat(20_000)}no_such_mod`),
    );
  });
});
