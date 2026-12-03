// SPDX-License-Identifier: GPL-3.0-only
import {
  type BridgeTransport,
  GAME_ID,
  normalizePoe2EquipmentSlot,
  readStringOr,
} from "@pob4agents/core";
import {
  applyAnointToAmuletRaw,
  applyRunesToItemRaw,
  computeParetoFrontier,
  eligibleRunesForItem,
  extractExistingAnoint,
  formatOrderedRecipe,
  type InstillRecipe,
  type ParetoRankingReport,
  type PriceLookup,
  priceInstillRecipe,
  type RankedCandidate,
  type RuneEntry,
  type RuneInstillCatalog,
  resolveItemAugmentTypes,
  resolveRunePriceEx,
  scoreStatLinesOffline,
  socketEffectMultiplier,
} from "@pob4agents/solvers";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readNumberArray,
  roundTo,
} from "../worker_adapter.js";
import { evalItemRawDeltasLive, findEquippedSlotRaw, readMetricValue } from "./live_eval_core.js";

export {
  type BuildProfile,
  evalItemRawDeltasLive,
  extractBuildProfile,
  findEquippedSlotRaw,
  parseTooltipMetricDelta,
  readMetricValue,
} from "./live_eval_core.js";

const ALLOCATES_LINE_RE = /^(?:\{[^}]+\})*allocates\s+(.+)$/i;
const IMPLICITS_RE = /^Implicits:\s*(\d+)\s*$/i;

export interface LiveParetoRankingReport extends ParetoRankingReport {
  readonly game: "poe2";
  readonly evalMode: "live_cow" | "offline_heuristic";
  readonly shortlistedFrom?: number | undefined;
  readonly slot?: string | undefined;
  readonly itemType?: string | undefined;
}

function stripAnointFromAmuletRaw(rawText: string): {
  readonly unanointedRaw: string;
  readonly existingAnoint: string | null;
} {
  const existing = extractExistingAnoint(rawText);
  if (existing === null) {
    return { unanointedRaw: rawText, existingAnoint: null };
  }
  const lines = rawText.split(/\r?\n/);
  const impIdx = lines.findIndex((ln) => IMPLICITS_RE.test(ln.trim()));
  let removedImplicit = false;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i] ?? "";
    if (ALLOCATES_LINE_RE.test(ln.trim())) {
      if (impIdx >= 0 && i > impIdx) {
        removedImplicit = true;
      }
      continue;
    }
    out.push(ln);
  }
  if (removedImplicit && impIdx >= 0) {
    const m = IMPLICITS_RE.exec((out[impIdx] ?? "").trim());
    if (m?.[1] !== undefined) {
      out[impIdx] = `Implicits: ${Math.max(0, Number.parseInt(m[1], 10) - 1)}`;
    }
  }
  return { unanointedRaw: out.join("\n"), existingAnoint: existing };
}

export interface EvaluateRunesLiveOptions {
  readonly catalog: RuneInstillCatalog;
  readonly slot?: string | undefined;
  readonly itemType?: string | undefined;
  readonly rawItemText?: string | undefined;
  readonly baseName?: string | undefined;
  readonly charLevel?: number | undefined;
  readonly isShaman?: boolean | undefined;
  readonly metric?: string | undefined;
  readonly maxBudgetEx?: number | undefined;
  readonly limit?: number | undefined;
  readonly topLiveEval?: number | undefined;
  readonly includeSocketBound?: boolean | undefined;
  readonly priceBook?: PriceLookup | undefined;
}

