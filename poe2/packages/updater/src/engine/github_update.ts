// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, ENGINE_SUBDIR, readOptionalString } from "@pob4agents/core";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import {
  buildPob2ManifestUrl,
  METADATA_FETCH_TIMEOUT_MS,
  POB2_DEFAULT_BRANCH,
  resolveEngineRef,
  rewriteGithubUrl,
  STATE_DEGRADED_NETWORK,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "../constants.js";
import { EngineLockError, isProgrammingError, UpdateAppError } from "../errors.js";
import { fetchWithRetry, type SleepFn } from "../net/download_throttle.js";
import { probeRawDirectReachability } from "../net/raw_direct.js";
import {
  decodeResponseText,
  type HttpFetcher,
  verifyFetchedPayloadSignature,
} from "../net/releases.js";
import { isSignatureVerificationError } from "../net/signature.js";
import { STAGING_DIRNAME, withEngineUpdateLock } from "./engine_lock.js";
import {
  diffPobManifest,
  hasIncompleteLocalSlimFiles,
  type PobManifest,
  parsePobManifest,
} from "./manifest.js";
import { applyStagedFilesWithGate, type EngineProbeFn, makeSnapshotRecord } from "./staging.js";
import {
  downloadManifestEntriesToStaging,
  prepareResumableStagingDir,
} from "./staging_download.js";
import type { LocalEngineVersions, UpdateStateSnapshot } from "./state.js";

export interface GithubIncrementalOptions {
  readonly checkOnly?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly engineRef?: string | null | undefined;
  readonly includeZh?: boolean | undefined;
  readonly rawDirectProbe?: boolean | undefined;
  readonly rawDirectProbeUrl?: string | undefined;
  readonly rawDirectProbeTimeoutMs?: number | undefined;
  readonly concurrency?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
  readonly probeFn?: EngineProbeFn | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  readonly requireSignature?: boolean | undefined;
}

const MANIFEST_CHECK_ACCEPT_STATUSES: ReadonlySet<number> = new Set([200, 304]);

function resolveGameSubdir(activeDir: string, poe2Dir: string): string {
  return path.resolve(poe2Dir) === path.resolve(activeDir) ? "" : ENGINE_SUBDIR;
}

async function applyIncrementalManifestUpdate(params: {
  readonly activeDir: string;
  readonly poe2Dir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly localPobVersion: string | null;
  readonly prevEngineRef: string;
  readonly effEngineRef: string;
  readonly branchOverride: string | undefined;
  readonly prevStateEtag: string | null;
  readonly remoteManifest: PobManifest;
  readonly remoteVer: string | null;
  readonly newEtag: string | null;
  readonly manifestSigVerified: boolean;
  readonly diff: ReturnType<typeof diffPobManifest>;
  readonly fetcher: HttpFetcher;
  readonly effMirror: string | null;
  readonly skipRawMirror: boolean;
  readonly options: GithubIncrementalOptions;
}): Promise<UpdateStateSnapshot> {
  const { activeDir, rtDir, env, options, diff, remoteManifest, remoteVer } = params;
  const gameSubdir = resolveGameSubdir(activeDir, params.poe2Dir);
  const stagingDir = path.join(activeDir, STAGING_DIRNAME);
  prepareResumableStagingDir(stagingDir, gameSubdir);
  const staged = await downloadManifestEntriesToStaging(
    remoteManifest,
    diff.toDownload,
    stagingDir,
    {
      fetcher: params.fetcher,
      mirror: params.effMirror,
      skipRawMirror: params.skipRawMirror,
      branchOverride: params.branchOverride,
      gameSubdir,
      env,
      platform: params.plat,
      concurrency: options.concurrency,
      idleTimeoutMs: options.idleTimeoutMs,
      maxAttempts: options.maxAttempts,
      baseBackoffMs: options.baseBackoffMs,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
    },
  );
  const manifestRel =
    gameSubdir.length > 0 ? path.posix.join(gameSubdir, "manifest.xml") : "manifest.xml";
  const manifestOut = path.join(stagingDir, ...manifestRel.split("/"));
  fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
  fs.writeFileSync(manifestOut, remoteManifest.rawXml, "utf8");
  staged.set(manifestRel, manifestOut);

  const applyRes = await applyStagedFilesWithGate(activeDir, staged, {
    deletedRelPaths: diff.toDelete,
    probeFn: options.probeFn,
  });
  if (!applyRes.ok) {
    return makeSnapshotRecord(STATE_DEGRADED_ROLLBACK, activeDir, rtDir, env, {
      localPobVersion: params.localPobVersion,
      remotePobVersion: remoteVer,
      engineRef: params.prevEngineRef,
      ...(params.prevEngineRef !== params.effEngineRef
        ? { remoteEngineRef: params.effEngineRef }
        : {}),
      pobManifestEtag: params.prevStateEtag,
      networkError: applyRes.error ?? "gate_result failed",
      rolledBack: applyRes.rolledBack,
    });
  }
  return makeSnapshotRecord(STATE_UPDATED, activeDir, rtDir, env, {
    localPobVersion: remoteVer,
    remotePobVersion: remoteVer,
    engineRef: params.effEngineRef,
    pobManifestEtag: params.newEtag,
    updatedFilesCount: staged.size,
    deletedFilesCount: diff.toDelete.length,
    signatureVerified: params.manifestSigVerified,
    manifestSignatureVerified: params.manifestSigVerified,
    ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
  });
}

