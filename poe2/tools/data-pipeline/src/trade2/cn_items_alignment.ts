// SPDX-License-Identifier: GPL-3.0-only
import { isDntItem } from "../guards.js";
import type { Trade2StatsDoc } from "../types.js";

export interface Trade2ItemsInput {
  readonly result: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly entries: ReadonlyArray<{
      readonly type: string;
      readonly text?: string | undefined;
      readonly name?: string | undefined;
      readonly flags?: { readonly unique?: boolean | undefined } | undefined;
    }>;
  }>;
}

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const ALLOCATES_PREFIX_RE = /^配置\s*/;

const EXACT_LENGTH_BASE_GROUPS: readonly string[] = [
  "accessory",
  "flask",
  "jewel",
  "sanctum",
  "wombgift",
];

const ARMOUR_FAMILY_SPECS: ReadonlyArray<{
  readonly label: string;
  readonly enSuffix: string;
  readonly cnSuffix: string;
  readonly cnRuneRootExceptions: ReadonlySet<string>;
}> = [
  {
    label: "Foci",
    enSuffix: "Focus",
    cnSuffix: "法器",
    cnRuneRootExceptions: new Set(["符文法器"]),
  },
  {
    label: "Bucklers",
    enSuffix: "Buckler",
    cnSuffix: "轻盾",
    cnRuneRootExceptions: new Set(),
  },
  {
    label: "Targes",
    enSuffix: "Targe",
    cnSuffix: "圆盾",
    cnRuneRootExceptions: new Set(),
  },
  {
    label: "Crest Shields",
    enSuffix: "Crest Shield",
    cnSuffix: "纹章盾",
    cnRuneRootExceptions: new Set(),
  },
  {
    label: "Tower Shields",
    enSuffix: "Tower Shield",
    cnSuffix: "塔盾",
    cnRuneRootExceptions: new Set(),
  },
];

export interface Trade2StaticEntry {
  readonly id: string;
  readonly text: string;
  readonly image?: string | undefined;
}

export interface Trade2StaticGroup {
  readonly id: string;
  readonly label?: string | null | undefined;
  readonly entries: readonly Trade2StaticEntry[];
}

export interface Trade2StaticDoc {
  readonly result: readonly Trade2StaticGroup[];
}

export interface StaticCnAlignmentResult {
  readonly enToCn: ReadonlyMap<string, string>;
  readonly normEnToCn: ReadonlyMap<string, string>;
  readonly alignedCount: number;
}

export interface ItemsCnAlignmentResult {
  readonly baseEnToCn: ReadonlyMap<string, string>;
  readonly uniqueEnToCn: ReadonlyMap<string, string>;
  readonly exactGroupAligned: number;
  readonly familyAligned: number;
  readonly quiverAligned: number;
  readonly uniqueAligned: number;
}

export interface InstillDuplicateCnGroup {
  readonly zhCn: string;
  readonly names: readonly string[];
  readonly nodeIds: readonly number[];
}

export interface InstillsCnAlignmentResult {
  readonly nodeIdToCn: ReadonlyMap<number, string>;
  readonly alignedCount: number;
  readonly duplicateZhCn: readonly InstillDuplicateCnGroup[];
}

export function normalizeStaticLookupKey(name: string): string {
  return name.toLowerCase().replaceAll("'", "").replaceAll("’", "").replace(/\s+/g, " ").trim();
}

export function lookupStaticCnName(
  alignment: StaticCnAlignmentResult,
  enName: string,
): string | undefined {
  return alignment.enToCn.get(enName) ?? alignment.normEnToCn.get(normalizeStaticLookupKey(enName));
}

/**
 * Aligns official `intl` and `cn` Trade2 `/api/trade2/data/static` entries 1:1 by `entry.id`.
 * Gives exact Tencent CN names for runes, soul cores, idols, currencies, and fragments.
 */
export function alignTrade2StaticCnNames(
  intlStatic: Trade2StaticDoc,
  cnStatic: Trade2StaticDoc,
): StaticCnAlignmentResult {
  const cnById = new Map<string, string>();
  for (const group of cnStatic.result) {
    for (const entry of group.entries) {
      if (entry.id === "sep" || isDntItem({ text: entry.text })) {
        continue;
      }
      const trimmed = entry.text.trim();
      if (trimmed.length > 0 && CJK_CHAR_RE.test(trimmed)) {
        cnById.set(entry.id, trimmed);
      }
    }
  }

  const enToCn = new Map<string, string>();
  const normEnToCn = new Map<string, string>();
  let alignedCount = 0;

  for (const group of intlStatic.result) {
    for (const entry of group.entries) {
      if (entry.id === "sep" || isDntItem({ text: entry.text })) {
        continue;
      }
      const enText = entry.text.trim();
      const cnText = cnById.get(entry.id);
      if (enText.length === 0 || cnText === undefined) {
        continue;
      }
      if (!enToCn.has(enText)) {
        enToCn.set(enText, cnText);
        alignedCount += 1;
      }
      const normKey = normalizeStaticLookupKey(enText);
      if (!normEnToCn.has(normKey)) {
        normEnToCn.set(normKey, cnText);
      }
    }
  }

  return { enToCn, normEnToCn, alignedCount };
}

