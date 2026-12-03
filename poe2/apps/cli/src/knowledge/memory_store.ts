// SPDX-License-Identifier: GPL-3.0-only
/**
 * The on-disk store for locally-learned memory entries.
 *
 * The store is deliberately outside `assets/`: it is user data, not shipped
 * data. It lives under the runtime directory (`POB2_MEMORY_DIR` overrides it)
 * so an upgrade never overwrites what an agent learned, and it is written with
 * owner-only permissions and an atomic rename.
 */
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  type MemoryContext,
  type MemoryEntry,
  type MemorySource,
  parseMemoryStore,
  validateMemoryEntry,
} from "@pob4agents/core";
import { atomicWriteJson } from "@pob4agents/updater";

export const MEMORY_STORE_SCHEMA = 1;
const STORE_FILE = "memory.json";
const MAX_ENTRIES = 2_000;

export interface MemoryStore {
  readonly dir: string;
  readonly file: string;
}

/** `<POB2_MEMORY_DIR>` when set, else `<runtimeDir>/memory`. */
export function resolveMemoryStore(
  runtimeDir: string,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): MemoryStore {
  const override = (env.POB2_MEMORY_DIR ?? "").trim();
  const dir = override.length > 0 ? path.resolve(override) : path.join(runtimeDir, "memory");
  return { dir, file: path.join(dir, STORE_FILE) };
}

/** An empty store, used before the first `remember`. */
export function emptyMemoryStore(): readonly MemoryEntry[] {
  return [];
}

/**
 * Read the store. A missing file is an empty store; an unreadable or invalid
 * file is `POE2-MEMORY-INVALID` so a corrupt store is never silently replaced.
 */
export function readMemoryStore(store: MemoryStore): readonly MemoryEntry[] {
  if (!fs.existsSync(store.file)) {
    return emptyMemoryStore();
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(store.file, "utf8"));
  } catch (err) {
    throw new AppError(
      "POE2-MEMORY-INVALID",
      "SchemaValidationError",
      `Memory store at ${store.file} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { path: store.file } },
    );
  }
  return parseMemoryStore(raw);
}

function writeMemoryStore(store: MemoryStore, entries: readonly MemoryEntry[]): void {
  fs.mkdirSync(store.dir, { recursive: true, mode: 0o700 });
  atomicWriteJson(
    store.file,
    { schema: MEMORY_STORE_SCHEMA, game: "poe2", entries },
    { mode: 0o600 },
  );
}

export interface AppendMemoryInput {
  readonly id: string;
  readonly topic: string;
  readonly text: string;
  readonly source: MemorySource;
  readonly context: MemoryContext;
  readonly createdAt: string;
  readonly expiresAt?: string | undefined;
}

/** Append one unverified entry; `id` must be unused. */
export function appendMemoryEntry(
  store: MemoryStore,
  input: AppendMemoryInput,
): readonly MemoryEntry[] {
  const entries = readMemoryStore(store);
  if (entries.some((entry) => entry.id === input.id)) {
    throw new AppError(
      "POE2-MEMORY-INVALID",
      "SchemaValidationError",
      `Memory entry '${input.id}' already exists; choose another id or forget it first.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { id: input.id } },
    );
  }
  if (entries.length >= MAX_ENTRIES) {
    throw new AppError(
      "POE2-MEMORY-INVALID",
      "SchemaValidationError",
      `Memory store holds the maximum ${MAX_ENTRIES} entries; forget some before adding more.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { limit: MAX_ENTRIES } },
    );
  }
  const entry = validateMemoryEntry({
    id: input.id,
    createdAt: input.createdAt,
    topic: input.topic,
    text: input.text,
    trust: "unverified",
    source: input.source,
    patch: input.context.patch,
    treeVersion: input.context.treeVersion,
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
  });
  const next = [...entries, entry];
  writeMemoryStore(store, next);
  return next;
}

/** Mark one entry `verified` once real engine evidence is supplied. */
export function promoteMemoryEntry(
  store: MemoryStore,
  id: string,
  evidence: MemoryEntry["evidence"],
): readonly MemoryEntry[] {
  if (evidence === undefined) {
    throw new AppError(
      "POE2-MEMORY-INVALID",
      "SchemaValidationError",
      "Promotion requires engine evidence.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const entries = readMemoryStore(store);
  let found = false;
  const next = entries.map((entry) => {
    if (entry.id !== id) {
      return entry;
    }
    found = true;
    return validateMemoryEntry({
      ...entry,
      trust: "verified",
      evidence,
      patch: evidence.patch,
      treeVersion: evidence.treeVersion,
    });
  });
  if (!found) {
    throw new AppError(
      "POE2-MEMORY-INVALID",
      "SchemaValidationError",
      `No memory entry '${id}' to promote.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { id } },
    );
  }
  writeMemoryStore(store, next);
  return next;
}

/** Remove one entry; returns `false` when it did not exist. */
export function forgetMemoryEntry(store: MemoryStore, id: string): boolean {
  const entries = readMemoryStore(store);
  const next = entries.filter((entry) => entry.id !== id);
  if (next.length === entries.length) {
    return false;
  }
  writeMemoryStore(store, next);
  return true;
}