async function fetchRemoteManifestForCheck(params: {
  readonly fetcher: HttpFetcher;
  readonly manifestUrl: string;
  readonly prevEtag: string | null;
  readonly plat: NodeJS.Platform;
  readonly options: GithubIncrementalOptions;
}): Promise<{
  readonly remoteManifest: PobManifest | null;
  readonly newEtag: string | null;
  readonly manifestSigVerified: boolean;
}> {
  const headers: Record<string, string> = params.prevEtag
    ? { "If-None-Match": params.prevEtag }
    : {};
  const resp = await fetchWithRetry(
    params.manifestUrl,
    {
      headers,
      timeoutMs: params.options.force ? METADATA_FETCH_TIMEOUT_MS : 10_000,
    },
    {
      fetcher: params.fetcher,
      label: "PoB2 manifest.xml",
      acceptStatuses: MANIFEST_CHECK_ACCEPT_STATUSES,
      rejectEmptyBody: true,
      maxAttempts: params.options.maxAttempts ?? 3,
      baseBackoffMs: params.options.baseBackoffMs ?? 200,
      maxRetryAfterMs: params.options.maxRetryAfterMs,
      sleep: params.options.sleep,
    },
  );
  if (resp.status === 304) {
    return {
      remoteManifest: null,
      newEtag: resp.headers.etag ?? params.prevEtag,
      manifestSigVerified: false,
    };
  }
  if (resp.status === 200) {
    const sigRes = await verifyFetchedPayloadSignature(params.manifestUrl, resp, params.fetcher, {
      label: "PoE2 manifest.xml",
      publicKeys: params.options.publicKeys,
      requireSignature: params.options.requireSignature,
      timeoutMs: METADATA_FETCH_TIMEOUT_MS,
    });
    return {
      remoteManifest: parsePobManifest(decodeResponseText(resp), {
        includeWin32Runtime: params.plat === "win32",
        slim: true,
      }),
      newEtag: resp.headers.etag ?? params.prevEtag,
      manifestSigVerified: sigRes.verified,
    };
  }
  throw new UpdateAppError("POE2-UPDATE-ERROR", `HTTP ${resp.status} fetching PoB2 manifest`);
}