function isUniqueItemEntry(entry: {
  readonly flags?: { readonly unique?: boolean | undefined } | undefined;
}): boolean {
  return entry.flags?.unique === true;
}

function alignArmourBaseFamilies(
  intlArmourBases: readonly string[],
  cnArmourBases: readonly string[],
  baseEnToCn: Map<string, string>,
): { readonly familyAligned: number; readonly quiverAligned: number } {
  let quiverAligned = 0;
  const intlQuivers = intlArmourBases.filter((t) => t.endsWith("Quiver"));
  const cnQuivers = cnArmourBases.filter((t) => t.endsWith("箭袋"));
  if (intlQuivers.length > 0 && intlQuivers.length === cnQuivers.length) {
    for (let i = 0; i < intlQuivers.length; i += 1) {
      const en = intlQuivers[i];
      const cn = cnQuivers[i];
      if (en !== undefined && cn !== undefined && CJK_CHAR_RE.test(cn)) {
        baseEnToCn.set(en, cn);
        quiverAligned += 1;
      }
    }
  }

  let familyAligned = 0;
  for (const spec of ARMOUR_FAMILY_SPECS) {
    const intlFamily = intlArmourBases.filter((t) => t.endsWith(spec.enSuffix));
    const cnFamily = cnArmourBases.filter((t) => t.endsWith(spec.cnSuffix));
    const intlSet = new Set(intlFamily);
    const cnSet = new Set(cnFamily);

    const intlActiveRoots = intlFamily
      .filter((t) => !t.startsWith("Runeforged ") && !t.startsWith("Runemastered "))
      .filter((t) => intlSet.has(`Runeforged ${t}`) || intlSet.has(`Runemastered ${t}`));
    const cnRoots = cnFamily.filter(
      (t) =>
        !t.startsWith("符文师匠") && (!t.startsWith("符文") || spec.cnRuneRootExceptions.has(t)),
    );

    if (intlActiveRoots.length === 0 || intlActiveRoots.length !== cnRoots.length) {
      continue;
    }

    for (let i = 0; i < intlActiveRoots.length; i += 1) {
      const enRoot = intlActiveRoots[i];
      const cnRoot = cnRoots[i];
      if (enRoot === undefined || cnRoot === undefined || !CJK_CHAR_RE.test(cnRoot)) {
        continue;
      }
      baseEnToCn.set(enRoot, cnRoot);
      familyAligned += 1;

      const enRf = `Runeforged ${enRoot}`;
      const cnRf = `符文${cnRoot}`;
      if (intlSet.has(enRf) && cnSet.has(cnRf)) {
        baseEnToCn.set(enRf, cnRf);
        familyAligned += 1;
      }

      const enRm = `Runemastered ${enRoot}`;
      const cnRm = `符文师匠${cnRoot}`;
      if (intlSet.has(enRm) && cnSet.has(cnRm)) {
        baseEnToCn.set(enRm, cnRm);
        familyAligned += 1;
      }
    }
  }

  return { familyAligned, quiverAligned };
}

/**
 * Aligns official `intl` and `cn` Trade2 `/api/trade2/data/items` entries using fail-closed
 * structural invariants: exact-length base groups, 11-for-11 quivers, active RF/RM shield/focus
 * families, and singleton-base unique pairs.
 */
