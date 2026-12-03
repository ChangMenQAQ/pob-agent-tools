// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, GAME_ID, readBooleanOr, readStringOr } from "@pob4agents/core";
import type { ResOverrideScanResult } from "@pob4agents/importers/pure";
import type { QuestRewardKeys } from "@pob4agents/lua-bridge";
import type {
  DiagnoseFinding,
  RedTextGateSummary,
  ResistanceAudit,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import { type BuildSummaryResult, buildSummary, fetchCleanNotesData } from "../inspect.js";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readFiniteNumber,
  readInteger,
  readOptionalRecord,
  readRecord,
  readRecordArray,
  resolveWorkerPobVersion,
} from "../worker_adapter.js";
import {
  auditCampaignQuestRewards,
  auditLineageSupportConflicts,
  type CampaignQuestRewardsAudit,
  type LineageSupportAudit,
  type StructuredQuestRewardMetadata,
} from "./l2_quest_lineage.js";
import {
  auditIncursionLimbs,
  detectQualityBreakpoints,
  evaluateManaSustainabilityCurve,
  type IncursionLimbsAudit,
  type ManaSustainabilityAudit,
  type QualityBreakpointRule,
  type QualityBreakpointsAudit,
} from "./mana_limbs.js";
import { buildRedTextSummaryFinding, probeAndTriageRedText } from "./red_text.js";
import { detectWorkerResOverrideLines } from "./res_override.js";
import {
  auditDirtyConfigAttribution,
  auditPaddingEhpSupports,
  classifyWeaponSetSwapFinding,
  DEFAULT_OVERCAP_TARGET,
  type DirtyConfigAudit,
  evaluateResistancesCapOvercap,
  type PaddingEhpSupportWarning,
} from "./rules.js";

export interface DeepAuditOptions {
  readonly overcapTarget?: number | undefined;
  readonly chaosFloor?: number | undefined;
  readonly engineDir?: string | undefined;
  readonly questMetadata?: readonly StructuredQuestRewardMetadata[] | undefined;
  readonly questKeysOverride?: QuestRewardKeys | undefined;
  readonly importedQuestStats?: readonly string[] | undefined;
  readonly qualityRules?: readonly QualityBreakpointRule[] | undefined;
  readonly extraQualityRules?: readonly QualityBreakpointRule[] | undefined;
  readonly liveManaProbe?: boolean | undefined;
  readonly evaluateLimbDehydration?: boolean | undefined;
  readonly allRed?: boolean | undefined;
}

export interface DeepAuditResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly redTextGate: RedTextGateSummary;
  readonly dehydration: Readonly<Record<string, unknown>>;
  readonly conversion: Readonly<Record<string, unknown>>;
  readonly tabulateAttribution: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly armour: Readonly<Record<string, unknown>>;
  readonly deflection: Readonly<Record<string, unknown>>;
  readonly block: Readonly<Record<string, unknown>>;
  readonly esChaosCi: Readonly<Record<string, unknown>>;
  readonly pinnacleBuildup: Readonly<Record<string, unknown>>;
  readonly crossbow: Readonly<Record<string, unknown>> | null;
  readonly spirit: Readonly<Record<string, unknown>>;
  readonly charmBloat: Readonly<Record<string, unknown>>;
  readonly bondedRunes: Readonly<Record<string, unknown>>;
  readonly weaponSetSwapAudit: Readonly<Record<string, unknown>>;
  readonly resistances: ResistanceAudit;
  readonly resOverride: ResOverrideScanResult;
  readonly unsupportedMods: UnsupportedModsAudit;
  readonly dirtyConfig: DirtyConfigAudit;
  readonly paddingEhpSupports: readonly PaddingEhpSupportWarning[];
  readonly questRewards: CampaignQuestRewardsAudit;
  readonly lineageSupports: LineageSupportAudit;
  readonly manaSustainability: ManaSustainabilityAudit;
  readonly qualityBreakpoints: QualityBreakpointsAudit;
  readonly incursionLimbs: IncursionLimbsAudit;
  readonly engineDiagnostics: Readonly<Record<string, unknown>>;
  readonly findings: readonly DiagnoseFinding[];
  readonly warnings: readonly string[];
}

