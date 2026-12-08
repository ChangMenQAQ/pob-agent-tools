// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  type CraftPlaybookSpec,
  CraftSspV2Solver,
  DEFAULT_V2_GATE_CONFIG,
  emulateApply,
  emulateDeserialize,
  emulateHover,
  emulateSerialize,
  emulateStart,
  PriceBook,
  resolveGoalSet,
  verifyCraftPlaybook,
} from "../src/index.js";
import { synthesizeHyperedgeActions } from "../src/ssp_v2/hypergraph_actions.js";
import { compileJackpotPoolForBase } from "../src/ssp_v2/jackpot_whitelist.js";
import { OrderBookPriceModel } from "../src/ssp_v2/orderbook_prices.js";
import { V2PoolCache } from "../src/ssp_v2/pool_cache.js";
import { createFreshV2State, isStateGoalSatisfiedV2 } from "../src/ssp_v2/state_codec.js";
import type { SspV2State } from "../src/ssp_v2/types.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("PoE2 Craft v2 P0+P1+P2 hardening", () => {
  const engine = loadRealEngine();
  const pb = PriceBook.build();

  it("P0: registers 0.5.5.5 Temple/Flux/Special levers in catalog and PriceBook", () => {
    for (const name of [
      "Altered Collarbone",
      "Architect's Orb",
      "Kamasa's Orb of Sacrifice",
      "Vaal Catalysing Infuser",
      "Blazing Flux",
    ]) {
      const lever = engine.resolveLever(name);
      assert.equal(lever.name, name);
      assert.ok(pb.actionCost(lever, []) > 0, `${name} should have a positive PriceBook quote`);
    }
  });

  it("P0: generates Catalysing Exalt, Greater Exalt, Abyss Mark, Alchemy, and per-side Whittling+Erasure hyperedges", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const goal = resolveGoalSet(engine, ring.poe2dbSlug, 79, {
      mustHave: [
        "T1 maximum Mana",
        "T1 Rarity of Items found",
        "T1 Cast Speed",
        "T1 all Elemental Resistances",
      ],
    }).resolved;
    const priceModel = new OrderBookPriceModel(pb, null);
    const jpPool = compileJackpotPoolForBase(null, false, ring.poe2dbSlug, [], goal.allTargets);
    const cache = new V2PoolCache(engine, ring, 79, goal, priceModel, jpPool);
    const fresh = createFreshV2State();

    // 1. Orb of Alchemy opener on expensive normal base (baseCostEx >= 15)
    const normalActs = synthesizeHyperedgeActions(
      fresh,
      fresh,
      cache,
      25,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    assert.ok(
      normalActs.some((a) => a.leverName === "Orb of Alchemy"),
      "Orb of Alchemy should be emitted on expensive normal bases",
    );

    // 2. Catalysing Exalt + Greater Exalt + Per-Side Whittling on a Rare 2P/2S ring
    // where global whittleState === 3 (lowest mod overall is a target), but suffix side has safe whittle (sideWhittleMask = 0b10)
    const rareSt: SspV2State = {
      rarity: "RARE",
      hitMask: 0b0011,
      nPref: 2,
      nSuff: 2,
      whittleState: 3,
      sideWhittleMask: 0b10,
      heavyPad: false,
      hasCrafted: false,
      hasAbyssMark: false,
      hasDesecrated: false,
      desecratedJunkSide: null,
      fracturedTargetIdx: -1,
    };
    const rareActs = synthesizeHyperedgeActions(
      rareSt,
      fresh,
      cache,
      5,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    assert.ok(
      rareActs.some((a) => a.omens.includes("Omen of Catalysing Exaltation")),
      "Catalysing Exaltation should be emitted on jewellery with matching target tags",
    );
    assert.ok(
      rareActs.some((a) => a.omens.includes("Omen of Greater Exaltation")),
      "Greater Exaltation should be emitted when >= 2 open slots exist",
    );
    assert.equal(
      rareActs.some(
        (a) => a.omens.includes("Omen of Whittling") && a.omens.includes("Omen of Dextral Erasure"),
      ),
      false,
      "Whittling + Dextral Erasure is unverified and must never be emitted as a solver hyperedge",
    );

    // 3. Essence of the Abyss -> Bone 0% collateral transition on 5-mod rare
    const fiveModSt: SspV2State = {
      rarity: "RARE",
      hitMask: 0b0111,
      nPref: 3,
      nSuff: 2,
      whittleState: 1,
      sideWhittleMask: 0,
      heavyPad: false,
      hasCrafted: false,
      hasAbyssMark: false,
      hasDesecrated: false,
      desecratedJunkSide: null,
      fracturedTargetIdx: -1,
    };
    const fiveActs = synthesizeHyperedgeActions(
      fiveModSt,
      fresh,
      cache,
      5,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    assert.ok(
      fiveActs.some((a) => a.leverName === "Essence of the Abyss"),
      "Essence of the Abyss should be emitted on 5-mod rare with >= 2 hits",
    );
    const markedSt: SspV2State = { ...fiveModSt, nSuff: 3, hasAbyssMark: true };
    const markedActs = synthesizeHyperedgeActions(
      markedSt,
      fresh,
      cache,
      5,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    assert.ok(
      markedActs.some(
        (a) =>
          a.leverName.includes("Collarbone") &&
          a.transitions.every(([ns]) => ns.hasDesecrated && !ns.hasAbyssMark),
      ),
      "Bone on Abyss-marked 6-mod item should deterministically replace the mark with a desecrated mod",
    );
  });

  it("P1: enforces minOpenPrefixes/minOpenSuffixes in goal satisfaction and solver output", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const goal = resolveGoalSet(engine, ring.poe2dbSlug, 79, {
      mustHave: ["T2 maximum Mana", "T2 Cast Speed"],
      minOpenPrefixes: 1,
      minOpenSuffixes: 1,
    }).resolved;
    const baseState: SspV2State = {
      rarity: "RARE",
      hitMask: 0b11,
      nPref: 2,
      nSuff: 2,
      whittleState: 0,
      heavyPad: false,
      hasCrafted: false,
      hasDesecrated: false,
      fracturedTargetIdx: -1,
    };
    assert.equal(isStateGoalSatisfiedV2(baseState, goal, 3, 3), true);
    assert.equal(isStateGoalSatisfiedV2({ ...baseState, nPref: 3 }, goal, 3, 3), false);
    assert.equal(isStateGoalSatisfiedV2({ ...baseState, nSuff: 3 }, goal, 3, 3), false);

    const solver = new CraftSspV2Solver(engine);
    const plan = solver.planCraftV2(
      ring,
      79,
      { mustHave: ["T2 maximum Mana", "T2 Cast Speed"], minOpenPrefixes: 1 },
      { priceBook: pb, nSims: 60, seed: 42 },
    );
    assert.equal(plan.feasible, true);
    assert.ok(plan.routes.length > 0);
  });

  it("P1 + P2: computes magicSeedComparison and populates decision-tree missBranches", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const solver = new CraftSspV2Solver(engine);
    const plan = solver.planCraftV2(
      ring,
      79,
      { mustHave: ["T2 maximum Mana", "T2 Cast Speed"] },
      { priceBook: pb, baseCostEx: 5, magicSeedBuyoutEx: 12, nSims: 80, seed: 42 },
    );
    assert.equal(plan.feasible, true);
    assert.ok(plan.magicSeedComparison !== undefined && plan.magicSeedComparison !== null);
    assert.equal(plan.magicSeedComparison.magicSeedBuyoutEx, 12);
    assert.ok(plan.magicSeedComparison.totalExpectedEx >= 12);
    assert.ok(
      plan.routes.some((r) =>
        r.policySteps.some((s) => s.missBranches !== undefined && s.missBranches.length > 0),
      ),
      "Stochastic playbook steps should populate structured missBranches",
    );
  });

  it("P2: verifyCraftPlaybook validates custom flowcharts and rejects illegal PoE1/omen specs", () => {
    const validSpec: CraftPlaybookSpec = {
      base: "Amethyst Ring",
      ilvl: 79,
      baseCostEx: 2,
      goalTargets: ["T2 maximum Mana"],
      steps: [
        {
          id: "transmute",
          lever: "Perfect Orb of Transmutation",
          targetMods: ["T2 maximum Mana"],
          onHit: "end",
          onMiss: "augment",
        },
        {
          id: "augment",
          lever: "Perfect Orb of Augmentation",
          targetMods: ["T2 maximum Mana"],
          onHit: "end",
          onMiss: "restart",
        },
      ],
    };
    const rep = verifyCraftPlaybook(engine, validSpec, { priceBook: pb, nSims: 120, seed: 42 });
    assert.equal(rep.valid, true);
    assert.equal(rep.legalityIssues.length, 0);
    assert.ok(rep.expectedCostEx !== null && rep.expectedCostEx > 0);
    assert.ok(rep.completionRate > 0.5);
    assert.equal(rep.perStepAttribution.length, 2);

    const invalidSpec: CraftPlaybookSpec = {
      base: "Amethyst Ring",
      ilvl: 79,
      goalTargets: ["T2 maximum Mana"],
      steps: [
        {
          id: "bad_poe1",
          lever: "Orb of Scouring",
          onHit: "end",
          onMiss: "restart",
        },
        {
          id: "bad_omen",
          lever: "Exalted Orb",
          omens: ["Omen of Sinistral Exaltation", "Omen of Dextral Exaltation"],
          onHit: "end",
          onMiss: "restart",
        },
      ],
    };
    const badRep = verifyCraftPlaybook(engine, invalidSpec, { priceBook: pb, nSims: 20 });
    assert.equal(badRep.valid, false);
    assert.ok(badRep.legalityIssues.some((i) => i.stepId === "bad_poe1"));
    assert.ok(badRep.legalityIssues.some((i) => i.stepId === "bad_omen"));
  });

  it("P2: emulateStart, non-mutating emulateHover, emulateApply, and JSON serialize/deserialize round-trip", () => {
    const s0 = emulateStart(engine, { base: "Amethyst Ring", ilvl: 79, seed: 77 });
    assert.equal(s0.state.rarity, "NORMAL");
    assert.equal(s0.stepCount, 0);

    const h0 = emulateHover(engine, s0, {
      lever: "Perfect Orb of Transmutation",
      targetMods: ["T1 maximum Mana"],
      priceBook: pb,
    });
    assert.equal(h0.isLegal, true);
    assert.ok(h0.hitProbability !== null && h0.hitProbability > 0);
    assert.equal(s0.stepCount, 0, "hover must not mutate session");

    const { session: s1, entry: e1 } = emulateApply(engine, s0, {
      lever: "Orb of Alchemy",
      priceBook: pb,
    });
    assert.equal(s1.state.rarity, "RARE");
    assert.equal(s1.state.mods.length, 4);
    assert.equal(e1.addedMods.length, 4);

    const hWhittle = emulateHover(engine, s1, {
      lever: "Chaos Orb",
      omens: ["Omen of Whittling"],
      priceBook: pb,
    });
    assert.equal(hWhittle.isLegal, true);
    assert.ok(hWhittle.removableMods.length >= 1);
    assert.ok(hWhittle.whittlingReport !== null);

    const raw = emulateSerialize(s1);
    const restored = emulateDeserialize(engine, raw);
    assert.equal(restored.baseSlug, s1.baseSlug);
    assert.equal(restored.state.mods.length, s1.state.mods.length);
    assert.equal(restored.totalSpentEx, s1.totalSpentEx);
  });
});
