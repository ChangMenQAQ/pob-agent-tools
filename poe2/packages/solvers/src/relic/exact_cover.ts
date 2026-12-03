// SPDX-License-Identifier: GPL-3.0-only
import { compareAscii, compareStringArrays, type Realm } from "../shared/guards.js";
import { buildRelicTradeQuery, type RelicStatFilterInput } from "./affix_and_trade.js";
import {
  RELIC_R10_DISCLOSURE,
  type RelicBoardSpec,
  type RelicCellPlacement,
  type RelicExactCoverResult,
  type RelicPoolDoc,
  type RelicPoolItem,
  type RelicShapeKey,
  type RelicShapeSpec,
  type RelicTradeCurrency,
} from "./types.js";

export interface SolveRelicPoolOptions {
  readonly board?: RelicBoardSpec | undefined;
  readonly realm?: Realm | undefined;
  readonly league?: string | undefined;
  readonly shapeKey?: RelicShapeKey | undefined;
  readonly shape?: RelicShapeKey | string | undefined;
  readonly statFilters?: readonly RelicStatFilterInput[] | undefined;
  readonly stats?: readonly (string | RelicStatFilterInput)[] | undefined;
  readonly minMatchCount?: number | undefined;
  readonly maxPrice?: number | undefined;
  readonly budget?: number | undefined;
  readonly priceCurrency?: RelicTradeCurrency | undefined;
  readonly currency?: RelicTradeCurrency | undefined;
  readonly shapes?: readonly RelicShapeSpec[] | undefined;
}

export function generatePlacements(
  rows: number,
  cols: number,
  blockedMask: number,
  width: number,
  height: number,
): number[] {
  const out: number[] = [];
  for (let r = 0; r <= rows - height; r += 1) {
    for (let c = 0; c <= cols - width; c += 1) {
      let mask = 0;
      for (let dr = 0; dr < height; dr += 1) {
        const rowBase = (r + dr) * cols;
        for (let dc = 0; dc < width; dc += 1) {
          mask |= 1 << (rowBase + c + dc);
        }
      }
      if ((mask & blockedMask) === 0) {
        out.push(mask >>> 0);
      }
    }
  }
  return out;
}

interface TopEntry {
  readonly score: number;
  readonly cellsUsed: number;
  readonly relicIds: string[];
  readonly keyStr: string;
}

interface PreparedRelic {
  readonly id: string;
  readonly area: number;
  readonly score: number;
  readonly density: number;
  readonly tags: readonly number[];
  readonly placements: readonly number[];
}

interface CompiledRelicTables {
  readonly legalCells: number;
  readonly minArea: number;
  readonly caps: Int32Array;
  readonly n: number;
  readonly areas: Int32Array;
  readonly scores: Int32Array;
  readonly ids: readonly string[];
  readonly suffixMax: Float64Array;
  readonly tagStart: Int32Array;
  readonly tagEnd: Int32Array;
  readonly tagFlat: Int32Array;
  readonly placeStart: Int32Array;
  readonly placeEnd: Int32Array;
  readonly placeFlat: Uint32Array;
}