export interface DiagnoseOptions extends DeepAuditOptions {
  readonly includeNodePower?: boolean | undefined;
  readonly maxDepth?: number | undefined;
}

export interface DiagnoseResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly redTextGate: RedTextGateSummary;
  readonly summary: BuildSummaryResult;
  readonly audit: DeepAuditResult;
  readonly notes: {
    readonly text: string;
    readonly preview: string;
    readonly lineCount: number;
    readonly rawLength: number;
    readonly hasNotes: boolean;
  };
  readonly findings: readonly DiagnoseFinding[];
  readonly warnings?: readonly string[] | undefined;
  readonly nodePower?: Readonly<Record<string, unknown>> | undefined;
}

function appendCoreProbeFindings(
  probe: Readonly<Record<string, unknown>>,
  dehydration: Readonly<Record<string, unknown>>,
  findings: DiagnoseFinding[],
): void {
  const conv = readRecord(probe, "conversion");
  for (const dm of readRecordArray(conv, "deadMods")) {
    const src = readStringOr(dm, "sourceDamageType", "Unknown");
    const inc = readFiniteNumber(dm, "wastedIncPct", 0);
    const more = readFiniteNumber(dm, "wastedMorePct", 0);
    findings.push({
      category: "conversion_dead_mod",
      severity: "warning",
      message: `100%-converted \`${src}\` has 0% dead source-type modifiers (+${inc.toFixed(0)}% inc / +${more.toFixed(0)}% more) due to PoE2 two-step terminal conversion.`,
      details: dm,
    });
  }

  const arm = readRecord(probe, "armour");
  const ladder = readRecordArray(arm, "physicalLadder");
  const armourVal = readFiniteNumber(arm, "armour", 0);
  if (armourVal > 0 && ladder.length >= 4) {
    const m1k = readFiniteNumber(ladder[0] ?? {}, "mitigationPct", 0);
    const m20k = readFiniteNumber(ladder[ladder.length - 1] ?? {}, "mitigationPct", 0);
    if (m1k - m20k >= 25.0) {
      findings.push({
        category: "armour_big_hit_dropoff",
        severity: "warning",
        message: `Armour (${armourVal.toFixed(0)}, ArmourRatio=10) mitigates ${m1k.toFixed(1)}% of a 1k hit but drops to ${m20k.toFixed(1)}% against a 20k slam.`,
        details: {
          armour: armourVal,
          mitigation1kPct: m1k,
          mitigation20kPct: m20k,
          hasElementalArmour: readBooleanOr(arm, "hasElementalArmour", false),
        },
      });
    }
  }

  const defl = readRecord(probe, "deflection");
  if (readBooleanOr(defl, "isIllusionRisk", false)) {
    const ch = readFiniteNumber(defl, "chance", 0);
    const cap = readFiniteNumber(defl, "chanceCap", 95);
    const tehp = readFiniteNumber(defl, "totalEhp", 0);
    const rPhys = readFiniteNumber(defl, "rawPhysMaxHit", 0);
    const rEle = readFiniteNumber(defl, "rawEleMinMaxHit", 0);
    findings.push({
      category: "deflection_ehp_illusion",
      severity: "warning",
      message: `Deflection (${ch.toFixed(0)}% / ${cap.toFixed(0)}% cap) inflates expected TotalEHP (${tehp.toFixed(0)}), but raw un-deflected MaxHit is ${rPhys.toFixed(0)} Phys / ${rEle.toFixed(0)} Ele.`,
      details: defl,
    });
  }

  const blk = readRecord(probe, "block");
  const blkOver = readFiniteNumber(blk, "overcap", 0);
  if (blkOver > 0) {
    const maxCap = readFiniteNumber(blk, "maxCap", 50);
    findings.push({
      category: "block_cap_overcap",
      severity: "advisory",
      message: `Block Chance exceeds PoE2 ${maxCap.toFixed(0)}% cap by +${blkOver.toFixed(1)}%.`,
      details: blk,
    });
  }

  const xbow = readOptionalRecord(probe, "crossbow");
  if (xbow !== undefined && readFiniteNumber(xbow, "reloadDpsLossPct", 0) >= 10) {
    const effRt = readFiniteNumber(xbow, "effectiveReloadTime", 0);
    const lossPct = readFiniteNumber(xbow, "reloadDpsLossPct", 0);
    findings.push({
      category: "crossbow_reload_cycle",
      severity: "advisory",
      message: `Crossbow reload cycle (EffectiveReloadTime=${effRt.toFixed(2)}s) reduces sustained DPS rate by ${lossPct.toFixed(1)}% vs burst firing rate.`,
      details: xbow,
    });
  }

  const esCi = readRecord(probe, "esChaosCi");
  if (readBooleanOr(esCi, "ciStunFreezeLockRisk", false)) {
    findings.push({
      category: "ci_1life_stun_freeze_lock",
      severity: "critical",
      message:
        "Chaos Inoculation (1 Life) without ES-based Stun/Freeze threshold or immunity exposes the character to permanent stun/freeze locks.",
      details: esCi,
    });
  } else if (readBooleanOr(esCi, "chaosDoubleEsDamage", false)) {
    findings.push({
      category: "chaos_2x_es_and_poison_bypass",
      severity: "warning",
      message: `Non-CI Energy Shield (${readFiniteNumber(esCi, "energyShield", 0).toFixed(0)} ES / ${readFiniteNumber(esCi, "life", 0).toFixed(0)} Life) takes 2x Chaos damage to ES and Poison bypasses ES directly to Life.`,
      details: esCi,
    });
  }

  const sp = readRecord(probe, "spirit");
  if (readBooleanOr(sp, "overloaded", false)) {
    findings.push({
      category: "spirit_overloaded",
      severity: "critical",
      message: `Spirit is overloaded (${readFiniteNumber(sp, "unreserved", 0).toFixed(0)} unreserved / ${readFiniteNumber(sp, "total", 0).toFixed(0)} total).`,
      details: sp,
    });
  }

  const wsFinding = classifyWeaponSetSwapFinding(readRecord(probe, "weaponSetSwapAudit"));
  if (wsFinding !== null) {
    findings.push({
      category: wsFinding.category,
      severity: wsFinding.severity,
      message: wsFinding.message,
      details: wsFinding.details,
    });
  }

  const bonded = readRecord(probe, "bondedRunes");
  const affCnt = readInteger(bonded, "affectedItemCount", 0);
  const canUseBonded = readBooleanOr(bonded, "canUseBonded", false);
  const bondedAsc = readStringOr(bonded, "ascendClassName") || "None";
  if (affCnt > 0 && !canUseBonded) {
    const slots = readRecordArray(bonded, "affectedItems")
      .map((it) => readStringOr(it, "slot"))
      .filter((s) => s.length > 0);
    findings.push({
      category: "inactive_bonded_runes",
      severity: "warning",
      message: `Build (${bondedAsc}) lacks Shaman's 'Wisdom of the Maji' (CanUseBondedModifiers); Bonded rune modifiers on ${affCnt} item(s) (${slots.join(", ")}) are inactive.`,
      details: { ascendClassName: bondedAsc, affectedSlots: slots },
    });
  }

  const cb = readRecord(probe, "charmBloat");
  if (readBooleanOr(cb, "hasForUtopia", false) || readBooleanOr(cb, "conditionUsingCharm", false)) {
    findings.push({
      category: "charm_for_utopia_bloat",
      severity: "warning",
      message:
        "Detected `For Utopia` / conditional Charm active config inflating EHP; stripped in PinnacleSustained.",
      details: cb,
    });
  }

  const dpsRatio = readFiniteNumber(dehydration, "dpsInflationRatio", 0);
  const ehpRatio = readFiniteNumber(dehydration, "ehpInflationRatio", 0);
  if (dpsRatio >= 1.5 || ehpRatio >= 1.5) {
    findings.push({
      category: "panel_inflation",
      severity: "warning",
      message: `Raw panel is inflated vs PinnacleSustained (DPS ${dpsRatio}x, EHP ${ehpRatio}x).`,
      details: { dpsInflationRatio: dpsRatio, ehpInflationRatio: ehpRatio },
    });
  }
}

