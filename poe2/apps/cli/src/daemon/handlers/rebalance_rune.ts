// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  type CraftSlotCandidateBundle,
  evaluateInstillsLive,
  evaluateRunesLive,
  inspectSkillGroups,
  optimizeCraftForSlot,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";
import { normalizeSlotName } from "@pob4agents/lua-bridge";
import {
  buildDeficitOptionsFromReservations,
  buildOfflineSpiritPackOptions,
  type CurrentSpiritReservation,
  filterCompatibleSpiritOptions,
  isSpiritActiveGemName,
  isUnknownArray,
  OFFLINE_SPIRIT_BUFF_PRESETS,
  solveSpiritPlan,
  spiritDeficit,
  statSnapshotFromPobStats,
} from "@pob4agents/solvers";
import { loadCraftEngine, loadRuneInstillCatalog } from "../../assets/data_loader.js";
import type { DaemonRpcHost } from "../types.js";
import { requireBridgePool } from "./engine.js";
import { runLiveFixGaps } from "./live_rebalance.js";
import {
  appendRedTextGateWarningIfNeeded,
  ensureSlotRedTextGate,
  markSlotRedTextProbeDegraded,
  refreshSlotRedTextGate,
} from "./red_text_gate.js";
import { runKeepingRev, wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

async function runOnSlot<T extends object>(
  host: DaemonRpcHost,
  rawTarget: string | undefined,
  fn: (worker: AnalyzerWorker) => Promise<T>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(rawTarget);
  const rec = host.requireLoadedSlot(target);
  const pool = requireBridgePool(host);
  return pool.runOnSlot(target, async (client) => {
    await host.ensureSlotRehydrated(target, client);
    const worker = wrapBridgeClientAsAnalyzerWorker(client, rec, host.engineDir, () =>
      host.persistSlotsRecovery(),
    );
    const result = await fn(worker);
    return Object.fromEntries(Object.entries(result));
  });
}

function parseCandidateBundles(raw: unknown): CraftSlotCandidateBundle[] {
  if (!isUnknownArray(raw)) {
    return [];
  }
  const out: CraftSlotCandidateBundle[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const baseName = readNonBlankString(item, "baseName");
    const rawTargets = isUnknownArray(item.targets)
      ? item.targets.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];
    if (baseName === undefined || rawTargets.length === 0) {
      continue;
    }
    out.push({
      label: readNonBlankString(item, "label") ?? `${baseName} (${rawTargets.join(", ")})`,
      baseName,
      ilvl: readOptionalNumber(item, "ilvl") ?? 82,
      targets: rawTargets,
      estimatedDpsGainPct: readOptionalNumber(item, "estimatedDpsGainPct"),
      estimatedEhpGainPct: readOptionalNumber(item, "estimatedEhpGainPct"),
    });
  }
  return out;
}

