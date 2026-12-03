// SPDX-License-Identifier: GPL-3.0-only
import type { SpiritSupportEntry } from "../rune/catalog.js";
import { compareAscii } from "../shared/guards.js";
import type { MissingSpiritQuest, SpiritKnapsackPlan, SpiritOption } from "./types.js";

export const CAMPAIGN_SPIRIT_QUESTS: ReadonlyArray<readonly [string, string, number]> = [
  ["questAct 1FreythornKing In The Mists", "Act 1 Freythorn: King in the Mists", 30],
  ["questAct 3Azak BogIgnagduk", "Act 3 Azak Bog: Ignagduk", 30],
  ["questInterlude 3Kriar VillageLythara", "Interlude 3 Kriar Village: Lythara", 40],
];

export const OFFLINE_SPIRIT_BUFF_PRESETS: ReadonlyArray<
  readonly [string, string, number, number, number]
> = [
  ["Wind Dancer", "buff_wind_dancer", 30, 8.0, 26.0],
  ["Ghost Dance", "buff_ghost_dance", 30, 0.0, 28.0],
  ["Herald of Ice", "buff_hoi", 30, 22.0, 4.0],
  ["Herald of Thunder", "buff_hot", 30, 24.0, 2.0],
  ["Herald of Ash", "buff_hoa", 30, 18.0, 0.0],
  ["Archmage", "buff_archmage", 100, 75.0, 0.0],
  ["Blasphemy", "buff_blasphemy", 60, 28.0, 18.0],
  ["Cast on Critical", "buff_coc", 100, 68.0, 0.0],
  ["Grim Feast", "buff_grim_feast", 30, 0.0, 32.0],
  ["Charge Regulation", "buff_charge_reg", 30, 20.0, 12.0],
];

export const SPIRIT_ACTIVE_NAMES: ReadonlySet<string> = new Set([
  "alchemist's boon",
  "archmage",
  "arctic armour",
  "attrition",
  "barkskin",
  "berserk",
  "blasphemy",
  "blink",
  "briarpatch",
  "charge regulation",
  "combat frenzy",
  "convalescence",
  "defiance banner",
  "dread banner",
  "elemental conflux",
  "eternal rage",
  "explosive transmutation",
  "ghost dance",
  "grim feast",
  "herald of ash",
  "herald of blood",
  "herald of ice",
  "herald of plague",
  "herald of thunder",
  "iron ward",
  "leylines",
  "lingering illusion",
  "magma barrier",
  "mana remnants",
  "barrier invocation",
  "cast on critical",
  "cast on dodge",
  "cast on elemental ailment",
  "cast on melee kill",
  "cast on melee stun",
  "cast on minion death",
  "elemental invocation",
  "feral invocation",
  "mirage archer",
  "reaper's invocation",
  "remnants of kalguur",
  "overwhelming presence",
  "plague bearer",
  "raging spirits",
  "ravenous swarm",
  "rhoa mount",
  "sacrifice",
  "savage fury",
  "scavenged plating",
  "shard scavenger",
  "siphon elements",
  "bind spectre",
  "time of need",
  "trail of caltrops",
  "trinity",
  "verisium manifestations",
  "war banner",
  "wind dancer",
  "withering presence",
  "wolf pack",
]);

export function isSpiritActiveGemName(name: string, skillId = ""): boolean {
  const lowName = name.trim().toLowerCase();
  const lowId = skillId.trim().toLowerCase();
  if (lowId.endsWith("player") && SPIRIT_ACTIVE_NAMES.has(lowName)) {
    return true;
  }
  return (
    SPIRIT_ACTIVE_NAMES.has(lowName) ||
    lowName.startsWith("spectre:") ||
    lowName.startsWith("herald of ") ||
    lowName.startsWith("skeletal ")
  );
}

interface DeficitDpCell {
  readonly obj: number;
  readonly loss: number;
  readonly freed: number;
  readonly cnt: number;
  readonly picks: readonly SpiritOption[];
}

function isBetterDeficitCell(cand: DeficitDpCell, prev: DeficitDpCell): boolean {
  if (cand.obj < prev.obj - 1e-12) {
    return true;
  }
  if (Math.abs(cand.obj - prev.obj) <= 1e-12) {
    if (cand.freed !== prev.freed) {
      return cand.freed < prev.freed;
    }
    if (cand.loss !== prev.loss) {
      return cand.loss < prev.loss;
    }
    return cand.cnt < prev.cnt;
  }
  return false;
}

