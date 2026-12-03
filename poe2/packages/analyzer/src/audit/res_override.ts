// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import {
  type EquippedItemRawTuple,
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
} from "@pob4agents/importers/pure";
import { type AnalyzerWorker, readInteger, readRecordArray } from "../worker_adapter.js";

/** Scan the slot's equipped items (from `list_items`) for `X Resistance is N%` lines. */
export async function detectWorkerResOverrideLines(
  worker: AnalyzerWorker,
  preloadedListing?: Readonly<Record<string, unknown>>,
): Promise<ResOverrideScanResult> {
  const equipped: EquippedItemRawTuple[] = [];
  let listing: Readonly<Record<string, unknown>> = {};
  if (preloadedListing !== undefined) {
    listing = preloadedListing;
  } else {
    try {
      listing = await worker.call("list_items", {});
    } catch {
      listing = {};
    }
  }

  const slots = readRecordArray(listing, "slots");
  const items = readRecordArray(listing, "items");
  if (slots.length > 0 && items.length > 0) {
    const byId = new Map<number, Record<string, unknown>>();
    for (const item of items) {
      const id = readInteger(item, "id", 0);
      if (id > 0) {
        byId.set(id, item);
      }
    }
    for (const sl of slots) {
      const slotName = readStringOr(sl, "name").trim();
      const selId =
        readInteger(sl, "selItemId", 0) ||
        readInteger(sl, "selectedId", 0) ||
        readInteger(sl, "itemId", 0);
      if (slotName.length === 0 || selId <= 0) {
        continue;
      }
      const meta = byId.get(selId);
      if (meta === undefined) {
        continue;
      }
      let rawText = readStringOr(meta, "raw");
      if (rawText.length === 0) {
        try {
          const rawRes = await worker.call("item_raw", { id: selId });
          rawText = readStringOr(rawRes, "raw");
        } catch {
          rawText = "";
        }
      }
      if (rawText.length > 0) {
        equipped.push({
          slotName,
          itemName:
            readStringOr(meta, "name") || readStringOr(meta, "baseName") || `Item #${selId}`,
          rawText,
        });
      }
    }
  }
  return scanResOverrideLinesInItems(equipped);
}