async function handleLiveSpiritRpc(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const target = readNonBlankString(params, "target");
  host.requireLoadedSlot(target);
  const metric = readNonBlankString(params, "metric") ?? "CombinedDPS";
  const fullRepack = readOptionalBoolean(params, "full_repack") === true;
  const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });

  return runOnSlot(host, target, async (worker) => {
    const info = await worker.call("get_build_info", {});
    const statsRes = await worker.call("get_stats", {});
    const rawStats = isRecord(statsRes.stats) ? statsRes.stats : {};
    const skills = await inspectSkillGroups(worker).catch(() => null);
    const snap = statSnapshotFromPobStats(rawStats, {
      level: readOptionalNumber(info, "level") ?? 90,
      ascendancy: readNonBlankString(info, "ascendClassName") ?? "",
    });

    const mana = readOptionalNumber(rawStats, "Mana") ?? 0;
    const life = readOptionalNumber(rawStats, "Life") ?? 0;
    const energyShield = readOptionalNumber(rawStats, "EnergyShield") ?? 0;
    const isCI = life <= 1 && energyShield > 0;
    const hasBloodMagic = mana <= 0;

    const buffCostByName = new Map<string, number>(
      OFFLINE_SPIRIT_BUFF_PRESETS.map(([name, , cost]) => [name.toLowerCase(), cost]),
    );
    const supportCostByName = new Map<string, number>(
      catalog.spiritSupports.map((s) => [s.name.toLowerCase(), s.spiritCost]),
    );

    const currentReservations: CurrentSpiritReservation[] = [];
    let mainSkillIsAttack = false;
    let mainSkillIsSpell = false;
    const groups = skills?.groups ?? [];
    const mainIdx = skills?.mainSocketGroup ?? 1;

    for (let i = 0; i < groups.length; i += 1) {
      const grp = groups[i];
      if (grp === undefined || grp.enabled === false) {
        continue;
      }
      const grpLabel = readNonBlankString(grp, "label") ?? `Group #${i + 1}`;
      const rawGems = isUnknownArray(grp.gems) ? grp.gems : [];
      let groupHasSpiritActive = false;

      for (const g of rawGems) {
        if (!isRecord(g) || g.enabled === false) {
          continue;
        }
        const gName = readNonBlankString(g, "name") ?? readNonBlankString(g, "nameSpec") ?? "";
        const gSkillId = readNonBlankString(g, "skillId") ?? "";
        if (gName.length === 0) {
          continue;
        }
        const isSupport = g.isSupport === true;
        const lowName = gName.toLowerCase();

        if (i + 1 === mainIdx && !isSupport) {
          if (
            /\b(?:slam|strike|shot|arrow|boneshatter|sunder|stampede|hammer|earthquake|whirling|flurry|shards|cleave|attack)\b/i.test(
              gName,
            )
          ) {
            mainSkillIsAttack = true;
          }
          if (
            /\b(?:spark|arc|fireball|comet|frostbolt|ice nova|essence drain|contagion|detonate|hexblast|conduit|eye of winter|ball lightning|flame wall|ember|incinerate|cold snap|spell)\b/i.test(
              gName,
            )
          ) {
            mainSkillIsSpell = true;
          }
        }

        if (!isSupport && isSpiritActiveGemName(gName, gSkillId)) {
          groupHasSpiritActive = true;
          currentReservations.push({
            groupIndex: i + 1,
            label: grpLabel,
            name: gName,
            isSupport: false,
            spiritCost: buffCostByName.get(lowName) ?? 30,
          });
        } else if (isSupport) {
          const supCost = supportCostByName.get(lowName);
          if (supCost !== undefined && supCost > 0) {
            currentReservations.push({
              groupIndex: i + 1,
              label: grpLabel,
              name: gName,
              isSupport: true,
              spiritCost: supCost,
            });
          }
        }
      }
      if (groupHasSpiritActive && currentReservations.length === 0) {
        currentReservations.push({
          groupIndex: i + 1,
          label: grpLabel,
          name: grpLabel,
          isSupport: false,
          spiritCost: 30,
        });
      }
    }

    const deficit = spiritDeficit(snap);
    const rawOptions = buildOfflineSpiritPackOptions(catalog.spiritSupports, metric);
    const { compatible, excluded } = filterCompatibleSpiritOptions(rawOptions, {
      hasBloodMagic,
      mana,
      life,
      energyShield,
      isCI,
      mainSkillIsAttack,
      mainSkillIsSpell,
      currentReservationNames: currentReservations.map((r) => r.name),
    });

    const isDeficit = deficit > 0;
    const budgetForPack =
      snap.spiritReserved > 0 && !fullRepack
        ? Math.max(0, Math.floor(snap.spiritUnreserved))
        : Math.max(0, Math.floor(snap.spiritTotal));

    const deficitOptions = isDeficit
      ? buildDeficitOptionsFromReservations(currentReservations)
      : [];
    const plan = solveSpiritPlan({
      mode: isDeficit ? "deficit" : "pack",
      targetSpirit: isDeficit ? deficit : budgetForPack,
      options: isDeficit ? (deficitOptions.length > 0 ? deficitOptions : compatible) : compatible,
    });

    return {
      ...plan,
      ok: true,
      game: GAME_ID,
      evalMode: "live_daemon_slot",
      spiritTotal: snap.spiritTotal,
      spiritReserved: snap.spiritReserved,
      spiritUnreserved: snap.spiritUnreserved,
      mana,
      life,
      energyShield,
      hasBloodMagic,
      isCI,
      currentReservations,
      excludedIncompatible: excluded,
      skillGroupCount: groups.length,
      applied: false,
    };
  });
}

