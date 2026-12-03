// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import {
  type BridgeTransport,
  hasCjk,
  readBooleanOr,
  readOptionalBoolean,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import type {
  DiagnoseFinding,
  RedTextDirectionHint,
  RedTextModEntry,
  RedTextModKind,
  RedTextParseFailure,
  RedTextSourceKind,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readInteger,
  readRecordArray,
  readStringArray,
} from "../worker_adapter.js";
import {
  buildConfirmPrompts,
  classifyAffectedDimensions,
  classifyDirectionHint,
  describeImpactSummary,
  INACTIVE_NON_SHAMAN_BONDED_SUMMARY,
  isBondedPrefixedLine,
  isCoreMechanicLine,
  isFoxIdolEnablerLine,
  isQolNoiseLine,
  isZeroValueRedLine,
  normalizeBondedLine,
  normalizeRedTextLine,
  RED_TEXT_CORE_CAP,
  RED_TEXT_GUARDRAIL_NOTICE,
} from "./red_text_rules.js";

export interface RedTextTriageOptions {
  readonly allRed?: boolean | undefined;
}

interface CandidateEntry {
  readonly entry: RedTextModEntry;
  readonly corePriority: number;
}

interface CjkItemBucket {
  readonly sourceKind: RedTextSourceKind;
  readonly slot: string;
  readonly sourceName: string;
  readonly weaponSet: 1 | 2 | null;
  readonly inWeaponSetActive: boolean;
  readonly firstLine: string;
  count: number;
}

interface SeenEntryRecord {
  readonly active: boolean;
  readonly entry: RedTextModEntry;
}

interface TriageBuckets {
  totalRawCount: number;
  qol: number;
  comment: number;
  zero: number;
  duplicate: number;
  readonly seenEntries: Map<string, SeenEntryRecord>;
  readonly coreCandidates: CandidateEntry[];
  readonly impactful: RedTextModEntry[];
  readonly lowRelevance: RedTextModEntry[];
}

function makeEntry(opts: {
  readonly kind: RedTextModKind;
  readonly tier: RedTextModEntry["tier"];
  readonly sourceKind: RedTextSourceKind;
  readonly sourceName: string;
  readonly line: string;
  readonly slot?: string;
  readonly weaponSet?: 1 | 2 | null;
  readonly inWeaponSetActive?: boolean;
  readonly untranslatedLineCount?: number;
  readonly parseFailure?: RedTextParseFailure;
  readonly extraFragment?: string;
  readonly demotedFromCore?: boolean;
  readonly directionHintOverride?: RedTextDirectionHint;
  readonly impactSummaryOverride?: string;
}): RedTextModEntry {
  const affectedDimensions = classifyAffectedDimensions(opts.line, opts.kind);
  const directionHint = opts.directionHintOverride ?? classifyDirectionHint(opts.line, opts.kind);
  const impactSummary =
    opts.impactSummaryOverride ??
    describeImpactSummary(
      opts.kind,
      opts.sourceKind,
      affectedDimensions,
      directionHint,
      opts.untranslatedLineCount,
    );
  return {
    kind: opts.kind,
    tier: opts.tier,
    sourceKind: opts.sourceKind,
    ...(opts.slot ? { slot: opts.slot } : {}),
    sourceName: opts.sourceName,
    ...(opts.weaponSet !== undefined ? { weaponSet: opts.weaponSet } : {}),
    ...(opts.inWeaponSetActive !== undefined ? { inWeaponSetActive: opts.inWeaponSetActive } : {}),
    line: opts.line,
    ...(opts.untranslatedLineCount !== undefined
      ? { untranslatedLineCount: opts.untranslatedLineCount }
      : {}),
    ...(opts.parseFailure !== undefined ? { parseFailure: opts.parseFailure } : {}),
    ...(opts.extraFragment ? { extraFragment: opts.extraFragment } : {}),
    ...(opts.demotedFromCore === true ? { demotedFromCore: true } : {}),
    affectedDimensions,
    directionHint,
    impactSummary,
  };
}

function pushIntoTierBucket(
  buckets: TriageBuckets,
  entry: RedTextModEntry,
  corePriority: number,
): void {
  if (entry.tier === "core_suspect") {
    buckets.coreCandidates.push({ entry, corePriority });
  } else if (entry.tier === "impactful") {
    buckets.impactful.push(entry);
  } else {
    buckets.lowRelevance.push(entry);
  }
}

