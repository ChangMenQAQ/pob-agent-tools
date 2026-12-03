// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readStringOr, stripPobColorCodes } from "@pob4agents/core";
import {
  BuildTransaction,
  captureDigest,
  restoreSnapshot,
  takeSnapshot,
} from "@pob4agents/lua-bridge";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readInteger,
  readRecord,
  readRecordArray,
  roundTo,
} from "../worker_adapter.js";

const DELTA_LINE_RE = /^([+-][\d,]+(?:\.\d+)?)\s+(.+?)(?:\s*\(([+-]?[\d.]+)%\))?$/;

export interface BuildProfile {
  readonly isAttack: boolean;
  readonly isSpell: boolean;
  readonly weaponTags: ReadonlySet<string>;
  readonly elemShare: Readonly<Record<string, number>>;
  readonly critScale: number;
  readonly usesRage: boolean;
  readonly usesDot: boolean;
  readonly usesArea: boolean;
  readonly usesMinion: boolean;
  readonly lowAccuracy: boolean;
}

function weaponTypeTags(wtype: string): Set<string> {
  const low = wtype.trim().toLowerCase();
  const tags = new Set<string>();
  const keywords = [
    "crossbow",
    "bow",
    "spear",
    "mace",
    "quarterstaff",
    "axe",
    "sword",
    "claw",
    "dagger",
    "flail",
    "talisman",
    "wand",
    "staff",
    "sceptre",
    "shield",
    "focus",
    "quiver",
  ];
  for (const kw of keywords) {
    if (low.includes(kw)) {
      tags.add(kw);
    }
  }
  if (low.includes("talisman")) tags.add("shapeshift");
  if (
    low.includes("two handed") ||
    ["bow", "crossbow", "quarterstaff", "staff", "talisman"].includes(low)
  ) {
    tags.add("two_handed");
  } else if (low.length > 0 && !["shield", "focus", "quiver"].includes(low)) {
    tags.add("one_handed");
  }
  return tags;
}