function appendExtensionFindings(
  resAudit: ResistanceAudit,
  resOverride: ResOverrideScanResult,
  dirtyConfig: DirtyConfigAudit,
  paddingSupports: readonly PaddingEhpSupportWarning[],
  unsupportedMods: UnsupportedModsAudit,
  questRewards: CampaignQuestRewardsAudit,
  lineage: LineageSupportAudit,
  manaAudit: ManaSustainabilityAudit,
  limbsAudit: IncursionLimbsAudit,
  findings: DiagnoseFinding[],
): void {
  for (const iss of resAudit.issues) {
    findings.push({
      category: "resistance_audit",
      severity: iss.severity,
      code: iss.code,
      message: iss.message,
      details: { element: iss.element, final: iss.final, cap: iss.cap },
    });
  }
  for (const warnText of resOverride.warnings) {
    findings.push({
      category: "resistance_override_line",
      severity: "warning",
      code: "res_override_line",
      message: warnText,
      details: {
        affectedElements: resOverride.affectedElements,
        affectedSlots: resOverride.affectedSlots,
      },
    });
  }
  for (const entry of dirtyConfig.dirtyEntries) {
    findings.push({
      category: "dirty_config_attribution",
      severity: entry.reason === "hidden_varctrl_dirty" ? "warning" : "advisory",
      code: entry.reason,
      message: entry.message,
      details: { varName: entry.varName, isShown: entry.isShown },
    });
  }
  for (const pad of paddingSupports) {
    findings.push({
      category: "padding_ehp_support",
      severity: "warning",
      code: pad.supportId,
      message: `Support \`${pad.gemName}\` in group #${pad.groupIndex} (${pad.groupLabel}) pads conditional EHP: ${pad.caveat}`,
      details: { supportId: pad.supportId, mechanism: pad.mechanism },
    });
  }
  const redTextFinding = buildRedTextSummaryFinding(unsupportedMods);
  if (redTextFinding !== null) {
    findings.push(redTextFinding);
  }
  if (questRewards.missedRewards.length > 0) {
    findings.push({
      category: "missing_campaign_quest_rewards",
      severity: questRewards.missingSpiritTotal > 0 ? "warning" : "advisory",
      message: `Missed ${questRewards.missedRewards.length} permanent campaign quest reward(s) (${questRewards.missingSpiritTotal} Spirit, ${questRewards.missingSkillPointsTotal} skill pts).`,
      details: {
        source: questRewards.source,
        missedKeys: questRewards.missedRewards.map((r) => r.key),
        missingSpiritTotal: questRewards.missingSpiritTotal,
        missingResists: questRewards.missingResists,
      },
    });
  }
  for (const conflict of lineage.conflicts) {
    findings.push({
      category: conflict.kind,
      severity: conflict.severity,
      message: conflict.message,
      details: { gemName: conflict.gemName, groups: conflict.groups },
    });
  }
  if (manaAudit.firstOomLevelDelta !== null && manaAudit.firstOomLevelDelta <= 3) {
    findings.push({
      category: "mana_oom_level_redline",
      severity: manaAudit.firstOomLevelDelta === 1 ? "warning" : "advisory",
      message: `Main skill \`${manaAudit.skillName}\` hits OOM redline at +${manaAudit.firstOomLevelDelta} gem level (max sustainable delta: +${manaAudit.maxSustainableLevelDelta}).`,
      details: {
        firstOomLevelDelta: manaAudit.firstOomLevelDelta,
        maxSustainableLevelDelta: manaAudit.maxSustainableLevelDelta,
      },
    });
  }
  if (limbsAudit.hasEquippedLimbs && limbsAudit.lostOnDeathWarning !== null) {
    findings.push({
      category: "incursion_limb_lost_on_death",
      severity: limbsAudit.attrBrickOnDeath.length > 0 ? "critical" : "warning",
      message: limbsAudit.lostOnDeathWarning,
      details: {
        dpsDependencyPct: limbsAudit.dpsDependencyPct,
        ehpDependencyPct: limbsAudit.ehpDependencyPct,
        resistsDropOnDeath: limbsAudit.resistsDropOnDeath,
        attrBrickOnDeath: limbsAudit.attrBrickOnDeath,
      },
    });
  }
}