export async function evaluateRunesLive(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: EvaluateRunesLiveOptions,
): Promise<LiveParetoRankingReport> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const slotName = normalizePoe2EquipmentSlot(options.slot ?? "Body Armour", { command: "rune" });
  const metric = options.metric ?? "CombinedDPS";
  const warnings: string[] = [];

  let rawItemText = options.rawItemText ?? "";
  let itemType = options.itemType ?? "";
  let baseName = options.baseName ?? "";
  if (rawItemText.length === 0) {
    const equipped = await findEquippedSlotRaw(worker, slotName);
    rawItemText = equipped.rawText;
    itemType = itemType || readStringOr(equipped.meta, "type");
    baseName = baseName || readStringOr(equipped.meta, "baseName");
  }

  const parity = resolveItemAugmentTypes({
    itemType,
    rawText: rawItemText,
    baseName,
    socketBoundNames: options.catalog.socketBoundNames,
  });
  if (parity.isMirrored) {
    return {
      game: GAME_ID,
      kind: "rune",
      metric,
      evaluatedCount: 0,
      bisAnchor: null,
      budgetChampion: null,
      paretoFrontier: [],
      topCandidates: [],
      warnings: ["Target item is Mirrored; socketed runes cannot be changed."],
      evalMode: "live_cow",
      slot: slotName,
      itemType: itemType || undefined,
    };
  }

  let eligible = eligibleRunesForItem(
    parity,
    options.catalog,
    options.charLevel ?? 100,
    options.isShaman ?? false,
    options.includeSocketBound ?? false,
  );
  if (options.maxBudgetEx !== undefined) {
    const budget = options.maxBudgetEx;
    eligible = eligible.filter(([r]) => resolveRunePriceEx(r, options.priceBook)[0] <= budget);
  }

  const topLive = Math.max(1, options.topLiveEval ?? 28);
  const scored = eligible.map(([rune, mods]) => {
    const [costEx, src] = resolveRunePriceEx(rune, options.priceBook);
    const mult = socketEffectMultiplier(parity, rune.kind);
    const sc = scoreStatLinesOffline(mods, metric) * mult;
    return { rune, mods, costEx, src, mult, sc, eff: sc / Math.max(0.05, costEx) };
  });
  scored.sort((a, b) => b.sc - a.sc || b.eff - a.eff || a.costEx - b.costEx);
  const shortlist = scored.slice(0, topLive);

  let evalMode: "live_cow" | "offline_heuristic" = "live_cow";
  let candidates: RankedCandidate[] = [];

  try {
    const baseline = await readMetricValue(worker, metric);
    const validPairs: Array<{
      readonly entry: (typeof shortlist)[number];
      readonly mutatedRaw: string;
    }> = [];
    for (const entry of shortlist) {
      const applied = applyRunesToItemRaw(rawItemText, [entry.rune.name], options.catalog, {
        itemType,
        baseName,
        charLevel: options.charLevel,
        isShaman: options.isShaman,
        allowOverwriteBound: true,
      });
      if (!applied.ok) {
        warnings.push(
          `[rune-rank-skipped] Skipped \`${entry.rune.name}\` (${applied.error.message}).`,
        );
        continue;
      }
      validPairs.push({ entry, mutatedRaw: applied.value });
    }
    const deltas = await evalItemRawDeltasLive(
      worker,
      slotName,
      validPairs.map((p) => p.mutatedRaw),
      metric,
      baseline,
      warnings,
    );
    for (let i = 0; i < validPairs.length; i += 1) {
      const pair = validPairs[i];
      if (pair === undefined) continue;
      const gain = deltas[i] ?? 0;
      const gainPct = baseline > 0 ? roundTo((gain / baseline) * 100, 3) : 0;
      const r: RuneEntry = pair.entry.rune;
      candidates.push({
        name: r.name,
        zhCn: r.zhCn,
        costEx: pair.entry.costEx,
        gain: roundTo(gain, 4),
        gainPct,
        efficiencyPerEx: roundTo(gain / pair.entry.costEx, 4),
        priceSource: pair.entry.src,
        isPareto: false,
        isBisAnchor: false,
        isBudgetChampion: false,
        pctOfBis: 0,
        details: {
          kind: r.kind,
          reqLevel: r.reqLevel,
          isSocketBound: r.isSocketBound,
          effectiveMods: pair.entry.mods,
          effectMultiplier: roundTo(pair.entry.mult, 3),
        },
      });
    }
  } catch (error) {
    evalMode = "offline_heuristic";
    warnings.push(
      `[live-eval-degraded] Live CoW rune evaluation failed on \`${slotName}\` (${error instanceof Error ? error.message : String(error)}); fell back to offline heuristic scoring.`,
    );
    candidates = scored.map((entry) => ({
      name: entry.rune.name,
      zhCn: entry.rune.zhCn,
      costEx: entry.costEx,
      gain: roundTo(entry.sc, 4),
      gainPct: roundTo(entry.sc, 4),
      efficiencyPerEx: roundTo(entry.sc / entry.costEx, 4),
      priceSource: entry.src,
      isPareto: false,
      isBisAnchor: false,
      isBudgetChampion: false,
      pctOfBis: 0,
      details: {
        kind: entry.rune.kind,
        reqLevel: entry.rune.reqLevel,
        isSocketBound: entry.rune.isSocketBound,
        effectiveMods: entry.mods,
        effectMultiplier: roundTo(entry.mult, 3),
      },
    }));
  }

  const pf = computeParetoFrontier(candidates);
  return {
    game: GAME_ID,
    kind: "rune",
    metric,
    evaluatedCount: candidates.length,
    bisAnchor: pf.bisAnchor,
    budgetChampion: pf.budgetChampion,
    paretoFrontier: pf.paretoFrontier,
    topCandidates: pf.ranked.slice(0, Math.max(1, options.limit ?? 15)),
    warnings,
    evalMode,
    shortlistedFrom: evalMode === "live_cow" ? eligible.length : undefined,
    slot: slotName,
    itemType: itemType || undefined,
  };
}

