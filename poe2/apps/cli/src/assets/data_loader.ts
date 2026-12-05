// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { AppError, EXIT_CODES, echoPath, POB2_ENV_KEYS } from "@pob4agents/core";
import {
  CraftDataStore,
  type JackpotWhitelistDoc,
  ModPoolEngine,
  type ParseJackpotWhitelistOptions,
  parseCraftingDataCatalog,
  parseJackpotWhitelistDoc,
} from "@pob4agents/craft";
import { findRepoTrade2MetaDir, readTrade2RealmDocs } from "@pob4agents/importers";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  parseRelicPoolDoc,
  parseRuneInstillCatalog,
  parseWaystoneBricksDoc,
  type RawTrade2RealmDocs,
  type Realm,
  type RelicPoolDoc,
  type ResolvedRealmMetaPair,
  type RuneInstillCatalog,
  resolveRealmMetaBundle,
  type WaystoneBricksDoc,
} from "@pob4agents/solvers";

import {
  findRepoAnchorDirs,
  findRepoSsotFile,
  resolveEffectiveAssetsDir,
  resolvePackagedRelicPoolPath,
  resolvePackagedTrade2MetaDir,
  resolvePackagedWaystoneBricksPath,
} from "./ssot_assets.js";

export interface DataLoadOptions {
  readonly assetsDir?: string | undefined;
  readonly metaDir?: string | undefined;
  readonly bricksPath?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly execPath?: string | undefined;
}

const craftEngineCache = new Map<string, ModPoolEngine>();
const runeCatalogCache = new Map<string, RuneInstillCatalog>();
const jackpotWhitelistCache = new Map<string, JackpotWhitelistDoc>();

