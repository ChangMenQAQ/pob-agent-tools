// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionsForMdpState,
  CraftMdpSolver,
  craftingModFromEntry,
  createCraftingState,
  createFreshMdpState,
  type MdpState,
  PoolStatsCache,
  PriceBook,
  solveCraftWorkloadCase,
  Xorshift64Star,
} from "../src/index.js";
import { loadRealCatalog, loadRealEngine, loadWorkloadCraftCases } from "./ssot_fixture_loader.js";

describe("Normative PRNG, Workload S1 Golden Parity & Production CraftMdpSolver", () => {
  const catalog = loadRealCatalog();
  const engine = loadRealEngine();
  const workloadDoc = loadWorkloadCraftCases();
  const solver = new CraftMdpSolver(engine);

  // =========================================================================
  // WORKLOAD_SPEC.md#S1.7 Normative xorshift64* Verification Vectors
  // =========================================================================
  it("matches WORKLOAD_SPEC.md#S1.7 xorshift64* 5-step normative vectors bit-for-bit", () => {
    const expected = [
      { stateHex: "0x03F721DFFE39B342", outputHex: "0x0D83B3E29A21487A", u: 0.052790873358508184 },
      { stateHex: "0x5830920757D41153", outputHex: "0x54C44C79F1FE9D67", u: 0.33112028100185353 },
      { stateHex: "0x44DA53DEC8EB16D8", outputHex: "0xA845F342007A0E78", u: 0.65731735574124894 },
      { stateHex: "0xB334115D4185B10D", outputHex: "0x7D6E0B878A794779", u: 0.48996040400604546 },
      { stateHex: "0x8B97815F8AA18089", outputHex: "0x90D8D6E5A10DD485", u: 0.56580870729617705 },
    ];
    const rng = new Xorshift64Star();
    for (const exp of expected) {
      const step = rng.nextStep();
      assert.equal(step.stateHex, exp.stateHex);
      assert.equal(step.outputHex, exp.outputHex);
      assert.ok(Math.abs(step.u - exp.u) <= 1e-15);
    }
  });

  // =========================================================================
  // WORKLOAD_SPEC.md#S1.8 Exact Golden Parity on craft_cases.json
  // =========================================================================
  it("achieves exact golden parity on Workload S1 craft_cases.json (wand_3t, wand_4t, ring_5t)", () => {
    assert.equal(workloadDoc.cases.length, 3);
    for (const c of workloadDoc.cases) {
      assert.ok(c.golden !== undefined, `Missing golden expectation for ${c.caseId}`);
      const res = solveCraftWorkloadCase(
        catalog.modsView,
        c,
        workloadDoc.pricesEx,
        workloadDoc.categoryFallbackPricesEx,
      );
      assert.equal(res.caseId, c.golden.caseId);
      assert.equal(res.stateCount, c.golden.stateCount, `${c.caseId} stateCount mismatch`);
      assert.equal(res.policyIters, c.golden.policyIters, `${c.caseId} policyIters mismatch`);
      assert.ok(
        Math.abs(res.expectedEx - c.golden.expectedEx) <= 1e-3,
        `${c.caseId} expectedEx ${res.expectedEx} vs golden ${c.golden.expectedEx}`,
      );
      assert.equal(res.p50Ex, c.golden.p50Ex, `${c.caseId} p50Ex mismatch`);
      assert.equal(res.p80Ex, c.golden.p80Ex, `${c.caseId} p80Ex mismatch`);
      assert.equal(res.p95Ex, c.golden.p95Ex, `${c.caseId} p95Ex mismatch`);
      assert.equal(res.restartRate, c.golden.restartRate, `${c.caseId} restartRate mismatch`);
    }
  });

  // =========================================================================
  // 558ae24 Regression: Amethyst Ring 5-target Bellman convergence
  // =========================================================================
  it("converges cleanly on 5-target Amethyst Ring (558ae24 non-restart init & tol cap regression)", () => {
    const plan = solver.planCraft(
      "Amethyst Ring",
      82,
      [
        "T2 Maximum Life",
        "T2 Maximum Mana",
        "T2 Fire Resistance",
        "T2 Cold Resistance",
        "T2 Lightning Resistance",
      ],
      { nSims: 300, seed: 42 },
    );

    assert.ok(plan.mdpIterations > 1, `Expected mdpIterations > 1, got ${plan.mdpIterations}`);
    assert.ok(
      plan.expectedCostEx > 0 && plan.expectedCostEx < 1e9,
      `Expected finite cost, got ${plan.expectedCostEx}`,
    );
    assert.ok(
      plan.policySteps.length >= 2,
      `Expected multi-step playbook, got ${plan.policySteps.length}`,
    );
    assert.notEqual(plan.policySteps[0]?.action, "Restart (Fresh Base)");
    assert.notEqual(plan.policySteps[1]?.action, "Restart (Fresh Base)");
    assert.ok(
      plan.p50CostEx > 0 && plan.p95CostEx >= plan.p80CostEx && plan.p80CostEx >= plan.p50CostEx,
    );
  });

  // =========================================================================
  // Fractured Target Immunity on Perfect Essence / Alloy + Sinistral/Dextral
  // =========================================================================
  it("protects fractured target bit 0 on Perfect Essence / Alloy and omits illegal Sinistral Crystallisation", () => {
    const base = engine.resolveBase("Attuned Wand");
    const pb = PriceBook.build();

    // Find a prefix target (Spell Damage) and a second target satisfied by a Perfect Essence on Wands
    const t0 = engine.resolveTarget(base.poe2dbSlug, "T2 Spell Damage", 82);
    assert.equal(t0.affixSide, "prefix");

    const wandPerfEss = engine.listLevers("perfect_or_corrupted_essence").find((lv) => {
      const mid = lv.forcedMods[base.poe2dbSlug];
      if (!mid || lv.name === "Essence of the Abyss") return false;
      const entry = engine.getModTiers(base.poe2dbSlug).find((m) => m.modId === mid);
      return entry !== undefined && entry.familyId !== t0.familyId;
    });
    assert.ok(wandPerfEss, "Expected a Perfect Essence applicable to Wands");
    const forcedModId = wandPerfEss.forcedMods[base.poe2dbSlug];
    assert.ok(forcedModId);
    const forcedEntry = engine.getModTiers(base.poe2dbSlug).find((m) => m.modId === forcedModId);
    assert.ok(forcedEntry);
    const t1 = engine.resolveTarget(base.poe2dbSlug, { modId: forcedEntry.modId }, 82);
    const targets = [t0, t1];
    const cache = new PoolStatsCache(engine, base, 82, targets, pb);
    const freshKey = createFreshMdpState();

    // Case 1: fractured target0 (prefix) + 1 junk prefix + 1 junk suffix (2P/1S)
    const stCase1: MdpState = {
      rarity: "RARE",
      hitMask: 1, // bit 0 hit
      nPref: 2,
      nSuff: 1,
      hasCrafted: false,
      hasDesecrated: false,
      hasFracturedTarget: true,
      hasAbyssMark: false,
    };
    const acts1 = actionsForMdpState(stCase1, freshKey, base, 82, targets, cache, 2.0);
    const essPlain = acts1.find((a) => a.leverName === wandPerfEss.name && a.omens.length === 0);
    const essSinistral = acts1.find(
      (a) =>
        a.leverName === wandPerfEss.name && a.omens.includes("Omen of Sinistral Crystallisation"),
    );
    assert.ok(essPlain, "Expected unconstrained Perfect Essence action in Case 1");
    assert.ok(essSinistral, "Expected Sinistral Crystallisation action in Case 1");

    // Bit 0 MUST be preserved in 100% of outcomes!
    for (const [ns] of essPlain.transitions) {
      assert.equal(
        (ns.hitMask & 1) !== 0,
        true,
        "Unconstrained Perfect Essence must never remove fractured target 0",
      );
      assert.equal(ns.hasCrafted, true);
    }
    assert.equal(essPlain.transitions.length, 2);
    assert.ok(Math.abs((essPlain.transitions[0]?.[1] ?? 0) - 0.5) < 1e-6);

    assert.equal(essSinistral.transitions.length, 1);
    const sinNext = essSinistral.transitions[0];
    assert.ok(sinNext);
    assert.equal(Math.abs(sinNext[1] - 1.0) < 1e-6, true);
    assert.equal((sinNext[0].hitMask & 1) !== 0, true);

    // Case 2: ONLY fractured target0 on prefix side (1P/2S) -> Sinistral Crystallisation MUST be omitted!
    const stCase2: MdpState = {
      rarity: "RARE",
      hitMask: 1,
      nPref: 1,
      nSuff: 2,
      hasCrafted: false,
      hasDesecrated: false,
      hasFracturedTarget: true,
      hasAbyssMark: false,
    };
    const acts2 = actionsForMdpState(stCase2, freshKey, base, 82, targets, cache, 2.0);
    const illegalSinistral = acts2.find(
      (a) =>
        a.leverName === wandPerfEss.name && a.omens.includes("Omen of Sinistral Crystallisation"),
    );
    assert.equal(
      illegalSinistral,
      undefined,
      "Sinistral Crystallisation must be omitted when the only prefix is fractured",
    );
  });

  // =========================================================================
  // #23 Buy-vs-Craft hook, SSF exclusions, and already-satisfied zero cost
  // =========================================================================
  it("integrates #23 Buy-vs-Craft, SSF excluded levers, and 0-cost already-satisfied items", () => {
    const planBuy = solver.planCraft(
      "Amethyst Ring",
      82,
      ["T2 Maximum Life", "T2 Fire Resistance"],
      {
        buyPriceEx: 1.0,
        baseCostEx: 2.0,
        nSims: 200,
        seed: 7,
      },
    );
    assert.equal(planBuy.recommendation, "buy");
    assert.ok(planBuy.buyVsCraft !== null);
    assert.equal(planBuy.buyVsCraft.recommendation, "buy_finished");

    const planSsf = solver.planCraft(
      "Amethyst Ring",
      82,
      ["T2 Maximum Life", "T2 Fire Resistance"],
      {
        excluded: ["Omen of Whittling", "Omen of Sinistral Exaltation"],
        nSims: 200,
        seed: 7,
      },
    );
    for (const step of planSsf.policySteps) {
      assert.equal(step.omens.includes("Omen of Whittling"), false);
      assert.equal(step.omens.includes("Omen of Sinistral Exaltation"), false);
    }

    // Already-satisfied rare ring -> 0 expected crafting cost
    const ring = engine.resolveBase("Amethyst Ring");
    const tLife = engine.resolveTarget("Rings", "T2 Maximum Life", 82);
    const hitId = [...tLife.matchingModIds][0];
    const hitEntry = engine.getModTiers("Rings", "normal").find((m) => m.modId === hitId);
    assert.ok(hitEntry);
    const doneState = createCraftingState(ring, 82, {
      rarity: "RARE",
      mods: [craftingModFromEntry(hitEntry)],
    });
    const planDone = solver.planCraft(ring, 82, ["T2 Maximum Life"], {
      startingState: doneState,
      nSims: 50,
      seed: 1,
    });
    assert.equal(planDone.expectedCostEx, 0);
    assert.equal(planDone.policySteps.length, 0);
  });
});