export async function checkAndApplyGithubUpdates(params: {
  readonly activeDir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly fetcher: HttpFetcher;
  readonly effMirror: string | null;
  readonly localVers: LocalEngineVersions;
  readonly prev: Readonly<Record<string, unknown>>;
  readonly options: GithubIncrementalOptions;
}): Promise<UpdateStateSnapshot> {
  const { activeDir, rtDir, env, plat, fetcher, effMirror, localVers, prev, options } = params;
  const effEngineRef = resolveEngineRef(options.engineRef);
  const prevEngineRef = localVers.engineRef ?? POB2_DEFAULT_BRANCH;
  const refChanged = prevEngineRef !== effEngineRef;
  const rawManifestUrl = buildPob2ManifestUrl(effEngineRef);
  const branchOverride =
    options.engineRef !== undefined && options.engineRef !== null ? effEngineRef : undefined;
  const skipRawMirror = await probeRawDirectReachability({
    fetcher,
    mirror: effMirror,
    env,
    probeUrl: options.rawDirectProbeUrl ?? rawManifestUrl,
    timeoutMs: options.rawDirectProbeTimeoutMs,
    enabled: options.rawDirectProbe,
  });
  const poe2Dir = resolveGameDir(activeDir);
  const gameSubdir = resolveGameSubdir(activeDir, poe2Dir);
  const localSlimIncomplete = hasIncompleteLocalSlimFiles(poe2Dir, {
    includeWin32Runtime: plat === "win32",
  });
  const prevStateEtag = readOptionalString(prev, "pobManifestEtag") ?? null;
  const prevEtag = options.force || localSlimIncomplete || refChanged ? null : prevStateEtag;
  const manifestUrl = rewriteGithubUrl(rawManifestUrl, effMirror, env, { skipRawMirror });

  let remoteManifest: PobManifest | null = null;
  let newEtag: string | null = prevEtag;
  let manifestSigVerified = false;
  try {
    const fetched = await fetchRemoteManifestForCheck({
      fetcher,
      manifestUrl,
      prevEtag,
      plat,
      options,
    });
    remoteManifest = fetched.remoteManifest;
    newEtag = fetched.newEtag;
    manifestSigVerified = fetched.manifestSigVerified;
  } catch (err) {
    if (
      isProgrammingError(err) ||
      isSignatureVerificationError(err) ||
      (err instanceof AppError && err.code === "POE2-INVALID-ARGS")
    ) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    return makeSnapshotRecord(
      STATE_DEGRADED_NETWORK,
      activeDir,
      rtDir,
      env,
      {
        localPobVersion: localVers.localPobVersion,
        engineRef: prevEngineRef,
        ...(refChanged ? { remoteEngineRef: effEngineRef } : {}),
        pobManifestEtag: prevStateEtag,
        networkError: detail,
      },
      { persist: options.checkOnly !== true },
    );
  }

  const diff =
    remoteManifest !== null
      ? diffPobManifest(poe2Dir, remoteManifest, {
          verifyLocalSha1: true,
          slim: true,
          includeWin32Runtime: plat === "win32",
          gameSubdir,
        })
      : { toDownload: [], toDelete: [] };
  const remoteVer = remoteManifest?.version ?? localVers.localPobVersion;
  const needsUpdate =
    diff.toDownload.length > 0 ||
    diff.toDelete.length > 0 ||
    (remoteManifest !== null &&
      (remoteVer !== localVers.localPobVersion || localSlimIncomplete || refChanged));

  if (!needsUpdate || options.checkOnly) {
    return makeSnapshotRecord(
      STATE_UP_TO_DATE,
      activeDir,
      rtDir,
      env,
      {
        localPobVersion: localVers.localPobVersion,
        remotePobVersion: remoteVer,
        engineRef: options.checkOnly ? prevEngineRef : effEngineRef,
        ...(refChanged ? { remoteEngineRef: effEngineRef } : {}),
        pobManifestEtag: options.checkOnly ? prevStateEtag : newEtag,
        updateAvailable: needsUpdate,
        pobFilesChanged: diff.toDownload.length,
        pobFilesDeleted: diff.toDelete.length,
      },
      { persist: options.checkOnly !== true },
    );
  }

  try {
    return await withEngineUpdateLock(activeDir, async () => {
      if (remoteManifest === null) {
        return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
          localPobVersion: localVers.localPobVersion,
          remotePobVersion: remoteVer,
          engineRef: effEngineRef,
        });
      }
      return applyIncrementalManifestUpdate({
        activeDir,
        poe2Dir,
        rtDir,
        env,
        plat,
        localPobVersion: localVers.localPobVersion,
        prevEngineRef,
        effEngineRef,
        branchOverride,
        prevStateEtag,
        remoteManifest,
        remoteVer,
        newEtag,
        manifestSigVerified,
        diff,
        fetcher,
        effMirror,
        skipRawMirror,
        options,
      });
    });
  } catch (err) {
    if (err instanceof EngineLockError) {
      return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
        localPobVersion: localVers.localPobVersion,
        remotePobVersion: remoteVer,
        engineRef: prevEngineRef,
        ...(refChanged ? { remoteEngineRef: effEngineRef } : {}),
        pobManifestEtag: prevStateEtag,
        updateAvailable: true,
        updateSkipped: err.message,
      });
    }
    throw err;
  }
}
