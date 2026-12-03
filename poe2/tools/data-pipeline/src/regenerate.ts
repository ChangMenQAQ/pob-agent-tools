#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runRegenerateCli } from "./cli.js";

export { runRegenerateCli } from "./cli.js";
export {
  buildPipelineDatasets,
  type ExtractedPob2LuaData,
  extractPob2LuaDataDir,
  type PipelineProfile,
  type RegenerateOptions,
  type RegenerateResult,
  runRegeneratePipeline,
} from "./pipeline_runner.js";

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  process.exitCode = runRegenerateCli(process.argv.slice(2));
}