function recordEntry(
  buckets: TriageBuckets,
  entry: RedTextModEntry,
  corePriority: number,
  dedupKeyOverride?: string,
): void {
  const key =
    dedupKeyOverride ??
    `${entry.sourceKind}\0${entry.sourceName.toLowerCase()}\0${normalizeRedTextLine(entry.line)}`;
  const isActive = entry.tier !== "low_relevance";
  const prev = buckets.seenEntries.get(key);
  if (prev !== undefined) {
    buckets.duplicate += 1;
    // Active weapon-set entry must never be shadowed by an earlier inactive twin (e.g. WS2 active).
    if (!prev.active && isActive) {
      const idx = buckets.lowRelevance.indexOf(prev.entry);
      if (idx >= 0) {
        buckets.lowRelevance.splice(idx, 1);
      }
      buckets.seenEntries.set(key, { active: true, entry });
      pushIntoTierBucket(buckets, entry, corePriority);
    }
    return;
  }
  buckets.seenEntries.set(key, { active: isActive, entry });
  pushIntoTierBucket(buckets, entry, corePriority);
}

function resolveItemSourceKind(item: Readonly<Record<string, unknown>>): RedTextSourceKind {
  if (readBooleanOr(item, "isJewel", false)) {
    return "jewel";
  }
  if (readBooleanOr(item, "isFlaskOrCharm", false)) {
    return "flask_or_charm";
  }
  const rarity = readStringOr(item, "rarity").toUpperCase();
  return rarity === "UNIQUE" ? "unique_item" : "rare_or_magic_item";
}

function readWeaponSet(rec: Readonly<Record<string, unknown>>, key: string): 1 | 2 | null {
  const v = readOptionalNumber(rec, key);
  return v === 1 || v === 2 ? v : null;
}

interface FoxIdolDedupIndex {
  readonly foxSlots: ReadonlySet<string>;
  readonly bondedLinesBySlot: ReadonlyMap<string, ReadonlySet<string>>;
}

function ingestFoxIdol(
  probe: Readonly<Record<string, unknown>>,
  buckets: TriageBuckets,
): FoxIdolDedupIndex {
  const foxSlots = new Set<string>();
  const bondedLinesBySlot = new Map<string, Set<string>>();
  for (const fox of readRecordArray(probe, "foxIdolUnsimulated")) {
    buckets.totalRawCount += 1;
    const slot = readStringOr(fox, "slot") || "Body Armour";
    const slotLow = slot.toLowerCase();
    foxSlots.add(slotLow);
    let slotBonded = bondedLinesBySlot.get(slotLow);
    if (slotBonded === undefined) {
      slotBonded = new Set<string>();
      bondedLinesBySlot.set(slotLow, slotBonded);
    }
    const itemName = readStringOr(fox, "itemName") || slot;
    const rarity = readStringOr(fox, "rarity").toUpperCase();
    const sourceKind: RedTextSourceKind =
      rarity === "UNIQUE" ? "unique_item" : "rare_or_magic_item";
    const bondedLines = readStringArray(fox, "bondedLines").map((s) => s.trim());
    for (const bl of bondedLines) {
      const norm = normalizeBondedLine(bl);
      if (norm.length > 0) {
        slotBonded.add(norm);
      }
    }
    const line =
      bondedLines.length > 0
        ? `Fox Idol: ${bondedLines.join("; ")}`
        : "Fox Idol: Idols socketed in this item gain the benefits of their Bonded modifiers";
    const entry = makeEntry({
      kind: "unsimulated_mechanic",
      tier: "core_suspect",
      sourceKind,
      slot,
      sourceName: itemName,
      weaponSet: null,
      inWeaponSetActive: true,
      line,
      parseFailure: "unsimulated",
    });
    recordEntry(buckets, entry, 2, `fox_idol\0${slotLow}`);
  }
  return { foxSlots, bondedLinesBySlot };
}

