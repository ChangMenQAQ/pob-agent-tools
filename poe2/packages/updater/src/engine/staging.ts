// SPDX-License-Identifier: GPL-3.0-only

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { boundLongTokens, redactSecrets } from "@pob4agents/core";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import {
  BOOTSTRAP_PRECHECK_TIMEOUT_MS,
  POB2_MANIFEST_URL,
  resolveMirror,
  resolveProxy,
  resolveReleaseSource,
  rewriteGithubUrl,
  validateProxyUrl,
} from "../constants.js";
import { createBootstrapPrecheckError, EngineLockError, UpdateAppError } from "../errors.js";
import { resolveHttpFetcher } from "../net/http_fetch.js";
import { channelJsonUrl, type HttpFetcher } from "../net/releases.js";
import {
  BACKUP_DIRNAME,
  backupFile,
  backupInTheWay,
  discardBackup,
  restoreInterruptedApply,
  STAGING_DIRNAME,
} from "./engine_lock.js";
import {
  buildManifestFileUrl,
  type ManifestFileEntry,
  type PobManifest,
  verifyPobSha1,
} from "./manifest.js";
import { buildUserHint, saveUpdateState, type UpdateStateSnapshot } from "./state.js";

export interface EngineProbeResult {
  readonly ok: boolean;
  readonly pobVersion?: string | undefined;
  readonly error?: string | undefined;
  readonly [key: string]: unknown;
}

export type EngineProbeFn = (engineDir: string) => Promise<EngineProbeResult> | EngineProbeResult;

export interface BootstrapPrecheckOptions {
  readonly fetcher?: HttpFetcher | undefined;
  readonly proxy?: string | null | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly probeUrl?: string | undefined;
}

export interface BootstrapPrecheckResult {
  readonly ok: true;
  readonly url: string;
  readonly status: number;
  readonly durationMs: number;
  readonly source: string;
}

export interface ApplyStagedResult {
  readonly ok: boolean;
  readonly rolledBack: boolean;
  readonly probe: EngineProbeResult | null;
  readonly error?: string | undefined;
}

export function collectFilesMap(rootDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) {
      continue;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, full).replaceAll("\\", "/");
        out.set(rel, full);
      }
    }
  }
  return out;
}

/**
 * #TG-TS2 mandatory `<= 5s` fast connectivity precheck before full manifest/file downloads.
 * Fails fast with `POE2-BOOTSTRAP-PRECHECK-FAILED`, redacted proxy URL (safe on malformed
 * ports), actionable hints, and explicit prohibition against writing custom downloaders.
 */
