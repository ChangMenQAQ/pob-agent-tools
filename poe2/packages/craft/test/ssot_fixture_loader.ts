// SPDX-License-Identifier: GPL-3.0-only
/**
 * Shared SSOT fixture loader for `@pob4agents/craft` unit & parity tests.
 * Reads real `assets/data/*.json[.gz]` and
 * `tools/golden-parity/fixtures/workloads/craft_cases.json` relative to repo root.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  CraftDataStore,
  type CraftingDataCatalog,
  ModPoolEngine,
  parseCraftingDataCatalog,
  parseWorkloadCraftCasesDoc,
  type WorkloadCraftCasesDoc,
} from "../src/index.js";

let cachedRepoRoot: string | null = null;
let cachedCatalog: CraftingDataCatalog | null = null;
let cachedStore: CraftDataStore | null = null;
let cachedEngine: ModPoolEngine | null = null;
let cachedWorkloadDoc: WorkloadCraftCasesDoc | null = null;

export function findRepoRoot(): string {
  if (cachedRepoRoot !== null) {
    return cachedRepoRoot;
  }
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 10; i += 1) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
      cachedRepoRoot = dir;
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  throw new Error("Could not locate monorepo root containing pnpm-workspace.yaml");
}

function readJsonOrGz(filePath: string): unknown {
  const raw = readFileSync(filePath);
  const text = filePath.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
  return JSON.parse(text);
}

export function loadRealCatalog(): CraftingDataCatalog {
  if (cachedCatalog !== null) {
    return cachedCatalog;
  }
  const dataDir = path.join(findRepoRoot(), "assets", "data");
  cachedCatalog = parseCraftingDataCatalog({
    modsView: readJsonOrGz(path.join(dataDir, "modsview_weights.json.gz")),
    overrides: readJsonOrGz(path.join(dataDir, "weights_overrides.json")),
    enBases: readJsonOrGz(path.join(dataDir, "poe2_en_bases.json.gz")),
    l10n: readJsonOrGz(path.join(dataDir, "poe2_craft_l10n.json.gz")),
  });
  return cachedCatalog;
}

export function loadRealStore(): CraftDataStore {
  if (cachedStore === null) {
    cachedStore = new CraftDataStore(loadRealCatalog());
  }
  return cachedStore;
}

export function loadRealEngine(): ModPoolEngine {
  if (cachedEngine === null) {
    cachedEngine = new ModPoolEngine(loadRealStore());
  }
  return cachedEngine;
}

export function loadWorkloadCraftCases(): WorkloadCraftCasesDoc {
  if (cachedWorkloadDoc === null) {
    const filePath = path.join(
      findRepoRoot(),
      "tools",
      "golden-parity",
      "fixtures",
      "workloads",
      "craft_cases.json",
    );
    cachedWorkloadDoc = parseWorkloadCraftCasesDoc(readJsonOrGz(filePath));
  }
  return cachedWorkloadDoc;
}
