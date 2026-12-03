// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, err, ok, type Result } from "@pob4agents/core";
import {
  lookupRune,
  type RuneEntry,
  type RuneInstillCatalog,
  type RuneSlotEffect,
} from "./catalog.js";

const OVERRIDE_RE = /^this item gains bonuses from socketed items as though it was a? ?(.+)$/i;
const AUGMENT_EFFECT_RE = /(\d+)% increased effect of socketed items\b/gi;
const RUNE_EFFECT_RE = /(\d+)% increased effect of socketed runes\b/gi;
const SOUL_CORE_EFFECT_RE = /(\d+)% increased effect of socketed soul cores\b/gi;
const IMPLICITS_RE = /^Implicits:\s*(\d+)\s*$/i;
const SOCKETS_RE = /^Sockets:\s*(.+)$/i;
const RUNE_HEADER_RE = /^Rune:\s*(.+)$/i;
const ALLOCATES_RE = /^(?:\{[^}]+\})*allocates\s+(.+)$/i;

const CASTER_TYPES: ReadonlySet<string> = new Set(["wand", "staff", "sceptre"]);
const MARTIAL_WEAPON_TYPES: ReadonlySet<string> = new Set([
  "bow",
  "crossbow",
  "quarterstaff",
  "warstaff",
  "one hand mace",
  "two hand mace",
  "spear",
  "talisman",
  "one hand sword",
  "two hand sword",
  "one hand axe",
  "two hand axe",
  "claw",
  "dagger",
  "flail",
  "weapon",
]);
const ARMOUR_TYPES: ReadonlySet<string> = new Set([
  "helmet",
  "body armour",
  "gloves",
  "boots",
  "shield",
  "buckler",
  "focus",
  "armour",
]);

export interface SocketParityResult {
  readonly baseType: "weapon" | "armour" | "caster" | null;
  readonly specificType: string;
  readonly overrideType: string | null;
  readonly acceptedKeys: readonly string[];
  readonly runeSocketCount: number;
  readonly jewelSocketCount: number;
  readonly isMirrored: boolean;
  readonly isCorrupted: boolean;
  readonly isSanctified: boolean;
  readonly effectItemPct: number;
  readonly effectRunePct: number;
  readonly effectSoulCorePct: number;
  readonly existingRunes: readonly string[];
  readonly lockedSocketIndices: readonly number[];
}

export function socketEffectMultiplier(parity: SocketParityResult, kind: string): number {
  let bonus = parity.effectItemPct;
  const k = kind.toLowerCase();
  if (k === "soulcore") {
    bonus += parity.effectSoulCorePct;
  } else if (k === "rune") {
    bonus += parity.effectRunePct;
  }
  return 1.0 + bonus / 100.0;
}

export function parseSocketedAugmentOverride(rawText: string): string | null {
  for (const line of rawText.split(/\r?\n/)) {
    const cleaned = line
      .trim()
      .replace(/^\{[^}]+\}/, "")
      .trim()
      .toLowerCase();
    const m = OVERRIDE_RE.exec(cleaned);
    if (m !== null && m[1] !== undefined) {
      let val = m[1].trim().replace(/\.$/, "");
      if (val.startsWith("an ")) {
        val = val.slice(3).trim();
      } else if (val.startsWith("a ")) {
        val = val.slice(2).trim();
      }
      return val;
    }
  }
  return null;
}

export function parseSocketedEffectModifiers(rawText: string): readonly [number, number, number] {
  let itemPct = 0.0;
  let runePct = 0.0;
  let corePct = 0.0;
  for (const line of rawText.split(/\r?\n/)) {
    const cleaned = line.trim().replace(/^\{[^}]+\}/, "");
    for (const m of cleaned.matchAll(AUGMENT_EFFECT_RE)) {
      if (m[1] !== undefined) {
        itemPct += Number.parseFloat(m[1]);
      }
    }
    for (const m of cleaned.matchAll(RUNE_EFFECT_RE)) {
      if (m[1] !== undefined) {
        runePct += Number.parseFloat(m[1]);
      }
    }
    for (const m of cleaned.matchAll(SOUL_CORE_EFFECT_RE)) {
      if (m[1] !== undefined) {
        corePct += Number.parseFloat(m[1]);
      }
    }
  }
  return [itemPct, runePct, corePct];
}