function ingestItems(
  probe: Readonly<Record<string, unknown>>,
  foxIndex: FoxIdolDedupIndex,
  buckets: TriageBuckets,
): void {
  const canUseBonded = readOptionalBoolean(probe, "canUseBonded");
  const cjkBuckets = new Map<string, CjkItemBucket>();
  for (const item of readRecordArray(probe, "items")) {
    const line = readStringOr(item, "line").trim();
    if (line.length === 0) {
      continue;
    }
    buckets.totalRawCount += 1;
    const slot = readStringOr(item, "slot");
    const slotLow = slot.toLowerCase();
    const isFoxSlot = foxIndex.foxSlots.has(slotLow);
    if (
      isFoxSlot &&
      (isFoxIdolEnablerLine(line) ||
        (foxIndex.bondedLinesBySlot.get(slotLow)?.has(normalizeBondedLine(line)) ?? false))
    ) {
      buckets.duplicate += 1;
      continue;
    }
    const sourceKind = resolveItemSourceKind(item);
    const sourceName = readStringOr(item, "itemName") || slot || "Unknown Item";
    const weaponSet = readWeaponSet(item, "weaponSet");
    const inWeaponSetActive = readOptionalBoolean(item, "inWeaponSetActive") ?? true;
    if (hasCjk(line)) {
      const itemId = readInteger(item, "itemId", 0);
      const bKey = `${slot}\0${itemId}\0${sourceName}\0${String(inWeaponSetActive)}`;
      const existing = cjkBuckets.get(bKey);
      if (existing) {
        existing.count += 1;
      } else {
        cjkBuckets.set(bKey, {
          sourceKind,
          slot,
          sourceName,
          weaponSet,
          inWeaponSetActive,
          firstLine: line,
          count: 1,
        });
      }
      continue;
    }
    if (isZeroValueRedLine(line)) {
      buckets.zero += 1;
      continue;
    }
    if (isQolNoiseLine(line)) {
      buckets.qol += 1;
      continue;
    }
    const rawFailure = readStringOr(item, "parseFailure");
    const parseFailure: RedTextParseFailure =
      rawFailure === "radius_inner_dropped" ? "radius_inner_dropped" : "extra";
    const extraFragment = readStringOr(item, "extraFragment").trim();
    const isUnique = readStringOr(item, "rarity").toUpperCase() === "UNIQUE";
    const isInactiveNonShamanBonded = canUseBonded === false && isBondedPrefixedLine(line);
    const isCore =
      inWeaponSetActive &&
      !isInactiveNonShamanBonded &&
      (sourceKind === "unique_item" || (sourceKind === "jewel" && isUnique)) &&
      isCoreMechanicLine(line);
    const tier: RedTextModEntry["tier"] = !inWeaponSetActive
      ? "low_relevance"
      : isCore
        ? "core_suspect"
        : "impactful";
    const entry = makeEntry({
      kind: "unparsed_red_text",
      tier,
      sourceKind,
      ...(slot ? { slot } : {}),
      sourceName,
      weaponSet,
      inWeaponSetActive,
      line,
      parseFailure,
      ...(extraFragment ? { extraFragment } : {}),
      ...(isInactiveNonShamanBonded
        ? {
            directionHintOverride: "uncertain",
            impactSummaryOverride: INACTIVE_NON_SHAMAN_BONDED_SUMMARY,
          }
        : {}),
    });
    recordEntry(buckets, entry, 3);
  }
  for (const b of cjkBuckets.values()) {
    const entry = makeEntry({
      kind: "untranslated_item",
      tier: b.inWeaponSetActive ? "impactful" : "low_relevance",
      sourceKind: b.sourceKind,
      ...(b.slot ? { slot: b.slot } : {}),
      sourceName: b.sourceName,
      weaponSet: b.weaponSet,
      inWeaponSetActive: b.inWeaponSetActive,
      line: b.firstLine,
      untranslatedLineCount: b.count,
      parseFailure: "extra",
    });
    recordEntry(buckets, entry, 4);
  }
}