export async function runDeepAudit(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: DeepAuditOptions = {},
): Promise<DeepAuditResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const probe = await worker.call("deep_audit_probe", {}, 45_000);
  const dehydration = await worker.call("eval_honest_dehydration", {}, 45_000);

  let diag: Record<string, unknown> = {};
  try {
    diag =
      typeof worker.getEngineDiagnostics === "function"
        ? await worker.getEngineDiagnostics()
        : await worker.call("get_engine_diagnostics", {});
  } catch {
    diag = {};
  }

  let itemsPayload: Record<string, unknown> = {};
  try {
    itemsPayload = await worker.call("list_items", {});
  } catch {
    itemsPayload = {};
  }

  let skillsPayload: Record<string, unknown> = {};
  try {
    skillsPayload = await worker.call("list_skills", {});
  } catch {
    skillsPayload = {};
  }

  let configPayload: Record<string, unknown> = {};
  try {
    configPayload = await worker.call("list_config", {});
  } catch {
    configPayload = {};
  }

  let statsPayload: Record<string, unknown> = {};
  try {
    const sRes = await worker.call("get_stats", {});
    statsPayload = readRecord(sRes, "stats");
  } catch {
    statsPayload = {};
  }

  const resOverride = await detectWorkerResOverrideLines(worker, itemsPayload);
  const resAudit = evaluateResistancesCapOvercap(readRecord(probe, "resists"), {
    overcapTarget: options.overcapTarget ?? DEFAULT_OVERCAP_TARGET,
    chaosFloor: options.chaosFloor ?? 0,
  });

  const skillGroups = readRecordArray(skillsPayload, "groups");
  const dirtyConfig = auditDirtyConfigAttribution(configPayload);
  const paddingEhpSupports = auditPaddingEhpSupports(skillGroups);
  const redTextRun = await probeAndTriageRedText(worker, { allRed: options.allRed });
  const unsupportedMods = redTextRun.audit;
  const diagEngineDir =
    readStringOr(diag, "engineDir").trim() || readStringOr(diag, "gameDir").trim() || undefined;
  const resolvedEngineDir = options.engineDir ?? worker.engineDir ?? diagEngineDir;
  const questRewards = auditCampaignQuestRewards(configPayload, {
    engineDir: resolvedEngineDir,
    questMetadata: options.questMetadata,
    questKeysOverride: options.questKeysOverride,
    importedQuestStats: options.importedQuestStats,
  });
  const lineageSupports = auditLineageSupportConflicts(skillGroups);
  const manaSustainability = await evaluateManaSustainabilityCurve(
    worker,
    statsPayload,
    skillGroups,
    { liveProbe: options.liveManaProbe },
  );
  const qualityBreakpoints = detectQualityBreakpoints(skillGroups, {
    engineDir: resolvedEngineDir,
    qualityRules: options.qualityRules,
    extraRules: options.extraQualityRules,
  });
  const incursionLimbs = await auditIncursionLimbs(worker, itemsPayload, statsPayload, {
    evaluateCowDehydration: options.evaluateLimbDehydration,
  });

  const findings: DiagnoseFinding[] = [];
  appendCoreProbeFindings(probe, dehydration, findings);
  appendExtensionFindings(
    resAudit,
    resOverride,
    dirtyConfig,
    paddingEhpSupports,
    unsupportedMods,
    questRewards,
    lineageSupports,
    manaSustainability,
    incursionLimbs,
    findings,
  );

  const warnings: string[] = [...resOverride.warnings];
  if (!redTextRun.probeOk) {
    warnings.push(
      "[red-text-probe-degraded] red_text_probe failed; red-text gate cache skipped for this call.",
    );
  }
  if (incursionLimbs.lostOnDeathWarning !== null) {
    warnings.push(incursionLimbs.lostOnDeathWarning);
  }

  const basePayload = {
    ok: true as const,
    game: GAME_ID,
    redTextGate: unsupportedMods.gate,
    dehydration,
    conversion: readRecord(probe, "conversion"),
    tabulateAttribution: readRecordArray(probe, "tabulateAttribution"),
    armour: readRecord(probe, "armour"),
    deflection: readRecord(probe, "deflection"),
    block: readRecord(probe, "block"),
    esChaosCi: readRecord(probe, "esChaosCi"),
    pinnacleBuildup: readRecord(probe, "pinnacleBuildup"),
    crossbow: readOptionalRecord(probe, "crossbow") ?? null,
    spirit: readRecord(probe, "spirit"),
    charmBloat: readRecord(probe, "charmBloat"),
    bondedRunes: readRecord(probe, "bondedRunes"),
    weaponSetSwapAudit: readRecord(probe, "weaponSetSwapAudit"),
    resistances: resAudit,
    resOverride,
    unsupportedMods,
    dirtyConfig,
    paddingEhpSupports,
    questRewards,
    lineageSupports,
    manaSustainability,
    qualityBreakpoints,
    incursionLimbs,
    engineDiagnostics: diag,
    findings,
    warnings,
  };

  return attachVersionStamp(basePayload, {
    pob2Version: readStringOr(probe, "pob2Version") || resolveWorkerPobVersion(worker),
    treeVersion: readStringOr(probe, "treeVersion") || undefined,
  });
}