export function solveDeficitKnapsack(
  options: readonly SpiritOption[],
  deficit: number,
): { readonly selected: readonly SpiritOption[]; readonly freedSpirit: number } {
  const cap = Math.floor(deficit);
  if (cap <= 0 || options.length === 0) {
    return { selected: [], freedSpirit: 0 };
  }

  const grouped = new Map<string, SpiritOption[]>();
  for (const opt of options) {
    if (opt.spiritDelta > 0) {
      const list = grouped.get(opt.choiceGroup) ?? [];
      list.push(opt);
      grouped.set(opt.choiceGroup, list);
    }
  }
  if (grouped.size === 0) {
    return { selected: [], freedSpirit: 0 };
  }

  const infCell: DeficitDpCell = {
    obj: Number.POSITIVE_INFINITY,
    loss: Number.POSITIVE_INFINITY,
    freed: 0,
    cnt: 0,
    picks: [],
  };
  let dp: DeficitDpCell[] = Array.from({ length: cap + 1 }, () => infCell);
  dp[0] = { obj: 0.0, loss: 0.0, freed: 0, cnt: 0, picks: [] };

  const overshootW = 0.005;
  const groupKeys = [...grouped.keys()].sort(compareAscii);

  for (const gKey of groupKeys) {
    const gOpts = grouped.get(gKey) ?? [];
    const nxt = [...dp];
    for (let curS = 0; curS < cap; curS += 1) {
      const cur = dp[curS];
      if (cur === undefined || !Number.isFinite(cur.loss)) {
        continue;
      }
      for (const opt of gOpts) {
        const newFreed = cur.freed + opt.spiritDelta;
        const ns = Math.min(cap, newFreed);
        const candLoss = cur.loss + Math.max(0.0, opt.lossScore);
        const overshoot = ns === cap ? Math.max(0, newFreed - cap) : 0;
        const cand: DeficitDpCell = {
          obj: candLoss + overshoot * overshootW,
          loss: candLoss,
          freed: newFreed,
          cnt: cur.cnt + 1,
          picks: [...cur.picks, opt],
        };
        const prev = nxt[ns];
        if (prev !== undefined && isBetterDeficitCell(cand, prev)) {
          nxt[ns] = cand;
        }
      }
    }
    dp = nxt;
  }

  const capCell = dp[cap];
  if (capCell !== undefined && Number.isFinite(capCell.loss)) {
    const freed = capCell.picks.reduce((acc, o) => acc + o.spiritDelta, 0);
    return { selected: capCell.picks, freedSpirit: freed };
  }

  for (let s = cap - 1; s >= 1; s -= 1) {
    const cell = dp[s];
    if (cell !== undefined && Number.isFinite(cell.loss)) {
      const freed = cell.picks.reduce((acc, o) => acc + o.spiritDelta, 0);
      return { selected: cell.picks, freedSpirit: freed };
    }
  }
  return { selected: [], freedSpirit: 0 };
}

interface ForwardDpCell {
  readonly val: number;
  readonly picks: readonly SpiritOption[];
}

export function solveForwardSpiritKnapsack(
  options: readonly SpiritOption[],
  budget: number,
): { readonly selected: readonly SpiritOption[]; readonly usedSpirit: number } {
  const cap = Math.floor(budget);
  if (cap <= 0 || options.length === 0) {
    return { selected: [], usedSpirit: 0 };
  }

  const grouped = new Map<string, SpiritOption[]>();
  for (const opt of options) {
    if (opt.spiritDelta > 0 && opt.spiritDelta <= cap && opt.valueScore > 0.0) {
      const list = grouped.get(opt.choiceGroup) ?? [];
      list.push(opt);
      grouped.set(opt.choiceGroup, list);
    }
  }
  if (grouped.size === 0) {
    return { selected: [], usedSpirit: 0 };
  }

  const emptyCell: ForwardDpCell = { val: -1.0, picks: [] };
  let dp: ForwardDpCell[] = Array.from({ length: cap + 1 }, () => emptyCell);
  dp[0] = { val: 0.0, picks: [] };

  const groupKeys = [...grouped.keys()].sort(compareAscii);
  for (const gKey of groupKeys) {
    const gOpts = grouped.get(gKey) ?? [];
    const nxt = [...dp];
    for (let curS = 0; curS <= cap; curS += 1) {
      const cur = dp[curS];
      if (cur === undefined || cur.val < 0.0) {
        continue;
      }
      for (const opt of gOpts) {
        const ns = curS + opt.spiritDelta;
        if (ns <= cap) {
          const candVal = cur.val + opt.valueScore;
          const prev = nxt[ns];
          if (prev !== undefined && candVal > prev.val + 1e-12) {
            nxt[ns] = { val: candVal, picks: [...cur.picks, opt] };
          }
        }
      }
    }
    dp = nxt;
  }

  let bestS = 0;
  let bestVal = dp[0]?.val ?? 0.0;
  for (let s = 1; s <= cap; s += 1) {
    const val = dp[s]?.val ?? -1.0;
    if (val > bestVal + 1e-12) {
      bestVal = val;
      bestS = s;
    }
  }
  if (bestVal <= 0.0) {
    return { selected: [], usedSpirit: 0 };
  }
  const chosen = dp[bestS]?.picks ?? [];
  const used = chosen.reduce((acc, o) => acc + o.spiritDelta, 0);
  return { selected: chosen, usedSpirit: used };
}