function compileRelicTables(poolDoc: RelicPoolDoc): CompiledRelicTables {
  const { rows, cols, blockedCells, legalCells } = poolDoc.board;
  let blockedMask = 0;
  for (let i = 0; i < blockedCells.length; i += 1) {
    const cell = blockedCells[i];
    if (cell !== undefined) {
      blockedMask |= 1 << cell;
    }
  }

  const tagNames = Object.keys(poolDoc.maxTagCaps).sort(compareAscii);
  const tagToIdx = new Map<string, number>();
  const caps = new Int32Array(tagNames.length);
  for (let i = 0; i < tagNames.length; i += 1) {
    const name = tagNames[i];
    if (name !== undefined) {
      tagToIdx.set(name, i);
      caps[i] = poolDoc.maxTagCaps[name] ?? 0;
    }
  }

  const items: PreparedRelic[] = [];
  let minArea = legalCells;
  for (let i = 0; i < poolDoc.relics.length; i += 1) {
    const r = poolDoc.relics[i];
    if (r === undefined) {
      continue;
    }
    const area = r.width * r.height;
    if (area < minArea) {
      minArea = area;
    }
    const tags: number[] = [];
    for (let t = 0; t < r.tags.length; t += 1) {
      const tName = r.tags[t];
      const ti = tName !== undefined ? tagToIdx.get(tName) : undefined;
      if (ti !== undefined) {
        tags.push(ti);
      }
    }
    items.push({
      id: r.id,
      area,
      score: r.score,
      density: r.score / area,
      tags,
      placements: generatePlacements(rows, cols, blockedMask, r.width, r.height),
    });
  }

  items.sort((a, b) => {
    if (a.density !== b.density) {
      return b.density - a.density;
    }
    return compareAscii(a.id, b.id);
  });

  const n = items.length;
  const areas = new Int32Array(n);
  const scores = new Int32Array(n);
  const ids: string[] = new Array<string>(n);
  const suffixMax = new Float64Array(n + 1);

  let totalTags = 0;
  let totalPlacements = 0;
  for (let i = 0; i < n; i += 1) {
    const it = items[i];
    if (it === undefined) {
      continue;
    }
    areas[i] = it.area;
    scores[i] = it.score;
    ids[i] = it.id;
    totalTags += it.tags.length;
    totalPlacements += it.placements.length;
  }

  let mx = 0.0;
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = items[i]?.density ?? 0.0;
    if (d > mx) {
      mx = d;
    }
    suffixMax[i] = mx;
  }

  const tagStart = new Int32Array(n);
  const tagEnd = new Int32Array(n);
  const tagFlat = new Int32Array(totalTags);
  const placeStart = new Int32Array(n);
  const placeEnd = new Int32Array(n);
  const placeFlat = new Uint32Array(totalPlacements);

  let tOff = 0;
  let pOff = 0;
  for (let i = 0; i < n; i += 1) {
    const it = items[i];
    if (it === undefined) {
      continue;
    }
    tagStart[i] = tOff;
    for (let k = 0; k < it.tags.length; k += 1) {
      tagFlat[tOff] = it.tags[k] ?? 0;
      tOff += 1;
    }
    tagEnd[i] = tOff;

    placeStart[i] = pOff;
    for (let k = 0; k < it.placements.length; k += 1) {
      placeFlat[pOff] = it.placements[k] ?? 0;
      pOff += 1;
    }
    placeEnd[i] = pOff;
  }

  return {
    legalCells,
    minArea,
    caps,
    n,
    areas,
    scores,
    ids,
    suffixMax,
    tagStart,
    tagEnd,
    tagFlat,
    placeStart,
    placeEnd,
    placeFlat,
  };
}

export function solveRelicPool(
  poolDoc: RelicPoolDoc,
  options?: SolveRelicPoolOptions | undefined,
): RelicExactCoverResult {
  const effectiveDoc: RelicPoolDoc =
    options?.board !== undefined ? { ...poolDoc, board: options.board } : poolDoc;
  const {
    legalCells,
    minArea,
    caps,
    n,
    areas,
    scores,
    ids,
    suffixMax,
    tagStart,
    tagEnd,
    tagFlat,
    placeStart,
    placeEnd,
    placeFlat,
  } = compileRelicTables(effectiveDoc);

  const tagCounts = new Int32Array(caps.length);
  const chosenIdx = new Int32Array(legalCells);
  let chosenLen = 0;

  const top5: TopEntry[] = [];
  const top5Keys = new Set<string>();
  let fifthScore = -1;
  let hasFive = false;
  let nodesExplored = 0;

  function maybeRecord(curScore: number, cellsUsed: number): void {
    if (curScore <= 0) {
      return;
    }
    if (hasFive && curScore <= fifthScore) {
      return;
    }
    const relicIds: string[] = [];
    for (let i = 0; i < chosenLen; i += 1) {
      const idx = chosenIdx[i] ?? 0;
      relicIds.push(ids[idx] ?? "");
    }
    relicIds.sort(compareAscii);
    const keyStr = relicIds.join("\u0001");
    if (top5Keys.has(keyStr)) {
      return;
    }
    top5.push({ score: curScore, cellsUsed, relicIds, keyStr });
    top5Keys.add(keyStr);
    top5.sort((a, b) => {
      if (a.score !== b.score) {
        return b.score - a.score;
      }
      if (a.cellsUsed !== b.cellsUsed) {
        return b.cellsUsed - a.cellsUsed;
      }
      return compareStringArrays(a.relicIds, b.relicIds);
    });
    if (top5.length > 5) {
      const removed = top5.pop();
      if (removed !== undefined) {
        top5Keys.delete(removed.keyStr);
      }
    }
    if (top5.length === 5) {
      hasFive = true;
      fifthScore = top5[4]?.score ?? -1;
    }
  }

  function dfs(idx: number, occ: number, freeCells: number, curScore: number): void {
    nodesExplored += 1;
    if (idx === n || freeCells < minArea) {
      maybeRecord(curScore, legalCells - freeCells);
      return;
    }
    if (hasFive && curScore + freeCells * (suffixMax[idx] ?? 0.0) <= fifthScore) {
      return;
    }
    const area = areas[idx] ?? 0;
    if (area <= freeCells) {
      const ts = tagStart[idx] ?? 0;
      const te = tagEnd[idx] ?? 0;
      let canPlace = true;
      for (let t = ts; t < te; t += 1) {
        const ti = tagFlat[t] ?? 0;
        if ((tagCounts[ti] ?? 0) >= (caps[ti] ?? 0)) {
          canPlace = false;
          break;
        }
      }
      if (canPlace) {
        for (let t = ts; t < te; t += 1) {
          const ti = tagFlat[t] ?? 0;
          tagCounts[ti] = (tagCounts[ti] ?? 0) + 1;
        }
        chosenIdx[chosenLen] = idx;
        chosenLen += 1;
        const nextScore = curScore + (scores[idx] ?? 0);
        const nextFree = freeCells - area;
        const ps = placeStart[idx] ?? 0;
        const pe = placeEnd[idx] ?? 0;
        for (let p = ps; p < pe; p += 1) {
          const pm = placeFlat[p] ?? 0;
          if ((occ & pm) === 0) {
            dfs(idx + 1, (occ | pm) >>> 0, nextFree, nextScore);
          }
        }
        chosenLen -= 1;
        for (let t = ts; t < te; t += 1) {
          const ti = tagFlat[t] ?? 0;
          tagCounts[ti] = (tagCounts[ti] ?? 0) - 1;
        }
      }
    }
    dfs(idx + 1, occ, freeCells, curScore);
  }

  dfs(0, 0, legalCells, 0);

  const tradeQuery =
    options?.realm !== undefined
      ? buildRelicTradeQuery({
          realm: options.realm,
          league: options.league ?? "Standard",
          shapeKey: options.shapeKey,
          shape: options.shape,
          statFilters: options.statFilters,
          stats: options.stats,
          minMatchCount: options.minMatchCount,
          maxPrice: options.maxPrice,
          budget: options.budget,
          priceCurrency: options.priceCurrency,
          currency: options.currency,
          shapes: options.shapes,
        })
      : undefined;

  return {
    bestScore: top5[0]?.score ?? 0,
    top5: top5.map((e) => ({
      score: e.score,
      cellsUsed: e.cellsUsed,
      relicIds: e.relicIds,
    })),
    nodesExplored,
    weightDisclosure: RELIC_R10_DISCLOSURE,
    ...(tradeQuery !== undefined ? { tradeQuery } : {}),
  };
}