export function registerRebalanceRuneRpcHandlers(host: DaemonRpcHost): void {
  // Alias `rpc` -> `bridge_rpc` for Python-Oracle compatibility (`trade_generate_query`, etc.).
  host.registerRpcHandler("rpc", async (params) => {
    const res = await host.runBridgeRpc(params);
    return isRecord(res.result) ? res.result : res;
  });

  host.registerRpcHandler("rune_rank", async (params) => {
    const target = readNonBlankString(params, "target");
    const rec = host.requireLoadedSlot(target);
    const ack = readNonBlankString(params, "red_text_ack");
    const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });
    const report = await runOnSlot(host, target, async (worker) => {
      const gate = await ensureSlotRedTextGate(rec, worker);
      const out = await evaluateRunesLive(worker, {
        catalog,
        slot: readNonBlankString(params, "slot"),
        itemType: readNonBlankString(params, "item_type"),
        baseName: readNonBlankString(params, "base_name"),
        charLevel: readOptionalNumber(params, "level"),
        isShaman: readOptionalBoolean(params, "shaman"),
        metric: readNonBlankString(params, "metric") ?? "CombinedDPS",
        maxBudgetEx: readOptionalNumber(params, "budget"),
        limit: readOptionalNumber(params, "limit") ?? 12,
        topLiveEval: readOptionalNumber(params, "top_live_eval") ?? 28,
      });
      return appendRedTextGateWarningIfNeeded(rec, gate, ack, {
        ...out,
        ok: true,
        game: GAME_ID,
        patch: catalog.version,
      });
    });
    return report;
  });

  host.registerRpcHandler("rank_instill", async (params) => {
    const target = readNonBlankString(params, "target");
    host.requireLoadedSlot(target);
    const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });
    const report = await runOnSlot(host, target, (worker) =>
      evaluateInstillsLive(worker, {
        catalog,
        metric: readNonBlankString(params, "metric") ?? "CombinedDPS",
        maxBudgetEx: readOptionalNumber(params, "budget"),
        limit: readOptionalNumber(params, "limit") ?? 15,
        topLiveEval: readOptionalNumber(params, "top_live_eval") ?? 20,
      }),
    );
    return { ...report, ok: true, game: GAME_ID, patch: catalog.version };
  });

  host.registerRpcHandler("fix_gaps", async (params) => {
    const target = readNonBlankString(params, "target");
    const rec = host.requireLoadedSlot(target);
    const overcapTarget = readOptionalNumber(params, "overcap") ?? 20;
    const chaosTarget = readOptionalNumber(params, "chaos_target") ?? 0;
    const apply = readOptionalBoolean(params, "apply") === true;
    const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });

    return runOnSlot(host, target, async (worker) => {
      const run = () => runLiveFixGaps(worker, catalog, { overcapTarget, chaosTarget, apply });
      const res = await (apply ? run() : runKeepingRev(rec, run));
      if (apply) {
        await refreshSlotRedTextGate(rec, worker).catch(() => markSlotRedTextProbeDegraded(rec));
      }
      return res;
    });
  });

  host.registerRpcHandler("spirit", (params) => handleLiveSpiritRpc(host, params));

  host.registerRpcHandler("craft_for_slot", async (params) => {
    const target = readNonBlankString(params, "target");
    const rec = host.requireLoadedSlot(target);
    const ack = readNonBlankString(params, "red_text_ack");
    const slot = readNonBlankString(params, "slot");
    const budgetEx = readOptionalNumber(params, "budgetEx");
    if (slot === undefined || budgetEx === undefined || budgetEx <= 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "craft_for_slot requires 'slot' and positive 'budgetEx'.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const candidates = parseCandidateBundles(params.candidates);
    const engine = loadCraftEngine({ assetsDir: host.assetsDir, env: host.getEnv() });
    const rawRealm = readNonBlankString(params, "realm");
    const realm = rawRealm === "tw" || rawRealm === "cn" ? rawRealm : "intl";

    return runOnSlot(host, target, async (worker) => {
      const gate = await ensureSlotRedTextGate(rec, worker);
      const out = await optimizeCraftForSlot({
        slot,
        budgetEx,
        engine,
        candidates,
        worker,
        realm,
        nSims: readOptionalNumber(params, "nSims"),
        seed: readOptionalNumber(params, "seed"),
      });
      return appendRedTextGateWarningIfNeeded(rec, gate, ack, { ...out });
    });
  });
}