export function buildOfflineSpiritPackOptions(
  spiritSupports: readonly SpiritSupportEntry[] = [],
  metric = "CombinedDPS",
): readonly SpiritOption[] {
  const isEhp = ["ehp", "def", "life", "surv"].some((k) => metric.toLowerCase().includes(k));
  const out: SpiritOption[] = [];

  for (const [label, grp, cost, dpsV, ehpV] of OFFLINE_SPIRIT_BUFF_PRESETS) {
    out.push({
      optionId: grp,
      choiceGroup: grp,
      kind: "pack_item",
      label: `${label} (${cost} Spirit)`,
      spiritDelta: cost,
      deltaDps: dpsV,
      deltaEhp: ehpV,
      lossScore: 0,
      valueScore: isEhp ? ehpV : dpsV,
    });
  }

  const byFamily = new Map<string, SpiritSupportEntry[]>();
  for (const sp of spiritSupports) {
    const fam =
      sp.name.endsWith(" I") || sp.name.endsWith(" II") || sp.name.endsWith(" III")
        ? sp.name.slice(0, sp.name.lastIndexOf(" "))
        : sp.name;
    const list = byFamily.get(fam) ?? [];
    list.push(sp);
    byFamily.set(fam, list);
  }

  for (const fam of [...byFamily.keys()].sort(compareAscii)) {
    const tiers = byFamily.get(fam) ?? [];
    for (const sp of tiers) {
      const low = sp.name.toLowerCase();
      let dpsV =
        low.includes("precision") || low.includes("direstrike") || low.includes("herald")
          ? 9.0
          : 3.0;
      let ehpV = ["vitality", "cannibalism", "herbalism", "clarity", "strong", "warm", "cool"].some(
        (k) => low.includes(k),
      )
        ? 11.0
        : 4.0;
      if (sp.name.endsWith(" II")) {
        dpsV *= 1.5;
        ehpV *= 1.5;
      }
      out.push({
        optionId: `sup_${sp.skillId}`,
        choiceGroup: `sup_${fam}`,
        kind: "pack_item",
        label: `${sp.name} (${sp.spiritCost} Spirit)`,
        spiritDelta: sp.spiritCost,
        deltaDps: dpsV,
        deltaEhp: ehpV,
        lossScore: 0,
        valueScore: isEhp ? ehpV : dpsV,
      });
    }
  }
  return out;
}

export function detectMissingCampaignSpiritQuests(
  configFlags: Readonly<Record<string, boolean>>,
): readonly MissingSpiritQuest[] {
  const out: MissingSpiritQuest[] = [];
  for (const [varName, quest, spiritGain] of CAMPAIGN_SPIRIT_QUESTS) {
    if (configFlags[varName] === false) {
      out.push({ configVar: varName, quest, spiritGain });
    }
  }
  return out;
}

export interface SpiritCompatibilityContext {
  readonly hasBloodMagic?: boolean | undefined;
  readonly mana?: number | undefined;
  readonly life?: number | undefined;
  readonly energyShield?: number | undefined;
  readonly isCI?: boolean | undefined;
  readonly mainSkillIsAttack?: boolean | undefined;
  readonly mainSkillIsSpell?: boolean | undefined;
  readonly currentReservationNames?: readonly string[] | undefined;
}

export interface ExcludedSpiritOption {
  readonly optionId: string;
  readonly label: string;
  readonly reason: string;
}

export interface CurrentSpiritReservation {
  readonly groupIndex: number;
  readonly label: string;
  readonly name: string;
  readonly isSupport: boolean;
  readonly spiritCost: number;
}

function normalizeSpiritOptionBaseName(label: string): string {
  return label
    .replace(/\s*\(\d+\s*Spirit\)\s*$/i, "")
    .trim()
    .toLowerCase();
}

/**
 * Filter Spirit pack candidates against live build pools, keystones, main skill tags,
 * and already-active Spirit reservations.
 */