export async function runBootstrapPrecheck(
  options: BootstrapPrecheckOptions = {},
): Promise<BootstrapPrecheckResult> {
  const env = options.env ?? process.env;
  const effTimeout = Math.min(
    Math.max(100, options.timeoutMs ?? BOOTSTRAP_PRECHECK_TIMEOUT_MS),
    BOOTSTRAP_PRECHECK_TIMEOUT_MS,
  );
  const effProxy = resolveProxy(options.proxy, env);
  let effSource: string;
  let effMirror: string | null;

  try {
    if (effProxy !== null) {
      validateProxyUrl(effProxy);
    }
    effSource = resolveReleaseSource(options.source, env);
    effMirror = resolveMirror(options.mirror, env);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw createBootstrapPrecheckError(detail, {
      proxy: effProxy ?? undefined,
      source: options.source ?? undefined,
      mirror: options.mirror ?? undefined,
      timeoutMs: effTimeout,
      cause: err,
    });
  }

  const probeUrl =
    options.probeUrl ??
    (effSource === "gitcode"
      ? channelJsonUrl({ source: effSource, mirror: effMirror, env })
      : rewriteGithubUrl(POB2_MANIFEST_URL, effMirror, env));
  const fetcher = resolveHttpFetcher({
    fetcher: options.fetcher,
    proxy: effProxy,
    env,
  });
  const started = Date.now();

  try {
    let resp = await fetcher(probeUrl, { method: "HEAD", timeoutMs: effTimeout });
    if (resp.status === 405 || resp.status === 501) {
      resp = await fetcher(probeUrl, { method: "GET", timeoutMs: effTimeout });
    }
    if (resp.status < 200 || resp.status >= 400) {
      throw createBootstrapPrecheckError(`HTTP ${resp.status} from upstream`, {
        url: probeUrl,
        proxy: effProxy ?? undefined,
        source: effSource,
        mirror: effMirror ?? undefined,
        timeoutMs: effTimeout,
      });
    }
    return {
      ok: true,
      url: probeUrl,
      status: resp.status,
      durationMs: Math.max(0, Date.now() - started),
      source: effSource,
    };
  } catch (err) {
    if (err instanceof UpdateAppError && err.contractCode === "POE2-BOOTSTRAP-PRECHECK-FAILED") {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw createBootstrapPrecheckError(detail, {
      url: probeUrl,
      proxy: effProxy ?? undefined,
      source: effSource,
      mirror: effMirror ?? undefined,
      timeoutMs: effTimeout,
      cause: err,
    });
  }
}

export async function applyStagedFilesWithGate(
  engineDir: string,
  stagedFiles: ReadonlyMap<string, string>,
  options: {
    readonly deletedRelPaths?: readonly string[] | undefined;
    readonly probeFn?: EngineProbeFn | undefined;
  } = {},
): Promise<ApplyStagedResult> {
  const eng = path.resolve(engineDir);
  const bakDir = path.join(eng, BACKUP_DIRNAME);
  const stagingDir = path.join(eng, STAGING_DIRNAME);
  restoreInterruptedApply(eng);

  const blocked = backupInTheWay(eng);
  if (blocked !== null) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw new EngineLockError(blocked);
  }
  fs.mkdirSync(bakDir, { recursive: true });

  const backedUp: Array<readonly [string, string]> = [];
  const created: string[] = [];
  let kept = false;
  let rolledBack = false;

  const rollback = (): boolean => {
    let whole = true;
    for (let i = backedUp.length - 1; i >= 0; i -= 1) {
      const pair = backedUp[i];
      if (!pair) {
        continue;
      }
      const [dst, bak] = pair;
      try {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        if (fs.existsSync(bak)) {
          fs.renameSync(bak, dst);
        }
      } catch {
        try {
          if (fs.existsSync(bak)) {
            fs.copyFileSync(bak, dst);
          }
        } catch {
          whole = false;
        }
      }
    }
    for (let i = created.length - 1; i >= 0; i -= 1) {
      const createdPath = created[i];
      if (!createdPath) {
        continue;
      }
      try {
        if (fs.existsSync(createdPath)) {
          fs.rmSync(createdPath, { force: true });
        }
      } catch {
        whole = false;
      }
    }
    return whole;
  };

  try {
    for (const [relPath, stagedSrc] of stagedFiles.entries()) {
      const dst = path.join(eng, relPath);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (fs.existsSync(dst)) {
        const bak = path.join(bakDir, relPath);
        backupFile(dst, bak);
        backedUp.push([dst, bak]);
      } else {
        created.push(dst);
      }
      fs.renameSync(stagedSrc, dst);
    }

    for (const relDel of options.deletedRelPaths ?? []) {
      const dst = path.join(eng, relDel);
      if (fs.existsSync(dst) && fs.statSync(dst).isFile()) {
        const bak = path.join(bakDir, relDel);
        backupFile(dst, bak);
        backedUp.push([dst, bak]);
        fs.rmSync(dst, { force: true });
      }
    }

    const probe = options.probeFn ? await options.probeFn(eng) : { ok: true };
    if (!probe.ok) {
      rolledBack = rollback();
      return {
        ok: false,
        rolledBack,
        probe,
        error: probe.error ?? "engine gate probe failed",
      };
    }
    kept = true;
    return { ok: true, rolledBack: false, probe };
  } catch (err) {
    rolledBack = rollback();
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, rolledBack, probe: null, error: detail };
  } finally {
    if (kept) {
      discardBackup(eng);
    } else if (rolledBack) {
      fs.rmSync(bakDir, { recursive: true, force: true });
    }
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function defaultEngineGateProbe(
  engineDir: string,
  options: {
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): EngineProbeResult {
  if (!isValidEngineDir(engineDir, { env: options.env, platform: options.platform })) {
    return {
      ok: false,
      error: `PoE2 engine layout incomplete at '${engineDir}' (requires PoE2/Launch.lua, runtime DLLs/luajit, and Data/bridge/bridge.lua).`,
    };
  }
  return { ok: true };
}

export async function downloadManifestEntriesToStaging(
  manifest: PobManifest,
  entries: readonly ManifestFileEntry[],
  stagingDir: string,
  options: {
    readonly fetcher: HttpFetcher;
    readonly mirror?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly concurrency?: number | undefined;
  },
): Promise<Map<string, string>> {
  const staged = new Map<string, string>();
  if (entries.length === 0) {
    return staged;
  }
  const maxWorkers = Math.max(1, Math.min(options.concurrency ?? 12, entries.length));
  let nextIdx = 0;

  const downloadOne = async (entry: ManifestFileEntry): Promise<readonly [string, string]> => {
    const url = buildManifestFileUrl(manifest, entry, {
      mirror: options.mirror,
      env: options.env,
    });
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const resp = await options.fetcher(url, { timeoutMs: 20_000 });
        if (resp.status !== 200) {
          throw new UpdateAppError(
            "POE2-UPDATE-ERROR",
            `Failed to download '${entry.localRel}' (HTTP ${resp.status}).`,
          );
        }
        if (!verifyPobSha1(resp.body, entry.sha1)) {
          const got = crypto.createHash("sha1").update(resp.body).digest("hex");
          throw new UpdateAppError(
            "POE2-UPDATE-ERROR",
            `SHA1 mismatch for '${entry.localRel}': expected ${entry.sha1}, got ${got}`,
          );
        }
        const rel = path.posix.join("PoE2", entry.localRel.replaceAll("\\", "/"));
        const outPath = path.join(stagingDir, rel);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, resp.body);
        return [rel, outPath];
      } catch (err) {
        lastErr = err;
        if (err instanceof UpdateAppError && err.message.startsWith("SHA1 mismatch")) {
          throw err;
        }
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new UpdateAppError("POE2-UPDATE-ERROR", `Failed to download '${entry.localRel}'.`);
  };

  const workers: Array<Promise<void>> = [];
  for (let w = 0; w < maxWorkers; w += 1) {
    workers.push(
      (async () => {
        while (true) {
          const idx = nextIdx;
          nextIdx += 1;
          const entry = entries[idx];
          if (entry === undefined) {
            return;
          }
          const [rel, outPath] = await downloadOne(entry);
          staged.set(rel, outPath);
        }
      })(),
    );
  }
  await Promise.all(workers);
  return staged;
}

export function makeSnapshotRecord(
  stateName: string,
  engDir: string,
  rtDir: string,
  env: Readonly<NodeJS.ProcessEnv>,
  fields: Partial<UpdateStateSnapshot> = {},
): UpdateStateSnapshot {
  // A network error may name a host built from a pasted --mirror (#TG-TS1).
  const cleanErr = fields.networkError ? boundLongTokens(redactSecrets(fields.networkError)) : null;
  const snapshot: UpdateStateSnapshot = {
    game: "poe2",
    state: stateName,
    localPobVersion: fields.localPobVersion ?? null,
    remotePobVersion: fields.remotePobVersion ?? null,
    checkedAt: Date.now() / 1000,
    engineDir: engDir,
    networkError: cleanErr,
    userHint:
      fields.userHint ??
      buildUserHint(stateName, {
        localPobVersion: fields.localPobVersion,
        networkError: cleanErr,
        rolledBack: fields.rolledBack,
      }),
    ...(fields.rolledBack !== undefined ? { rolledBack: fields.rolledBack } : {}),
    ...(fields.source !== undefined ? { source: fields.source } : {}),
    ...(fields.offline !== undefined ? { offline: fields.offline } : {}),
    ...(fields.updateAvailable !== undefined ? { updateAvailable: fields.updateAvailable } : {}),
    ...(fields.updateSkipped !== undefined ? { updateSkipped: fields.updateSkipped } : {}),
    ...(fields.pobManifestEtag !== undefined ? { pobManifestEtag: fields.pobManifestEtag } : {}),
    ...(fields.pobToolsVersion !== undefined ? { pobToolsVersion: fields.pobToolsVersion } : {}),
    ...(fields.pobToolsTag !== undefined ? { pobToolsTag: fields.pobToolsTag } : {}),
    ...(fields.dataVersion !== undefined ? { dataVersion: fields.dataVersion } : {}),
    ...(fields.updatedFilesCount !== undefined
      ? { updatedFilesCount: fields.updatedFilesCount }
      : {}),
    ...(fields.deletedFilesCount !== undefined
      ? { deletedFilesCount: fields.deletedFilesCount }
      : {}),
    ...(fields.pobFilesChanged !== undefined ? { pobFilesChanged: fields.pobFilesChanged } : {}),
    ...(fields.pobFilesDeleted !== undefined ? { pobFilesDeleted: fields.pobFilesDeleted } : {}),
    ...(fields.signatureVerified !== undefined
      ? { signatureVerified: fields.signatureVerified }
      : {}),
    ...(fields.manifestSignatureVerified !== undefined
      ? { manifestSignatureVerified: fields.manifestSignatureVerified }
      : {}),
    ...(fields.pobToolsSignatureVerified !== undefined
      ? { pobToolsSignatureVerified: fields.pobToolsSignatureVerified }
      : {}),
    ...(fields.probe !== undefined ? { probe: fields.probe } : {}),
  };
  saveUpdateState(snapshot, rtDir, env);
  return snapshot;
}