function ingestPassives(probe: Readonly<Record<string, unknown>>, buckets: TriageBuckets): void {
  const defaultActiveWs = readInteger(probe, "activeWeaponSet", 1);
  for (const node of readRecordArray(probe, "passives")) {
    const line = readStringOr(node, "line").trim();
    if (line.length === 0) {
      continue;
    }
    buckets.totalRawCount += 1;
    if (isZeroValueRedLine(line)) {
      buckets.zero += 1;
      continue;
    }
    if (isQolNoiseLine(line)) {
      buckets.qol += 1;
      continue;
    }
    const ascendancyName = readStringOr(node, "ascendancyName").trim();
    const nodeType = readStringOr(node, "nodeType");
    const dn = readStringOr(node, "dn") || `Node #${readInteger(node, "nodeId", 0)}`;
    const allocMode = readInteger(node, "allocMode", 0);
    const activeWs = readInteger(node, "activeWeaponSet", defaultActiveWs);
    const weaponSet: 1 | 2 | null = allocMode === 1 || allocMode === 2 ? allocMode : null;
    const inWeaponSetActive = weaponSet === null || weaponSet === activeWs;
    const sourceKind: RedTextSourceKind =
      ascendancyName.length > 0
        ? "ascendancy"
        : nodeType === "Keystone"
          ? "keystone"
          : nodeType === "Notable"
            ? "passive_notable"
            : "passive_small";
    const isCore =
      inWeaponSetActive &&
      ((sourceKind === "ascendancy" && nodeType === "Notable") || sourceKind === "keystone");
    const corePriority = 1;
    const tier: RedTextModEntry["tier"] = !inWeaponSetActive
      ? "low_relevance"
      : isCore
        ? "core_suspect"
        : "impactful";
    const extraFragment = readStringOr(node, "extraFragment").trim();
    const entry = makeEntry({
      kind: "unparsed_red_text",
      tier,
      sourceKind,
      sourceName: ascendancyName ? `${ascendancyName}: ${dn}` : dn,
      weaponSet,
      inWeaponSetActive,
      line,
      parseFailure: "extra",
      ...(extraFragment ? { extraFragment } : {}),
    });
    recordEntry(buckets, entry, corePriority);
  }
}

function ingestCustomModsAndSkills(
  probe: Readonly<Record<string, unknown>>,
  buckets: TriageBuckets,
): void {
  for (const cm of readRecordArray(probe, "customMods")) {
    const line = readStringOr(cm, "line").trim();
    if (line.length === 0) {
      continue;
    }
    buckets.totalRawCount += 1;
    if (readBooleanOr(cm, "isComment", false) || line.startsWith("#") || line.startsWith("//")) {
      buckets.comment += 1;
      continue;
    }
    const extraFragment = readStringOr(cm, "extraFragment").trim();
    const entry = makeEntry({
      kind: "invalid_custom_mod",
      tier: "impactful",
      sourceKind: "custom_mods",
      sourceName: "Configuration Custom Modifiers",
      line,
      parseFailure: "invalid_custom_mod",
      ...(extraFragment ? { extraFragment } : {}),
    });
    recordEntry(buckets, entry, 4);
  }

  for (const sk of readRecordArray(probe, "unsimulatedSkills")) {
    const skillName = readStringOr(sk, "skillName") || readStringOr(sk, "label");
    if (skillName.length === 0) {
      continue;
    }
    buckets.totalRawCount += 1;
    const isMain = readBooleanOr(sk, "isMainGroup", false);
    const reason = readStringOr(sk, "reason") || `${skillName} mechanic is not simulated by PoB2.`;
    const issue = readStringOr(sk, "issue");
    const line = issue ? `${reason} (PoB2 ${issue})` : reason;
    const entry = makeEntry({
      kind: "unsimulated_mechanic",
      tier: isMain ? "core_suspect" : "impactful",
      sourceKind: "skill_loop",
      sourceName: skillName,
      line,
      parseFailure: "unsimulated",
    });
    recordEntry(buckets, entry, 2);
  }
}

function compareEntries(a: RedTextModEntry, b: RedTextModEntry): number {
  const demotedDiff = (b.demotedFromCore ? 1 : 0) - (a.demotedFromCore ? 1 : 0);
  if (demotedDiff !== 0) {
    return demotedDiff;
  }
  return (
    a.sourceKind.localeCompare(b.sourceKind) ||
    a.sourceName.localeCompare(b.sourceName) ||
    a.line.localeCompare(b.line)
  );
}