function inferItemTypeFromText(rawText: string, baseLow: string): string {
  const blob = `${baseLow}\n${rawText.toLowerCase()}`;
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ["quarterstaff", "quarterstaff"],
    ["sceptre", "sceptre"],
    ["wand", "wand"],
    ["staff", "staff"],
    ["crossbow", "crossbow"],
    ["bow", "bow"],
    ["buckler", "buckler"],
    ["shield", "shield"],
    ["focus", "focus"],
    ["spear", "spear"],
    ["talisman", "talisman"],
    ["two hand mace", "two hand mace"],
    ["mace", "one hand mace"],
    ["helmet", "helmet"],
    ["helm", "helmet"],
    ["boots", "boots"],
    ["gloves", "gloves"],
    ["body armour", "body armour"],
    ["coat", "body armour"],
    ["robe", "body armour"],
    ["jacket", "body armour"],
    ["armour", "body armour"],
  ];
  for (const [needle, mapped] of pairs) {
    if (blob.includes(needle)) {
      return mapped;
    }
  }
  return "";
}

export interface ResolveAugmentTypesOptions {
  readonly itemType: string;
  readonly subType?: string | undefined;
  readonly rawText?: string | undefined;
  readonly baseName?: string | undefined;
  readonly socketBoundNames?: ReadonlySet<string> | undefined;
}

export function resolveItemAugmentTypes(opts: ResolveAugmentTypesOptions): SocketParityResult {
  const rawText = opts.rawText ?? "";
  let itLow = opts.itemType.trim().toLowerCase();
  const subLow = (opts.subType ?? "").trim().toLowerCase();
  const bnLow = (opts.baseName ?? "").trim().toLowerCase();

  if (itLow.length === 0) {
    itLow = inferItemTypeFromText(rawText, bnLow);
  }
  if (itLow === "helm") {
    itLow = "helmet";
  } else if (itLow === "body" || itLow === "chest" || itLow === "bodyarmour") {
    itLow = "body armour";
  }

  const override = parseSocketedAugmentOverride(rawText);
  let baseType: "weapon" | "armour" | "caster" | null;
  let specificType: string;

  if (override !== null) {
    baseType = "armour";
    specificType = override;
  } else if (CASTER_TYPES.has(itLow)) {
    baseType = "caster";
    specificType = itLow;
  } else if (itLow === "quarterstaff" || itLow === "warstaff" || subLow === "warstaff") {
    baseType = "weapon";
    specificType = "quarterstaff";
  } else if (MARTIAL_WEAPON_TYPES.has(itLow)) {
    baseType = "weapon";
    specificType = itLow;
  } else if (
    itLow === "buckler" ||
    (itLow === "shield" && (subLow === "evasion" || bnLow.includes("buckler")))
  ) {
    baseType = "armour";
    specificType = "buckler";
  } else if (ARMOUR_TYPES.has(itLow)) {
    baseType = "armour";
    specificType = itLow;
  } else {
    baseType = null;
    specificType = itLow;
  }

  const keys: string[] = [];
  if (baseType !== null) {
    keys.push(baseType);
  }
  if (specificType.length > 0 && !keys.includes(specificType)) {
    keys.push(specificType);
  }
  if (baseType === "weapon" || specificType === "wand" || specificType === "staff") {
    keys.push("martial weapon wand or staff");
  }

  let runeSockets = 0;
  let jewelSockets = 0;
  let existingRunes: string[] = [];
  let isMirrored = false;
  let isCorrupted = false;
  let isSanctified = false;
  let inHeader = true;

  for (const line of rawText.split(/\r?\n/)) {
    const st = line.trim();
    const low = st.toLowerCase();
    if (low === "mirrored") {
      isMirrored = true;
    } else if (low === "corrupted") {
      isCorrupted = true;
    } else if (low === "sanctified") {
      isSanctified = true;
    }
    if (inHeader && IMPLICITS_RE.test(st)) {
      inHeader = false;
      continue;
    }
    if (inHeader) {
      const sm = SOCKETS_RE.exec(st);
      if (sm !== null && sm[1] !== undefined) {
        const toks = sm[1]
          .split(/[\s-]+/)
          .map((t) => t.trim().toUpperCase())
          .filter((t) => t.length > 0);
        runeSockets = toks.filter((t) => t === "S").length;
        jewelSockets = toks.filter((t) => t === "J").length;
      }
      const rm = RUNE_HEADER_RE.exec(st);
      if (rm !== null && rm[1] !== undefined) {
        const rname = rm[1].trim();
        if (rname.length > 0 && rname.toLowerCase() !== "none") {
          existingRunes.push(rname);
        }
      }
    }
  }

  if (runeSockets > 0 && existingRunes.length > runeSockets) {
    existingRunes = existingRunes.slice(0, runeSockets);
  }

  const locked: number[] = [];
  const boundNames = opts.socketBoundNames;
  if (boundNames !== undefined) {
    for (let i = 0; i < existingRunes.length; i += 1) {
      const rn = existingRunes[i];
      if (rn !== undefined && boundNames.has(rn)) {
        locked.push(i);
      }
    }
  }

  const [effItem, effRune, effCore] = parseSocketedEffectModifiers(rawText);
  return {
    baseType,
    specificType,
    overrideType: override,
    acceptedKeys: keys,
    runeSocketCount: runeSockets > 0 ? runeSockets : existingRunes.length,
    jewelSocketCount: jewelSockets,
    isMirrored,
    isCorrupted,
    isSanctified,
    effectItemPct: effItem,
    effectRunePct: effRune,
    effectSoulCorePct: effCore,
    existingRunes,
    lockedSocketIndices: locked,
  };
}