export function reconstructRelicPlacements(
  board: RelicBoardSpec,
  relics: readonly RelicPoolItem[],
  relicIds: readonly string[],
): readonly RelicCellPlacement[] | null {
  const byId = new Map<string, RelicPoolItem>();
  for (const r of relics) {
    byId.set(r.id, r);
  }
  const selected: RelicPoolItem[] = [];
  for (const id of relicIds) {
    const item = byId.get(id);
    if (item === undefined) {
      return null;
    }
    selected.push(item);
  }
  selected.sort((a, b) => b.width * b.height - a.width * a.height || compareAscii(a.id, b.id));

  let blockedMask = 0;
  for (const cell of board.blockedCells) {
    blockedMask |= 1 << cell;
  }

  interface CandidatePos {
    readonly row: number;
    readonly col: number;
    readonly mask: number;
  }

  const posLists: CandidatePos[][] = selected.map((item) => {
    const list: CandidatePos[] = [];
    for (let r = 0; r <= board.rows - item.height; r += 1) {
      for (let c = 0; c <= board.cols - item.width; c += 1) {
        let mask = 0;
        for (let dr = 0; dr < item.height; dr += 1) {
          const rowBase = (r + dr) * board.cols;
          for (let dc = 0; dc < item.width; dc += 1) {
            mask |= 1 << (rowBase + c + dc);
          }
        }
        if ((mask & blockedMask) === 0) {
          list.push({ row: r, col: c, mask: mask >>> 0 });
        }
      }
    }
    return list;
  });

  const placed: RelicCellPlacement[] = [];
  function backtrack(idx: number, occ: number): boolean {
    if (idx === selected.length) {
      return true;
    }
    const item = selected[idx];
    const positions = posLists[idx];
    if (item === undefined || positions === undefined) {
      return false;
    }
    for (const pos of positions) {
      if ((occ & pos.mask) !== 0) {
        continue;
      }
      placed.push({
        relicId: item.id,
        row: pos.row,
        col: pos.col,
        width: item.width,
        height: item.height,
        cellMask: pos.mask,
      });
      if (backtrack(idx + 1, (occ | pos.mask) >>> 0)) {
        return true;
      }
      placed.pop();
    }
    return false;
  }

  return backtrack(0, 0) ? placed : null;
}