export function triageRedTextProbe(
  probe: Readonly<Record<string, unknown>>,
  options: RedTextTriageOptions = {},
): UnsupportedModsAudit {
  const buckets: TriageBuckets = {
    totalRawCount: 0,
    qol: 0,
    comment: 0,
    zero: 0,
    duplicate: 0,
    seenEntries: new Map<string, SeenEntryRecord>(),
    coreCandidates: [],
    impactful: [],
    lowRelevance: [],
  };

  const foxIndex = ingestFoxIdol(probe, buckets);
  ingestItems(probe, foxIndex, buckets);
  ingestPassives(probe, buckets);
  ingestCustomModsAndSkills(probe, buckets);

  buckets.coreCandidates.sort(
    (a, b) => a.corePriority - b.corePriority || compareEntries(a.entry, b.entry),
  );

  const coreSuspects: RedTextModEntry[] = [];
  for (let i = 0; i < buckets.coreCandidates.length; i += 1) {
    const cand = buckets.coreCandidates[i];
    if (!cand) {
      continue;
    }
    if (i < RED_TEXT_CORE_CAP) {
      coreSuspects.push(cand.entry);
    } else {
      buckets.impactful.push({
        ...cand.entry,
        tier: "impactful",
        demotedFromCore: true,
      });
    }
  }

  buckets.impactful.sort(compareEntries);
  buckets.lowRelevance.sort(compareEntries);

  const gateKey =
    coreSuspects.length > 0
      ? createHash("sha256")
          .update(
            coreSuspects
              .map(
                (e) =>
                  `${e.sourceKind}|${e.slot ?? ""}|${e.weaponSet ?? ""}|${e.sourceName}|${normalizeRedTextLine(e.line)}`,
              )
              .sort()
              .join("\n"),
          )
          .digest("hex")
          .slice(0, 12)
      : null;

  const gate = {
    required: coreSuspects.length > 0,
    coreCount: coreSuspects.length,
    gateKey,
  } as const;

  return {
    totalRawCount: buckets.totalRawCount,
    filteredLowNoiseCount: buckets.qol + buckets.comment + buckets.zero + buckets.duplicate,
    filteredByRule: {
      qol: buckets.qol,
      comment: buckets.comment,
      zero: buckets.zero,
      duplicate: buckets.duplicate,
    },
    lowRelevanceCount: buckets.lowRelevance.length,
    coreSuspects,
    impactful: buckets.impactful,
    ...(options.allRed === true ? { lowRelevance: buckets.lowRelevance } : {}),
    gate,
    confirmPrompts: buildConfirmPrompts(coreSuspects),
    guardrailNotice: RED_TEXT_GUARDRAIL_NOTICE,
  };
}

export interface RedTextProbeRunResult {
  readonly audit: UnsupportedModsAudit;
  readonly probeOk: boolean;
}

export async function probeAndTriageRedText(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: RedTextTriageOptions = {},
): Promise<RedTextProbeRunResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  try {
    const probe = await worker.call("red_text_probe", {}, 45_000);
    return { audit: triageRedTextProbe(probe, options), probeOk: true };
  } catch {
    return { audit: triageRedTextProbe({}, options), probeOk: false };
  }
}

export function buildRedTextSummaryFinding(
  unsupportedMods: UnsupportedModsAudit,
): DiagnoseFinding | null {
  const coreCount = unsupportedMods.coreSuspects.length;
  const impactfulCount = unsupportedMods.impactful.length;
  if (coreCount === 0 && impactfulCount === 0) {
    return null;
  }
  const hasUnsimulated =
    unsupportedMods.coreSuspects.some((e) => e.kind === "unsimulated_mechanic") ||
    unsupportedMods.impactful.some((e) => e.kind === "unsimulated_mechanic");
  const gatePart =
    unsupportedMods.gate.gateKey !== null ? `, gateKey=${unsupportedMods.gate.gateKey}` : "";
  return {
    category: "red_text_summary",
    severity: coreCount > 0 ? "warning" : "advisory",
    code: hasUnsimulated ? "POE2-UNSIMULATED-R06" : "POE2-RED-TEXT-SUMMARY",
    message: `Detected ${coreCount} core suspect and ${impactfulCount} impactful PoB2 red-text / unsimulated modifier(s) (${unsupportedMods.lowRelevanceCount} low-relevance${gatePart}); inspect audit.unsupportedMods before optimizing.`,
    details: {
      coreCount,
      impactfulCount,
      lowRelevanceCount: unsupportedMods.lowRelevanceCount,
      gateKey: unsupportedMods.gate.gateKey,
      required: unsupportedMods.gate.required,
    },
  };
}