export function resolveRuneEffectsForItem(
  rune: RuneEntry,
  parity: SocketParityResult,
  charLevel = 100,
  isShaman = false,
): { readonly mods: readonly string[]; readonly reasons: readonly string[] } {
  const matchedSlots: RuneSlotEffect[] = [];
  for (const key of parity.acceptedKeys) {
    const eff = rune.slots[key];
    if (eff !== undefined && !matchedSlots.includes(eff)) {
      matchedSlots.push(eff);
    }
  }
  if (matchedSlots.length === 0) {
    return {
      mods: [],
      reasons: [
        `Rune '${rune.name}' has no legal effect for slot types [${parity.acceptedKeys.join(", ")}] (supports [${Object.keys(rune.slots).sort().join(", ")}]).`,
      ],
    };
  }
  let maxReq = 0;
  for (const eff of matchedSlots) {
    if (eff.reqLevel > maxReq) {
      maxReq = eff.reqLevel;
    }
  }
  if (maxReq > charLevel) {
    return {
      mods: [],
      reasons: [
        `Rune '${rune.name}' requires level ${maxReq} > character level ${charLevel} (would lock equipment).`,
      ],
    };
  }
  const mods: string[] = [];
  for (const eff of matchedSlots) {
    mods.push(...eff.stats);
    if (isShaman) {
      mods.push(...eff.bonded);
    }
  }
  return { mods, reasons: [] };
}

export function eligibleRunesForItem(
  parity: SocketParityResult,
  catalog: RuneInstillCatalog,
  charLevel = 100,
  isShaman = false,
  includeSocketBound = false,
): ReadonlyArray<readonly [RuneEntry, readonly string[]]> {
  const out: Array<readonly [RuneEntry, readonly string[]]> = [];
  for (const rune of catalog.runes) {
    if (rune.isSocketBound && !includeSocketBound) {
      continue;
    }
    const res = resolveRuneEffectsForItem(rune, parity, charLevel, isShaman);
    if (res.reasons.length === 0 && res.mods.length > 0) {
      out.push([rune, res.mods]);
    }
  }
  return out;
}

