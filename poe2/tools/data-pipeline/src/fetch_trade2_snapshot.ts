#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchTrade2Snapshot } from "./trade2/snapshot.js";

interface FetchCliArgs {
  readonly metaDir: string;
  readonly driftDir: string;
  readonly help: boolean;
}

function defaultMetaDir(): string {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i += 1) {
    const candidate = path.join(cursor, "fixtures", "trade2_meta");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/trade2_meta");
}

function parseArgs(argv: readonly string[]): FetchCliArgs {
  let metaDir = defaultMetaDir();
  let driftDir = "";
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--out") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing directory path after --out");
      }
      metaDir = path.resolve(next);
      i += 1;
    } else if (arg === "--drift-out") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing directory path after --drift-out");
      }
      driftDir = path.resolve(next);
      i += 1;
    } else if (arg !== undefined) {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    metaDir,
    driftDir: driftDir.length > 0 ? driftDir : path.join(metaDir, "drifted_1_0"),
    help,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: fetch-trade2-snapshot [--out <meta-dir>] [--drift-out <drift-dir>] [--help]",
    );
    return;
  }
  const summary = await fetchTrade2Snapshot(args.metaDir, args.driftDir);
  console.log(JSON.stringify({ summary }, null, 2));
}

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  main().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(msg);
    process.exitCode = 1;
  });
}