export function alignTrade2ItemsCnNames(
  intlItems: Trade2ItemsInput,
  cnItems: Trade2ItemsInput,
  knownCnBases: Readonly<Record<string, string>> = {},
): ItemsCnAlignmentResult {
  const baseEnToCn = new Map<string, string>();
  const uniqueEnToCn = new Map<string, string>();

  const cnGroupById = new Map(cnItems.result.map((g) => [g.id, g]));
  let exactGroupAligned = 0;

  for (const groupId of EXACT_LENGTH_BASE_GROUPS) {
    const ig = intlItems.result.find((g) => g.id === groupId);
    const cg = cnGroupById.get(groupId);
    if (ig === undefined || cg === undefined) {
      continue;
    }
    const iBases = ig.entries
      .filter((e) => !isUniqueItemEntry(e) && !isDntItem(e))
      .map((e) => e.type.trim());
    const cBases = cg.entries
      .filter((e) => !isUniqueItemEntry(e) && !isDntItem(e))
      .map((e) => e.type.trim());
    if (iBases.length > 0 && iBases.length === cBases.length) {
      for (let i = 0; i < iBases.length; i += 1) {
        const en = iBases[i];
        const cn = cBases[i];
        if (en !== undefined && cn !== undefined && CJK_CHAR_RE.test(cn)) {
          baseEnToCn.set(en, cn);
          exactGroupAligned += 1;
        }
      }
    }
  }

  const intlArmour = intlItems.result.find((g) => g.id === "armour");
  const cnArmour = cnGroupById.get("armour");
  let familyAligned = 0;
  let quiverAligned = 0;
  if (intlArmour !== undefined && cnArmour !== undefined) {
    const iArmBases = intlArmour.entries
      .filter((e) => !isUniqueItemEntry(e) && !isDntItem(e))
      .map((e) => e.type.trim());
    const cArmBases = cnArmour.entries
      .filter((e) => !isUniqueItemEntry(e) && !isDntItem(e))
      .map((e) => e.type.trim());
    const res = alignArmourBaseFamilies(iArmBases, cArmBases, baseEnToCn);
    familyAligned = res.familyAligned;
    quiverAligned = res.quiverAligned;
  }

  const enBaseLookup = new Map<string, string>(Object.entries(knownCnBases));
  for (const [en, cn] of baseEnToCn) {
    enBaseLookup.set(en, cn);
  }
  const intlUniquesByBase = new Map<string, Set<string>>();
  for (const g of intlItems.result) {
    for (const e of g.entries) {
      if (!isUniqueItemEntry(e) || isDntItem(e) || e.name === undefined) {
        continue;
      }
      const set = intlUniquesByBase.get(e.type) ?? new Set<string>();
      set.add(e.name.trim());
      intlUniquesByBase.set(e.type, set);
    }
  }
  const cnUniquesByBase = new Map<string, Set<string>>();
  for (const g of cnItems.result) {
    for (const e of g.entries) {
      if (!isUniqueItemEntry(e) || isDntItem(e) || e.name === undefined) {
        continue;
      }
      const set = cnUniquesByBase.get(e.type) ?? new Set<string>();
      set.add(e.name.trim());
      cnUniquesByBase.set(e.type, set);
    }
  }

  let uniqueAligned = 0;
  for (const [enBase, enUniques] of intlUniquesByBase) {
    if (enUniques.size !== 1) {
      continue;
    }
    const cnBase = enBaseLookup.get(enBase);
    if (cnBase === undefined) {
      continue;
    }
    const cnUniques = cnUniquesByBase.get(cnBase);
    if (cnUniques === undefined || cnUniques.size !== 1) {
      continue;
    }
    const enU = [...enUniques][0];
    const cnU = [...cnUniques][0];
    if (enU !== undefined && cnU !== undefined && CJK_CHAR_RE.test(cnU)) {
      uniqueEnToCn.set(enU, cnU);
      uniqueAligned += 1;
    }
  }

  return {
    baseEnToCn,
    uniqueEnToCn,
    exactGroupAligned,
    familyAligned,
    quiverAligned,
    uniqueAligned,
  };
}

/**
 * Aligns PoE2 instill notable CN names via official Trade2 `enchant.stat_2954116742|<nodeId>`
 * (with `explicit.` fallback) and explicitly reports official CN duplicate notable names.
 */
export function alignTrade2InstillsCnNames(
  cnStats: Trade2StatsDoc,
  instills: ReadonlyArray<{ readonly nodeId: number; readonly name: string }>,
): InstillsCnAlignmentResult {
  const enchantByNode = new Map<number, string>();
  const explicitByNode = new Map<number, string>();

  for (const group of cnStats.result) {
    for (const entry of group.entries) {
      const pipeIdx = entry.id.indexOf("stat_2954116742|");
      if (pipeIdx < 0) {
        continue;
      }
      const idStr = entry.id.slice(pipeIdx + "stat_2954116742|".length);
      const nodeId = Number.parseInt(idStr, 10);
      if (!Number.isInteger(nodeId) || nodeId < 0) {
        continue;
      }
      const stripped = entry.text.trim().replace(ALLOCATES_PREFIX_RE, "").trim();
      if (stripped.length === 0 || !CJK_CHAR_RE.test(stripped)) {
        continue;
      }
      if (group.id === "enchant") {
        enchantByNode.set(nodeId, stripped);
      } else {
        explicitByNode.set(nodeId, stripped);
      }
    }
  }

  const nodeIdToCn = new Map<number, string>();
  const byZhCn = new Map<string, { names: Set<string>; nodeIds: number[] }>();
  let alignedCount = 0;

  for (const ins of instills) {
    const cn = enchantByNode.get(ins.nodeId) ?? explicitByNode.get(ins.nodeId);
    if (cn === undefined) {
      continue;
    }
    nodeIdToCn.set(ins.nodeId, cn);
    alignedCount += 1;
    const bucket = byZhCn.get(cn) ?? { names: new Set<string>(), nodeIds: [] };
    bucket.names.add(ins.name.trim());
    bucket.nodeIds.push(ins.nodeId);
    byZhCn.set(cn, bucket);
  }

  const duplicateZhCn: InstillDuplicateCnGroup[] = [];
  for (const [zhCn, bucket] of byZhCn) {
    if (bucket.names.size > 1) {
      duplicateZhCn.push({
        zhCn,
        names: [...bucket.names].sort(),
        nodeIds: [...bucket.nodeIds].sort((a, b) => a - b),
      });
    }
  }
  duplicateZhCn.sort((a, b) => (a.zhCn < b.zhCn ? -1 : a.zhCn > b.zhCn ? 1 : 0));

  return { nodeIdToCn, alignedCount, duplicateZhCn };
}
