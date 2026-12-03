// SPDX-License-Identifier: GPL-3.0-only
// `pnpm assets:manifest`: after a hand edit under assets/{lua,data}, rewrite assets/manifest.json
// from the files on disk (a data regeneration does this itself).
import { syncAssetsManifestForDataDir } from "./assets_manifest.js";
import { resolveDefaultSsotDataDir } from "./emit_ssot.js";

const result = syncAssetsManifestForDataDir(resolveDefaultSsotDataDir());
if (result === null) {
  console.error("assets/manifest.json was not found beside assets/data.");
  process.exitCode = 1;
} else {
  console.log(
    `Synced ${result.manifestPath}: ${result.luaCount} Lua and ${result.dataCount} data files.`,
  );
}