export async function diagnoseBuild(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: DiagnoseOptions = {},
): Promise<DiagnoseResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const summary = await buildSummary(worker);
  const audit = await runDeepAudit(worker, options);
  const notes = await fetchCleanNotesData(worker);
  const diagWarnings = [...audit.warnings];

  let nodePower: Record<string, unknown> | undefined;
  if (options.includeNodePower) {
    try {
      const npRaw = await worker.call("node_power", { maxDepth: options.maxDepth ?? 4 }, 45_000);
      const topNodes = readRecordArray(npRaw, "report")
        .filter((r) => !readBooleanOr(r, "allocated", false))
        .slice(0, 10);
      nodePower = {
        stat: npRaw.stat,
        classId: npRaw.classId,
        className: npRaw.className,
        weaponSet: npRaw.weaponSet,
        topNodes,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      diagWarnings.push(
        `[diagnose-degraded] node_power failed (${msg}); omitted passive power ranking.`,
      );
    }
  }

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      redTextGate: audit.redTextGate,
      summary,
      audit,
      notes,
      findings: audit.findings,
      ...(diagWarnings.length > 0 ? { warnings: diagWarnings } : {}),
      ...(nodePower !== undefined ? { nodePower } : {}),
    },
    {
      pob2Version: audit.pob2Version,
      treeVersion: audit.versionStamp.treeVersion,
    },
  );
}