function readJsonFile(filePath: string): unknown {
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

function readGzipJsonFile(filePath: string): unknown {
  const compressed = fs.readFileSync(filePath);
  const inflated = zlib.gunzipSync(compressed).toString("utf8");
  const parsed: unknown = JSON.parse(inflated);
  return parsed;
}

function readOptionalGzipJson(filePath: string): unknown {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  return readGzipJsonFile(filePath);
}

function readOptionalJson(filePath: string): unknown {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  return readJsonFile(filePath);
}

export function loadCraftEngine(options: DataLoadOptions = {}): ModPoolEngine {
  const assets = locatePoe2Assets({
    assetsDir: resolveEffectiveAssetsDir(options),
    startDir: options.cwd,
    env: options.env,
  });
  const cached = craftEngineCache.get(assets.dataDir);
  if (cached !== undefined) {
    return cached;
  }

  const modsView = readGzipJsonFile(assets.weightsPath);
  const overrides = readOptionalJson(path.join(assets.dataDir, "weights_overrides.json"));
  const enBases = readOptionalGzipJson(path.join(assets.dataDir, "poe2_en_bases.json.gz"));
  const l10n = readOptionalGzipJson(path.join(assets.dataDir, "poe2_craft_l10n.json.gz"));

  const catalog = parseCraftingDataCatalog({
    modsView,
    overrides,
    enBases,
    l10n,
  });
  const store = new CraftDataStore(catalog);
  const engine = new ModPoolEngine(store);
  craftEngineCache.set(assets.dataDir, engine);
  return engine;
}

export function loadCraftJackpotWhitelist(
  customPath?: string | undefined,
  options: DataLoadOptions & ParseJackpotWhitelistOptions = {},
): JackpotWhitelistDoc {
  const isCustom = customPath !== undefined && customPath.trim().length > 0;
  let filePath: string;
  if (isCustom) {
    filePath = path.resolve(options.cwd ?? process.cwd(), customPath.trim());
    if (!fs.existsSync(filePath)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Jackpot whitelist file not found: ${echoPath(filePath)}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  } else {
    const assets = locatePoe2Assets({
      assetsDir: resolveEffectiveAssetsDir(options),
      startDir: options.cwd,
      env: options.env,
    });
    filePath = path.join(assets.dataDir, "craft_jackpot_whitelist.json");
    if (!fs.existsSync(filePath)) {
      throw new AppError(
        "POE2-ASSET-NOT-FOUND",
        "AssetMissing",
        `Required PoE2 jackpot whitelist asset not found: ${echoPath(filePath)}`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
  }

  const cacheKey = `${filePath}|${options.expectedPatch ?? ""}|${options.knownFamiliesBySlug !== undefined ? "fam" : "nofam"}`;
  if (!isCustom) {
    const cached = jackpotWhitelistCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
  }
  let rawJson: unknown;
  try {
    rawJson = readJsonFile(filePath);
  } catch (err) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Failed to parse jackpot whitelist JSON (${echoPath(filePath)}): ${err instanceof Error ? err.message : String(err)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const parsed = parseJackpotWhitelistDoc(rawJson, {
    expectedPatch: options.expectedPatch,
    knownBaseSlugs: options.knownBaseSlugs,
    knownFamiliesBySlug: options.knownFamiliesBySlug,
  });
  if (!parsed.ok) {
    throw parsed.error;
  }
  if (!isCustom) {
    jackpotWhitelistCache.set(cacheKey, parsed.value);
  }
  return parsed.value;
}

export function loadRuneInstillCatalog(options: DataLoadOptions = {}): RuneInstillCatalog {
  const assets = locatePoe2Assets({
    assetsDir: resolveEffectiveAssetsDir(options),
    startDir: options.cwd,
    env: options.env,
  });
  const cached = runeCatalogCache.get(assets.dataDir);
  if (cached !== undefined) {
    return cached;
  }

  const catalogPath = path.join(assets.dataDir, "rune_instill_catalog.json.gz");
  if (!fs.existsSync(catalogPath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Required PoE2 rune/instill catalog not found: ${catalogPath}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const raw = readGzipJsonFile(catalogPath);
  const parsed = parseRuneInstillCatalog(raw);
  if (!parsed.ok) {
    throw parsed.error;
  }
  runeCatalogCache.set(assets.dataDir, parsed.value);
  return parsed.value;
}

export function resolveTrade2MetaDir(options: DataLoadOptions = {}): string {
  const env = options.env ?? process.env;
  const explicit = options.metaDir?.trim() || env.POB2_META_FIXTURE_DIR?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    const resolved = path.resolve(options.cwd ?? process.cwd(), explicit);
    if (!fs.existsSync(path.join(resolved, "intl_stats.json"))) {
      throw new AppError(
        "POE2-ASSET-NOT-FOUND",
        "AssetMissing",
        `Trade2 metadata directory missing intl_stats.json: ${resolved}`,
        {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
          hint: "Ensure the bundled 'assets/ssot/trade2_meta/' directory is intact alongside pob2, or set POB2_META_FIXTURE_DIR.",
        },
      );
    }
    return resolved;
  }

  const packagedMeta = resolvePackagedTrade2MetaDir(options);
  if (packagedMeta !== undefined) {
    return packagedMeta;
  }

  const repoMeta = findRepoTrade2MetaDir(findRepoAnchorDirs(options.cwd));
  if (repoMeta !== undefined) {
    return repoMeta;
  }

  throw new AppError(
    "POE2-ASSET-NOT-FOUND",
    "AssetMissing",
    "Could not locate Trade2 offline metadata fixtures ({intl,tw,cn}_{leagues,items,stats}.json).",
    {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      hint: "Ensure the bundled 'assets/ssot/trade2_meta/' directory is present alongside pob2, or set POB2_META_FIXTURE_DIR.",
    },
  );
}

function readRealmDocs(metaDir: string, realm: Realm): RawTrade2RealmDocs {
  const docs = readTrade2RealmDocs(metaDir, realm);
  if (docs === null) {
    const missing = ["leagues", "items", "stats"]
      .map((kind) => path.join(metaDir, `${realm}_${kind}.json`))
      .find((fp) => !fs.existsSync(fp));
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Missing Trade2 metadata fixture file: ${missing ?? metaDir}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  return docs;
}

export function loadTrade2MetaBundle(
  realm: Realm,
  options: DataLoadOptions = {},
): ResolvedRealmMetaPair {
  const metaDir = resolveTrade2MetaDir(options);
  const intlDocs = readRealmDocs(metaDir, "intl");
  const targetDocs = realm === "intl" ? intlDocs : readRealmDocs(metaDir, realm);
  const resolved = resolveRealmMetaBundle(realm, targetDocs, intlDocs);
  if (!resolved.ok) {
    throw resolved.error;
  }
  return resolved.value;
}

export function loadWaystoneBricks(options: DataLoadOptions = {}): WaystoneBricksDoc {
  const env = options.env ?? process.env;
  const explicit = options.bricksPath?.trim() || env[POB2_ENV_KEYS.WAYSTONE_BRICKS_PATH]?.trim();
  let filePath: string | undefined;
  if (explicit !== undefined && explicit.length > 0) {
    filePath = path.resolve(options.cwd ?? process.cwd(), explicit);
  } else {
    filePath = resolvePackagedWaystoneBricksPath(options);
    filePath ??= findRepoSsotFile("builds/waystone_bricks.json", findRepoAnchorDirs(options.cwd));
  }

  if (filePath === undefined || !fs.existsSync(filePath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      "Could not locate waystone_bricks.json asset.",
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Pass --bricks-file <path>, set POB2_WAYSTONE_BRICKS_PATH, or ensure bundled 'assets/ssot/builds/waystone_bricks.json' is present alongside pob2.",
      },
    );
  }

  const parsed = parseWaystoneBricksDoc(readJsonFile(filePath));
  if (!parsed.ok) {
    throw parsed.error;
  }
  return parsed.value;
}

export function loadRelicPoolDoc(
  poolPath?: string | undefined,
  options: DataLoadOptions = {},
): RelicPoolDoc {
  let filePath: string | undefined;
  if (poolPath !== undefined && poolPath.trim().length > 0) {
    filePath = path.resolve(options.cwd ?? process.cwd(), poolPath.trim());
  } else {
    filePath = resolvePackagedRelicPoolPath(options);
    filePath ??= findRepoSsotFile("workloads/relic_pool_45.json", findRepoAnchorDirs(options.cwd));
  }

  if (filePath === undefined || !fs.existsSync(filePath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Relic pool file not found${filePath ? `: ${echoPath(filePath)}` : "."}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Pass --pool <path-to-relic-pool.json> or ensure bundled 'assets/ssot/workloads/relic_pool_45.json' is present alongside pob2.",
      },
    );
  }

  const parsed = parseRelicPoolDoc(readJsonFile(filePath));
  if (!parsed.ok) {
    throw parsed.error;
  }
  return parsed.value;
}

export function parseJsonOrFile(rawOrPath: string, cwd: string): unknown {
  const trimmed = rawOrPath.trim();
  if (trimmed.length === 0) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Expected JSON string or file path.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `Invalid inline JSON: ${msg}`, {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
  }
  const relPath = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  const resolved = path.resolve(cwd, relPath);
  if (!fs.existsSync(resolved)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input file not found: ${echoPath(resolved)}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  try {
    return readJsonFile(resolved);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Failed to parse JSON file '${resolved}': ${msg}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
}