export function filterCompatibleSpiritOptions(
  options: readonly SpiritOption[],
  context: SpiritCompatibilityContext,
): {
  readonly compatible: readonly SpiritOption[];
  readonly excluded: readonly ExcludedSpiritOption[];
} {
  const noMana =
    context.hasBloodMagic === true || (context.mana !== undefined && context.mana <= 0);
  const noEs = context.energyShield !== undefined && context.energyShield <= 0;
  const nonSpellAttack = context.mainSkillIsAttack === true && context.mainSkillIsSpell !== true;
  const activeNames = new Set(
    (context.currentReservationNames ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
  );

  const compatible: SpiritOption[] = [];
  const excluded: ExcludedSpiritOption[] = [];

  for (const opt of options) {
    const baseName = normalizeSpiritOptionBaseName(opt.label);
    if (activeNames.has(baseName)) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: "already_active_reservation",
      });
      continue;
    }
    if (opt.optionId === "buff_archmage" || baseName === "archmage") {
      if (noMana) {
        excluded.push({
          optionId: opt.optionId,
          label: opt.label,
          reason: context.hasBloodMagic ? "incompatible_blood_magic" : "incompatible_zero_mana",
        });
        continue;
      }
      if (nonSpellAttack) {
        excluded.push({
          optionId: opt.optionId,
          label: opt.label,
          reason: "incompatible_non_spell_main_skill",
        });
        continue;
      }
    }
    if (noMana && (baseName.startsWith("clarity") || baseName === "mana remnants")) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: context.hasBloodMagic ? "incompatible_blood_magic" : "incompatible_zero_mana",
      });
      continue;
    }
    if (noEs && (opt.optionId === "buff_grim_feast" || baseName === "grim feast")) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: "incompatible_zero_energy_shield",
      });
      continue;
    }
    compatible.push(opt);
  }
  return { compatible, excluded };
}

export function buildDeficitOptionsFromReservations(
  reservations: readonly CurrentSpiritReservation[],
): readonly SpiritOption[] {
  const out: SpiritOption[] = [];
  for (const res of reservations) {
    if (res.spiritCost <= 0) {
      continue;
    }
    const kind = res.isSupport ? "support_disable" : "aura_toggle";
    out.push({
      optionId: `cut_g${res.groupIndex}_${res.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
      choiceGroup: `cut_g${res.groupIndex}_${res.name.toLowerCase()}`,
      kind,
      label: `Disable ${res.name} (Group #${res.groupIndex}, frees ${res.spiritCost} Spirit)`,
      spiritDelta: res.spiritCost,
      deltaDps: 0,
      deltaEhp: 0,
      lossScore: res.isSupport ? 5.0 : 12.0,
      valueScore: 0,
    });
  }
  return out;
}

export interface SolveSpiritPlanInput {
  readonly mode: "deficit" | "rescue" | "pack";
  readonly targetSpirit: number;
  readonly options: readonly SpiritOption[];
  readonly configFlags?: Readonly<Record<string, boolean>> | undefined;
}

export function solveSpiritPlan(input: SolveSpiritPlanInput): SpiritKnapsackPlan {
  const missing = input.configFlags ? detectMissingCampaignSpiritQuests(input.configFlags) : [];
  if (input.mode === "rescue" || input.mode === "deficit") {
    const target = Math.max(0, Math.floor(input.targetSpirit));
    if (target <= 0) {
      return {
        stage: 4,
        mode: input.mode,
        targetSpirit: 0,
        achievedSpirit: 0,
        remainingDeficit: 0,
        selected: [],
        allEvaluated: [],
        missingCampaignSpirit: missing,
        azcapaHint: null,
        warnings: [],
      };
    }
    const res = solveDeficitKnapsack(input.options, target);
    return {
      stage: 4,
      mode: input.mode,
      targetSpirit: target,
      achievedSpirit: res.freedSpirit,
      remainingDeficit: Math.max(0, target - res.freedSpirit),
      selected: res.selected,
      allEvaluated: [...input.options].sort(
        (a, b) =>
          a.lossScore / Math.max(1, a.spiritDelta) - b.lossScore / Math.max(1, b.spiritDelta) ||
          b.spiritDelta - a.spiritDelta,
      ),
      missingCampaignSpirit: missing,
      azcapaHint:
        "Check Soul Core of Azcapa (+15 Spirit on martial weapon/helmet socket where legal) and campaign +100 Spirit rewards before cutting buffs.",
      warnings: [],
    };
  }

  const budget = Math.max(0, Math.floor(input.targetSpirit));
  const res = solveForwardSpiritKnapsack(input.options, budget);
  return {
    stage: 4,
    mode: "pack",
    targetSpirit: budget,
    achievedSpirit: res.usedSpirit,
    remainingDeficit: Math.max(0, budget - res.usedSpirit),
    selected: res.selected,
    allEvaluated: [...input.options].sort(
      (a, b) =>
        b.valueScore / Math.max(1, b.spiritDelta) - a.valueScore / Math.max(1, a.spiritDelta) ||
        a.spiritDelta - b.spiritDelta,
    ),
    missingCampaignSpirit: missing,
    azcapaHint: null,
    warnings: [],
  };
}