export async function extractBuildProfile(
  worker: AnalyzerWorker,
  warnings?: string[],
): Promise<BuildProfile | null> {
  let stats: Record<string, unknown>;
  try {
    stats = readRecord(await worker.call("get_stats", {}), "stats");
  } catch (error) {
    warnings?.push(
      `[live-eval-degraded] get_stats failed during build profile extraction (${error instanceof Error ? error.message : String(error)}).`,
    );
    return null;
  }

  const isAttack =
    readFiniteNumber(stats, "MainHandTotalDPS", 0) > 0 ||
    readFiniteNumber(stats, "MainHandAverageHit", 0) > 0;
  const isSpell = !isAttack;
  const pref = isAttack ? "MainHand" : "";

  const rawEl: Record<string, number> = {
    physical: readFiniteNumber(
      stats,
      `${pref}PhysicalHitAverage`,
      readFiniteNumber(stats, "PhysicalHitAverage", 0),
    ),
    fire: readFiniteNumber(
      stats,
      `${pref}FireHitAverage`,
      readFiniteNumber(stats, "FireHitAverage", 0),
    ),
    cold: readFiniteNumber(
      stats,
      `${pref}ColdHitAverage`,
      readFiniteNumber(stats, "ColdHitAverage", 0),
    ),
    lightning: readFiniteNumber(
      stats,
      `${pref}LightningHitAverage`,
      readFiniteNumber(stats, "LightningHitAverage", 0),
    ),
    chaos: readFiniteNumber(
      stats,
      `${pref}ChaosHitAverage`,
      readFiniteNumber(stats, "ChaosHitAverage", 0),
    ),
  };
  const elSum = Object.values(rawEl).reduce((acc, v) => acc + Math.max(v, 0), 0);
  const elemShare: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawEl)) {
    elemShare[k] = elSum > 0 ? Math.max(0, v) / elSum : 1.0;
  }
  elemShare.elemental = Math.min(
    1.0,
    (elemShare.fire ?? 0) + (elemShare.cold ?? 0) + (elemShare.lightning ?? 0),
  );

  const critCh = readFiniteNumber(
    stats,
    `${pref}CritChance`,
    readFiniteNumber(stats, "CritChance", 0),
  );
  const critScale = critCh <= 0 ? 0 : 0.5 + Math.min(2.0, critCh / 20);
  const usesRage = readFiniteNumber(stats, "MaximumRage", 0) > 0;
  const totDps = readFiniteNumber(stats, "CombinedDPS", readFiniteNumber(stats, "TotalDPS", 0));
  const dotDps = readFiniteNumber(
    stats,
    "TotalDotDPS",
    readFiniteNumber(
      stats,
      "IgniteDPS",
      readFiniteNumber(stats, "BleedDPS", readFiniteNumber(stats, "PoisonDPS", 0)),
    ),
  );
  const usesDot = totDps > 0 ? dotDps / totDps > 0.12 : false;
  const usesArea = readFiniteNumber(stats, "AreaOfEffectRadius", 0) > 0;
  const usesMinion = readFiniteNumber(stats, "MinionTotalDPS", 0) > 0;
  const hitCh = readFiniteNumber(
    stats,
    `${pref}HitChance`,
    readFiniteNumber(stats, "HitChance", 100),
  );
  const lowAccuracy = isAttack && hitCh < 98.0;

  const wtags = new Set<string>();
  try {
    const listing = await worker.call("list_items", {});
    const byId = new Map<number, Record<string, unknown>>();
    for (const it of readRecordArray(listing, "items")) {
      const id = readInteger(it, "id", 0);
      if (id > 0) byId.set(id, it);
    }
    for (const sl of readRecordArray(listing, "slots")) {
      const sname = readStringOr(sl, "name");
      if (sname === "Weapon 1" || sname === "Weapon 2") {
        const sid =
          readInteger(sl, "selItemId", 0) ||
          readInteger(sl, "selectedId", 0) ||
          readInteger(sl, "itemId", 0);
        const item = byId.get(sid);
        if (item !== undefined) {
          for (const tag of weaponTypeTags(readStringOr(item, "type"))) {
            wtags.add(tag);
          }
        }
      }
    }
  } catch (error) {
    warnings?.push(
      `[live-eval-degraded] list_items failed during weapon tag detection (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  if (wtags.size === 0 && isAttack) {
    wtags.add("unarmed");
  }

  return {
    isAttack,
    isSpell,
    weaponTags: wtags,
    elemShare,
    critScale,
    usesRage,
    usesDot,
    usesArea,
    usesMinion,
    lowAccuracy,
  };
}

export function parseTooltipMetricDelta(
  tooltipRes: Readonly<Record<string, unknown>>,
  metric = "CombinedDPS",
): { readonly delta: number; readonly supported: boolean } {
  const rawLines = tooltipRes.lines;
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    return { delta: 0, supported: false };
  }

  const mLow = metric.trim().toLowerCase();
  let kind: "full_dps" | "dps" | "ehp" | "spirit" | null = null;
  if (mLow === "fulldps") kind = "full_dps";
  else if (mLow === "combineddps" || mLow === "totaldps" || mLow === "dps") kind = "dps";
  else if (mLow.includes("ehp")) kind = "ehp";
  else if (mLow.includes("spirit")) kind = "spirit";
  if (kind === null) {
    return { delta: 0, supported: false };
  }

  const textLines: string[] = rawLines.map((row) => {
    const raw = isRecord(row) ? readStringOr(row, "raw") || readStringOr(row, "text") : String(row);
    return stripPobColorCodes(raw).trim();
  });

  let diffStart = 0;
  for (let i = 0; i < textLines.length; i += 1) {
    const low = (textLines[i] ?? "").toLowerCase();
    if (low.includes("equipping this") || low.startsWith("(replacing ")) {
      diffStart = i + 1;
    }
  }

  let bestPrio = -1;
  let bestVal = 0;
  for (let i = diffStart; i < textLines.length; i += 1) {
    const dm = DELTA_LINE_RE.exec(textLines[i] ?? "");
    if (dm === null || dm[1] === undefined || dm[2] === undefined) {
      continue;
    }
    const val = Number.parseFloat(dm[1].replaceAll(",", ""));
    const label = dm[2].trim().toLowerCase();
    let prio = -1;
    if (kind === "full_dps") {
      if (label === "full dps") prio = 4;
      else if (label.startsWith("total dps inc.") || label.startsWith("combined dps")) prio = 3;
      else if (label === "total dps") prio = 2;
      else if (label === "hit dps") prio = 1;
    } else if (kind === "dps") {
      if (label.startsWith("total dps inc.") || label.startsWith("combined dps")) prio = 4;
      else if (label === "total dps") prio = 3;
      else if (label === "hit dps") prio = 2;
      else if (label === "full dps") prio = 1;
    } else if (kind === "ehp") {
      if (label.includes("effective hit pool") || label === "total ehp") prio = 3;
    } else if (kind === "spirit") {
      if (label === "total spirit" || label === "spirit") prio = 3;
      else if (label === "unreserved spirit") prio = 2;
    }
    if (prio > bestPrio) {
      bestPrio = prio;
      bestVal = val;
    }
  }
  return { delta: bestVal, supported: true };
}

export async function readMetricValue(worker: AnalyzerWorker, metric: string): Promise<number> {
  const stats = readRecord(await worker.call("get_stats", {}), "stats");
  if (stats[metric] !== undefined) {
    return readFiniteNumber(stats, metric, 0);
  }
  const low = metric.toLowerCase();
  for (const [k, v] of Object.entries(stats)) {
    if (k.toLowerCase() === low && typeof v === "number" && Number.isFinite(v)) {
      return v;
    }
  }
  return readFiniteNumber(stats, "CombinedDPS", readFiniteNumber(stats, "TotalDPS", 0));
}

export async function evalItemRawDeltasLive(
  worker: AnalyzerWorker,
  slotName: string,
  rawItems: readonly string[],
  metric: string,
  baseline: number,
  warnings?: string[],
): Promise<number[]> {
  const [firstRaw, ...restRaw] = rawItems;
  if (firstRaw === undefined) {
    return [];
  }

  const deltas: number[] = [];
  let useTooltip = true;
  try {
    const tt0 = await worker.call("item_tooltip", {
      raw: firstRaw,
      slotName,
      compare: true,
    });
    const parsed0 = parseTooltipMetricDelta(tt0, metric);
    if (parsed0.supported) {
      deltas.push(parsed0.delta);
    } else {
      useTooltip = false;
    }
  } catch (error) {
    useTooltip = false;
    warnings?.push(
      `[live-eval-degraded] item_tooltip probe failed on \`${slotName}\` (${error instanceof Error ? error.message : String(error)}); fell back to BuildTransaction CoW.`,
    );
  }

  if (useTooltip) {
    try {
      for (const raw of restRaw) {
        const tt = await worker.call("item_tooltip", {
          raw,
          slotName,
          compare: true,
        });
        deltas.push(parseTooltipMetricDelta(tt, metric).delta);
      }
      return deltas;
    } catch (error) {
      warnings?.push(
        `[live-eval-degraded] item_tooltip batch failed mid-run on \`${slotName}\` (${error instanceof Error ? error.message : String(error)}); fell back to BuildTransaction CoW.`,
      );
    }
  }

  const out: number[] = [];
  const baseDigest = await captureDigest(worker);
  const tx = new BuildTransaction(worker, { scope: "ACTIVE_SETS", willCommit: false });
  await tx.begin(baseDigest);
  const snap = tx.base ?? (await takeSnapshot(worker, { baselineDigest: baseDigest }));
  try {
    for (const [idx, raw] of rawItems.entries()) {
      if (idx > 0) {
        await restoreSnapshot(worker, snap, { drop: false, rebuild: false });
      }
      await worker.call("add_item", { raw, slotName });
      const after = await readMetricValue(worker, metric);
      out.push(roundTo(after - baseline, 4));
    }
  } finally {
    await tx.rollbackVerified(baseDigest);
  }
  return out;
}

export async function findEquippedSlotRaw(
  worker: AnalyzerWorker,
  slotName: string,
): Promise<{
  readonly itemId: number;
  readonly rawText: string;
  readonly meta: Record<string, unknown>;
}> {
  const listing = await worker.call("list_items", {});
  const slots = readRecordArray(listing, "slots");
  const items = readRecordArray(listing, "items");
  const slotObj = slots.find(
    (s) => readStringOr(s, "name").toLowerCase() === slotName.toLowerCase(),
  );
  const selId =
    slotObj !== undefined
      ? readInteger(slotObj, "selItemId", 0) ||
        readInteger(slotObj, "selectedId", 0) ||
        readInteger(slotObj, "itemId", 0)
      : 0;
  const meta = items.find((it) => readInteger(it, "id", 0) === selId) ?? {};
  let rawText = readStringOr(meta, "raw");
  if (rawText.length === 0 && selId > 0) {
    rawText = readStringOr(await worker.call("item_raw", { id: selId }), "raw");
  }
  return { itemId: selId, rawText, meta };
}