export interface EvaluateInstillsLiveOptions {
  readonly catalog: RuneInstillCatalog;
  readonly metric?: string | undefined;
  readonly maxBudgetEx?: number | undefined;
  readonly limit?: number | undefined;
  readonly topLiveEval?: number | undefined;
  readonly priceBook?: PriceLookup | undefined;
}

export async function evaluateInstillsLive(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: EvaluateInstillsLiveOptions,
): Promise<LiveParetoRankingReport> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const metric = options.metric ?? "CombinedDPS";
  const warnings: string[] = [];

  const pricedPool: Array<{
    readonly instill: InstillRecipe;
    readonly costEx: number;
    readonly priceSource: string;
    readonly displayEn: string;
    readonly displayZh: string;
  }> = [];
  for (const inst of options.catalog.instills) {
    const priced = priceInstillRecipe(inst, options.catalog, options.priceBook);
    if (!priced.ok) {
      warnings.push(priced.error.message);
      continue;
    }
    if (options.maxBudgetEx !== undefined && priced.value.totalCostEx > options.maxBudgetEx) {
      continue;
    }
    const enFmt = formatOrderedRecipe(inst.recipe, options.catalog, "en");
    const zhFmt = formatOrderedRecipe(inst.recipe, options.catalog, "zh-CN");
    pricedPool.push({
      instill: inst,
      costEx: priced.value.totalCostEx,
      priceSource: priced.value.priceSources.join(","),
      displayEn: enFmt.ok ? enFmt.value : inst.recipe.join(" -> "),
      displayZh: zhFmt.ok ? zhFmt.value : inst.recipe.join(" -> "),
    });
  }

  const equippedAm = await findEquippedSlotRaw(worker, "Amulet");
  if (equippedAm.rawText.trim().length === 0) {
    return {
      game: GAME_ID,
      kind: "instill",
      metric,
      evaluatedCount: 0,
      bisAnchor: null,
      budgetChampion: null,
      paretoFrontier: [],
      topCandidates: [],
      warnings: ["No equipped Amulet found for live instillation evaluation."],
      evalMode: "live_cow",
    };
  }

  let allocIds = new Set<number>();
  try {
    const ts = await worker.call("get_tree_state", {});
    allocIds = new Set(readNumberArray(ts, "allocatedNodes").map((n) => Math.trunc(n)));
  } catch {
    allocIds = new Set();
  }

  const filteredPool = pricedPool.filter((p) => !allocIds.has(p.instill.nodeId));
  const activePool = filteredPool.length > 0 ? filteredPool : pricedPool;
  const kLimit = Math.max(1, options.topLiveEval ?? 20);
  const prescored = activePool
    .map((p) => {
      const sc = scoreStatLinesOffline(p.instill.stats, metric);
      return { ...p, sc, eff: sc / Math.max(0.05, p.costEx) };
    })
    .sort((a, b) => b.sc - a.sc || b.eff - a.eff || a.costEx - b.costEx)
    .slice(0, kLimit);

  let evalMode: "live_cow" | "offline_heuristic" = "live_cow";
  let candidates: RankedCandidate[] = [];

  try {
    const equippedBaseline = await readMetricValue(worker, metric);
    const { unanointedRaw, existingAnoint } = stripAnointFromAmuletRaw(equippedAm.rawText);

    const validPairs: Array<{
      readonly entry: (typeof prescored)[number];
      readonly mutated: string;
    }> = [];
    for (const entry of prescored) {
      const applied = applyAnointToAmuletRaw(equippedAm.rawText, entry.instill.name);
      if (!applied.ok) {
        warnings.push(applied.error.message);
        break;
      }
      validPairs.push({ entry, mutated: applied.value });
    }

    const batchRaws =
      existingAnoint !== null && validPairs.length > 0
        ? [unanointedRaw, ...validPairs.map((p) => p.mutated)]
        : validPairs.map((p) => p.mutated);

    const rawDeltas = await evalItemRawDeltasLive(
      worker,
      "Amulet",
      batchRaws,
      metric,
      equippedBaseline,
      warnings,
    );

    const deltaUnanointed =
      existingAnoint !== null && rawDeltas.length > 0 ? (rawDeltas[0] ?? 0) : 0;
    const candDeltas =
      existingAnoint !== null && rawDeltas.length > 0 ? rawDeltas.slice(1) : rawDeltas;
    const unanointedBaseline = equippedBaseline + deltaUnanointed;

    for (let i = 0; i < validPairs.length; i += 1) {
      const pair = validPairs[i];
      if (pair === undefined) continue;
      const gainVsEq = candDeltas[i] ?? 0;
      const gainVsUn = gainVsEq - deltaUnanointed;
      const gainPctEq = equippedBaseline > 0 ? roundTo((gainVsEq / equippedBaseline) * 100, 3) : 0;
      const gainPctUn =
        unanointedBaseline > 0 ? roundTo((gainVsUn / unanointedBaseline) * 100, 3) : 0;
      candidates.push({
        name: pair.entry.instill.name,
        zhCn: pair.entry.instill.zhCn,
        costEx: pair.entry.costEx,
        gain: roundTo(gainVsUn, 4),
        gainPct: gainPctUn,
        efficiencyPerEx: roundTo(gainVsUn / pair.entry.costEx, 4),
        priceSource: pair.entry.priceSource,
        isPareto: false,
        isBisAnchor: false,
        isBudgetChampion: false,
        pctOfBis: 0,
        details: {
          nodeId: pair.entry.instill.nodeId,
          orderedRecipe: pair.entry.instill.recipe,
          orderedDisplayEn: pair.entry.displayEn,
          orderedDisplayZh: pair.entry.displayZh,
          stats: pair.entry.instill.stats,
          existingAnoint,
          gainVsEquipped: roundTo(gainVsEq, 4),
          gainPctVsEquipped: gainPctEq,
          gainVsUnanointed: roundTo(gainVsUn, 4),
          gainPctVsUnanointed: gainPctUn,
        },
      });
    }
  } catch (error) {
    evalMode = "offline_heuristic";
    warnings.push(
      `[live-eval-degraded] Live CoW instillation evaluation failed (${error instanceof Error ? error.message : String(error)}); fell back to offline heuristic scoring.`,
    );
    candidates = activePool.map((p) => {
      const gain = scoreStatLinesOffline(p.instill.stats, metric);
      return {
        name: p.instill.name,
        zhCn: p.instill.zhCn,
        costEx: p.costEx,
        gain: roundTo(gain, 4),
        gainPct: roundTo(gain, 4),
        efficiencyPerEx: roundTo(gain / p.costEx, 4),
        priceSource: p.priceSource,
        isPareto: false,
        isBisAnchor: false,
        isBudgetChampion: false,
        pctOfBis: 0,
        details: {
          nodeId: p.instill.nodeId,
          orderedRecipe: p.instill.recipe,
          orderedDisplayEn: p.displayEn,
          orderedDisplayZh: p.displayZh,
          stats: p.instill.stats,
        },
      };
    });
  }

  const pf = computeParetoFrontier(candidates);
  return {
    game: GAME_ID,
    kind: "instill",
    metric,
    evaluatedCount: candidates.length,
    bisAnchor: pf.bisAnchor,
    budgetChampion: pf.budgetChampion,
    paretoFrontier: pf.paretoFrontier,
    topCandidates: pf.ranked.slice(0, Math.max(1, options.limit ?? 15)),
    warnings,
    evalMode,
    shortlistedFrom: evalMode === "live_cow" ? activePool.length : undefined,
  };
}