export function applyRunesToItemRaw(
  rawText: string,
  runeNames: readonly string[],
  catalog: RuneInstillCatalog,
  opts: {
    readonly itemType?: string | undefined;
    readonly subType?: string | undefined;
    readonly baseName?: string | undefined;
    readonly charLevel?: number | undefined;
    readonly isShaman?: boolean | undefined;
    readonly allowOverwriteBound?: boolean | undefined;
  } = {},
): Result<string> {
  const parity = resolveItemAugmentTypes({
    itemType: opts.itemType ?? "",
    subType: opts.subType,
    rawText,
    baseName: opts.baseName,
    socketBoundNames: catalog.socketBoundNames,
  });
  if (parity.isMirrored) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot modify socketed runes on a Mirrored item.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
        },
      ),
    );
  }
  if (opts.allowOverwriteBound !== true && parity.lockedSocketIndices.length > 0) {
    const boundList: string[] = [];
    for (const idx of parity.lockedSocketIndices) {
      const bn = parity.existingRunes[idx];
      if (bn !== undefined) {
        boundList.push(bn);
      }
    }
    if (boundList.some((b) => !runeNames.includes(b))) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Cannot overwrite isSocketBound augment(s): ${boundList.join(", ")}`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
    }
  }
  if (parity.runeSocketCount > 0 && runeNames.length > parity.runeSocketCount) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Requested ${runeNames.length} rune(s) but item only has ${parity.runeSocketCount} rune socket(s).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      ),
    );
  }

  const newRuneModLines: string[] = [];
  const canonicalNames: string[] = [];
  const charLevel = opts.charLevel ?? 100;
  const isShaman = opts.isShaman ?? false;

  for (const rname of runeNames) {
    const entry = lookupRune(catalog, rname);
    if (entry === null) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Unknown PoE2 rune/soul core/idol: ${rname}`,
          {
            exitCode: EXIT_CODES.INVALID_ARGS,
          },
        ),
      );
    }
    const eff = resolveRuneEffectsForItem(entry, parity, charLevel, isShaman);
    if (eff.reasons.length > 0) {
      return err(
        new AppError("POE2-INVALID-ARGS", "InvalidArgs", eff.reasons.join("; "), {
          exitCode: EXIT_CODES.INVALID_ARGS,
        }),
      );
    }
    canonicalNames.push(entry.name);
    for (const mline of eff.mods) {
      newRuneModLines.push(`{enchant}{rune}${mline}`);
    }
  }

  const outHeader: string[] = [];
  for (const ln of rawText.split(/\r?\n/)) {
    if (!RUNE_HEADER_RE.test(ln.trim())) {
      outHeader.push(ln);
    }
  }

  let implicitCountIdx: number | null = null;
  let origImplicitCount = 0;
  for (let i = 0; i < outHeader.length; i += 1) {
    const ln = outHeader[i];
    if (ln === undefined) {
      continue;
    }
    const im = IMPLICITS_RE.exec(ln.trim());
    if (im !== null && im[1] !== undefined) {
      implicitCountIdx = i;
      origImplicitCount = Number.parseInt(im[1], 10);
      break;
    }
  }

  let insertHdrAt: number | null = null;
  for (let i = 0; i < outHeader.length; i += 1) {
    const ln = outHeader[i];
    if (ln !== undefined && SOCKETS_RE.test(ln.trim())) {
      insertHdrAt = i + 1;
      break;
    }
  }
  const hdrPos = insertHdrAt ?? implicitCountIdx ?? outHeader.length;
  const runeHdrLines = canonicalNames.map((rn) => `Rune: ${rn}`);
  outHeader.splice(hdrPos, 0, ...runeHdrLines);
  if (implicitCountIdx !== null && hdrPos <= implicitCountIdx) {
    implicitCountIdx += runeHdrLines.length;
  }

  if (implicitCountIdx === null) {
    let tailIdx = outHeader.length;
    for (let i = 0; i < outHeader.length; i += 1) {
      const low = (outHeader[i] ?? "").trim().toLowerCase();
      if (low === "corrupted" || low === "sanctified" || low === "mirrored") {
        tailIdx = i;
        break;
      }
    }
    outHeader.splice(tailIdx, 0, `Implicits: ${newRuneModLines.length}`, ...newRuneModLines);
    return ok(outHeader.join("\n"));
  }

  const impStart = implicitCountIdx + 1;
  const impEnd = Math.min(outHeader.length, impStart + origImplicitCount);
  const keepModLine = (ln: string): boolean => {
    const st = ln.trim();
    return !st.toLowerCase().includes("{rune}") && !SOCKETS_RE.test(st) && !IMPLICITS_RE.test(st);
  };
  const keptImplicits = outHeader.slice(impStart, impEnd).filter(keepModLine);
  const tailAfter = outHeader.slice(impEnd).filter(keepModLine);
  const combined = [...newRuneModLines, ...keptImplicits];
  outHeader[implicitCountIdx] = `Implicits: ${combined.length}`;
  outHeader.splice(impStart, outHeader.length - impStart, ...combined, ...tailAfter);
  return ok(outHeader.join("\n"));
}

export function extractExistingAnoint(rawText: string): string | null {
  for (const ln of rawText.split(/\r?\n/)) {
    const m = ALLOCATES_RE.exec(ln.trim());
    if (m !== null && m[1] !== undefined) {
      return m[1].trim();
    }
  }
  return null;
}

export function applyAnointToAmuletRaw(rawText: string, notableName: string): Result<string> {
  const lines = rawText.split(/\r?\n/);
  for (const ln of lines) {
    const low = ln.trim().toLowerCase();
    if (low === "corrupted" || low === "sanctified" || low === "mirrored") {
      return err(
        new AppError("POE2-INVALID-ARGS", "InvalidArgs", `Cannot instill amulet: item is ${low}.`, {
          exitCode: EXIT_CODES.INVALID_ARGS,
        }),
      );
    }
  }
  const allocLine = `{enchant}Allocates ${notableName.trim()}`;
  const impIdx = lines.findIndex((ln) => IMPLICITS_RE.test(ln.trim()));
  if (impIdx < 0) {
    const cleaned = lines.filter((ln) => !ALLOCATES_RE.test(ln.trim()));
    cleaned.push("Implicits: 1", allocLine);
    return ok(cleaned.join("\n"));
  }
  const m = IMPLICITS_RE.exec((lines[impIdx] ?? "").trim());
  const origCount = m !== null && m[1] !== undefined ? Number.parseInt(m[1], 10) : 0;
  const impStart = impIdx + 1;
  const impEnd = Math.min(lines.length, impStart + origCount);
  const kept = lines.slice(impStart, impEnd).filter((ln) => !ALLOCATES_RE.test(ln.trim()));
  const tail = lines.slice(impEnd).filter((ln) => !ALLOCATES_RE.test(ln.trim()));
  const newImps = [allocLine, ...kept];
  lines[impIdx] = `Implicits: ${newImps.length}`;
  lines.splice(impStart, lines.length - impStart, ...newImps, ...tail);
  return ok(lines.join("\n"));
}
