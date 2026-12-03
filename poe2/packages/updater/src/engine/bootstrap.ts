// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { readOptionalString } from "@pob4agents/core";
import { isValidEngineDir, resolveGameDir } from "@pob4agents/lua-bridge";
import {
  BOOTSTRAP_PRECHECK_TIMEOUT_MS,
  POB2_MANIFEST_URL,
  resolveEngineRoot,
  resolveMirror,
  resolveReleaseSource,
  resolveRuntimeDir,
  rewriteGithubUrl,
  STATE_BOOTSTRAP_MISSING,
  STATE_DEGRADED_NETWORK,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "../constants.js";
import { EngineGateError, EngineLockError, UpdateAppError } from "../errors.js";
import { ensureWritableDir, type WritableDirFsOps } from "../json_io.js";
import { resolveHttpFetcher } from "../net/http_fetch.js";
import {
  decodeResponseText,
  type HttpFetcher,
  verifyFetchedPayloadSignature,
} from "../net/releases.js";
import { isSignatureVerificationError, verifyLocalDirSignature } from "../net/signature.js";
import { fetchPobToolsLatestInfo, stagePobToolsAssets } from "../zh_pack/zip.js";
import { recoverIdleEngine, STAGING_DIRNAME, withEngineUpdateLock } from "./engine_lock.js";
import { diffPobManifest, type PobManifest, parsePobManifest } from "./manifest.js";
import { ensurePosixPermissions } from "./posix_runtime.js";
import {
  applyStagedFilesWithGate,
  collectFilesMap,
  defaultEngineGateProbe,
  downloadManifestEntriesToStaging,
  type EngineProbeFn,
  makeSnapshotRecord,
  runBootstrapPrecheck,
} from "./staging.js";
import {
  detectLocalVersions,
  loadUpdateState,
  seedFromLocalDir,
  type UpdateStateSnapshot,
} from "./state.js";

export {
  type ApplyStagedResult,
  applyStagedFilesWithGate,
  type BootstrapPrecheckOptions,
  type BootstrapPrecheckResult,
  type EngineProbeFn,
  type EngineProbeResult,
  runBootstrapPrecheck,
} from "./staging.js";

export interface BootstrapEngineOptions {
  readonly targetDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly proxy?: string | null | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly fromDir?: string | undefined;
  readonly includeZh?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly precheckTimeoutMs?: number | undefined;
  readonly fetcher?: HttpFetcher | undefined;
  readonly probeFn?: EngineProbeFn | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly runtimeDirFsOps?: WritableDirFsOps | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  readonly requireSignature?: boolean | undefined;
  /** PobTools-zh ECDSA P-256 keys; defaults to its pinned release keys. */
  readonly pobToolsPublicKeys?: readonly string[] | undefined;
}

export interface IncrementalUpdateOptions {
  readonly engineDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly proxy?: string | null | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly offline?: boolean | undefined;
  readonly checkOnly?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly fetcher?: HttpFetcher | undefined;
  readonly probeFn?: EngineProbeFn | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly runtimeDirFsOps?: WritableDirFsOps | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  readonly requireSignature?: boolean | undefined;
  readonly pobToolsPublicKeys?: readonly string[] | undefined;
}

export async function bootstrapEngine(
  options: BootstrapEngineOptions = {},
): Promise<UpdateStateSnapshot> {
  const env = options.env ?? process.env;
  const plat = options.platform ?? process.platform;
  const rtDir = ensureWritableDir(resolveRuntimeDir(options.runtimeDir, { env, platform: plat }), {
    checkWrite: true,
    fsOps: options.runtimeDirFsOps,
  });
  const engDir = path.resolve(options.targetDir ?? path.join(rtDir, "engine"));

  return withEngineUpdateLock(engDir, async () => {
    if (!options.force && !options.fromDir && isValidEngineDir(engDir, { env, platform: plat })) {
      ensurePosixPermissions(engDir, plat);
      const vers = detectLocalVersions(engDir, rtDir, { env });
      return makeSnapshotRecord(STATE_UP_TO_DATE, engDir, rtDir, env, {
        localPobVersion: vers.localPobVersion,
        remotePobVersion: vers.localPobVersion,
        source: "existing",
      });
    }

    if (options.fromDir) {
      const localSig = verifyLocalDirSignature(options.fromDir, {
        publicKeys: options.publicKeys,
        requireSignature: options.requireSignature,
      });
      const stagingDir = path.join(engDir, STAGING_DIRNAME);
      fs.rmSync(stagingDir, { recursive: true, force: true });
      fs.mkdirSync(stagingDir, { recursive: true });
      seedFromLocalDir(options.fromDir, stagingDir, { env, platform: plat });
      const staged = collectFilesMap(stagingDir);
      const applyRes = await applyStagedFilesWithGate(engDir, staged, {
        probeFn: options.probeFn,
      });
      if (!applyRes.ok) {
        throw new EngineGateError(
          `Offline PoB2 bootstrap failed gate probe: ${applyRes.error ?? "unknown"}`,
        );
      }
      ensurePosixPermissions(engDir, plat);
      const vers = detectLocalVersions(engDir, rtDir, { env });
      const ver = applyRes.probe?.pobVersion ?? vers.localPobVersion;
      return makeSnapshotRecord(STATE_UPDATED, engDir, rtDir, env, {
        localPobVersion: ver,
        remotePobVersion: ver,
        source: "offline-seed",
        updatedFilesCount: staged.size,
        signatureVerified: localSig.verified,
        ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
      });
    }

    // Online bootstrap: enforce mandatory <= 5s connectivity precheck BEFORE manifest download!
    // The precheck validates the proxy first, so it fails as a precheck error.
    await runBootstrapPrecheck({
      fetcher: options.fetcher,
      proxy: options.proxy,
      mirror: options.mirror,
      source: options.source,
      env,
      timeoutMs: options.precheckTimeoutMs ?? BOOTSTRAP_PRECHECK_TIMEOUT_MS,
    });
    const fetcher = resolveHttpFetcher({ fetcher: options.fetcher, proxy: options.proxy, env });

    const effMirror = resolveMirror(options.mirror, env);
    const manifestUrl = rewriteGithubUrl(POB2_MANIFEST_URL, effMirror, env);
    const [toolsInfo, mResp] = await Promise.all([
      fetchPobToolsLatestInfo({
        fetcher,
        mirror: effMirror,
        env,
        timeoutMs: 8_000,
        pobToolsPublicKeys: options.pobToolsPublicKeys,
      }),
      fetcher(manifestUrl, { timeoutMs: 8_000 }),
    ]);
    if (mResp.status !== 200) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Failed to fetch PoB2 manifest.xml (HTTP ${mResp.status}).`,
      );
    }
    const manifestSig = await verifyFetchedPayloadSignature(manifestUrl, mResp, fetcher, {
      label: "PoE2 manifest.xml",
      publicKeys: options.publicKeys,
      requireSignature: options.requireSignature,
      timeoutMs: 5_000,
    });
    const manifest = parsePobManifest(decodeResponseText(mResp), {
      includeWin32Runtime: plat === "win32",
      slim: true,
    });
    const etag = mResp.headers.etag ?? null;
    const stagingDir = path.join(engDir, STAGING_DIRNAME);
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });

    const diff = diffPobManifest(path.join(engDir, "PoE2"), manifest, {
      verifyLocalSha1: true,
      slim: true,
      includeWin32Runtime: plat === "win32",
    });
    const [pobToolsRes, staged] = await Promise.all([
      stagePobToolsAssets(stagingDir, toolsInfo, {
        fetcher,
        includeZh: options.includeZh,
        mirror: effMirror,
        env,
      }),
      downloadManifestEntriesToStaging(manifest, diff.toDownload, stagingDir, {
        fetcher,
        mirror: effMirror,
        env,
      }),
    ]);
    for (const [rel, full] of pobToolsRes.stagedFiles.entries()) {
      staged.set(rel, full);
    }
    const manifestOut = path.join(stagingDir, "PoE2", "manifest.xml");
    fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
    fs.writeFileSync(manifestOut, manifest.rawXml, "utf8");
    staged.set("PoE2/manifest.xml", manifestOut);

    const gateProbe: EngineProbeFn =
      options.probeFn ?? ((dir) => defaultEngineGateProbe(dir, { env, platform: plat }));
    const applyRes = await applyStagedFilesWithGate(engDir, staged, {
      probeFn: gateProbe,
    });
    if (!applyRes.ok) {
      const errMsg = applyRes.error ?? "gate_result failed";
      makeSnapshotRecord(STATE_DEGRADED_ROLLBACK, engDir, rtDir, env, {
        remotePobVersion: manifest.version,
        networkError: errMsg,
        rolledBack: applyRes.rolledBack,
      });
      throw new EngineGateError(errMsg);
    }

    ensurePosixPermissions(engDir, plat);
    const manifestSigVerified = manifestSig.verified;
    const pobToolsSigVerified = pobToolsRes.signatureVerified === true;
    return makeSnapshotRecord(STATE_UPDATED, engDir, rtDir, env, {
      localPobVersion: manifest.version,
      remotePobVersion: manifest.version,
      pobToolsVersion: pobToolsRes.pobToolsVersion,
      pobToolsTag: pobToolsRes.pobToolsTag,
      dataVersion: pobToolsRes.dataVersion,
      pobManifestEtag: etag,
      updatedFilesCount: staged.size,
      signatureVerified: manifestSigVerified && pobToolsSigVerified,
      manifestSignatureVerified: manifestSigVerified,
      pobToolsSignatureVerified: pobToolsSigVerified,
      ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
    });
  });
}

export async function checkAndApplyUpdates(
  options: IncrementalUpdateOptions = {},
): Promise<UpdateStateSnapshot> {
  const env = options.env ?? process.env;
  const plat = options.platform ?? process.platform;
  const rtDir = ensureWritableDir(resolveRuntimeDir(options.runtimeDir, { env, platform: plat }), {
    checkWrite: true,
    fsOps: options.runtimeDirFsOps,
  });
  const activeDir = path.resolve(
    options.engineDir ?? resolveEngineRoot(rtDir, { env, platform: plat }),
  );
  const prev = loadUpdateState(rtDir, env);

  if (!isValidEngineDir(activeDir, { env, platform: plat })) {
    if (options.offline) {
      return makeSnapshotRecord(STATE_BOOTSTRAP_MISSING, activeDir, rtDir, env, {
        networkError: "offline mode enabled and no valid PoB2 engine found",
        offline: true,
      });
    }
    return bootstrapEngine({
      targetDir: activeDir,
      runtimeDir: rtDir,
      proxy: options.proxy,
      mirror: options.mirror,
      source: options.source,
      fetcher: options.fetcher,
      probeFn: options.probeFn,
      platform: plat,
      env,
      publicKeys: options.publicKeys,
      requireSignature: options.requireSignature,
      pobToolsPublicKeys: options.pobToolsPublicKeys,
    });
  }

  recoverIdleEngine(activeDir);
  ensurePosixPermissions(activeDir, plat);
  const localVers = detectLocalVersions(activeDir, rtDir, { env });
  if (options.offline) {
    return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
      localPobVersion: localVers.localPobVersion,
      remotePobVersion: readOptionalString(prev, "remotePobVersion") ?? localVers.localPobVersion,
      offline: true,
    });
  }

  const effMirror = resolveMirror(options.mirror, env);
  resolveReleaseSource(options.source, env);
  const fetcher = resolveHttpFetcher({ fetcher: options.fetcher, proxy: options.proxy, env });
  const prevEtag = options.force ? null : (readOptionalString(prev, "pobManifestEtag") ?? null);
  const headers: Record<string, string> = prevEtag ? { "If-None-Match": prevEtag } : {};
  const manifestUrl = rewriteGithubUrl(POB2_MANIFEST_URL, effMirror, env);

  let remoteManifest: PobManifest | null = null;
  let newEtag: string | null = prevEtag;
  let manifestSigVerified = false;
  try {
    const resp = await fetcher(manifestUrl, { headers, timeoutMs: options.force ? 8_000 : 5_000 });
    if (resp.status === 304) {
      newEtag = resp.headers.etag ?? prevEtag;
    } else if (resp.status === 200) {
      const sigRes = await verifyFetchedPayloadSignature(manifestUrl, resp, fetcher, {
        label: "PoE2 manifest.xml",
        publicKeys: options.publicKeys,
        requireSignature: options.requireSignature,
        timeoutMs: 5_000,
      });
      manifestSigVerified = sigRes.verified;
      remoteManifest = parsePobManifest(decodeResponseText(resp), {
        includeWin32Runtime: plat === "win32",
        slim: true,
      });
      newEtag = resp.headers.etag ?? prevEtag;
    } else {
      throw new UpdateAppError("POE2-UPDATE-ERROR", `HTTP ${resp.status} fetching PoB2 manifest`);
    }
  } catch (err) {
    if (isSignatureVerificationError(err)) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    return makeSnapshotRecord(STATE_DEGRADED_NETWORK, activeDir, rtDir, env, {
      localPobVersion: localVers.localPobVersion,
      networkError: detail,
    });
  }

  const poe2Dir = resolveGameDir(activeDir);
  const diff =
    remoteManifest !== null
      ? diffPobManifest(poe2Dir, remoteManifest, {
          verifyLocalSha1: true,
          slim: true,
          includeWin32Runtime: plat === "win32",
        })
      : { toDownload: [], toDelete: [] };
  const remoteVer = remoteManifest?.version ?? localVers.localPobVersion;
  const needsUpdate =
    diff.toDownload.length > 0 ||
    diff.toDelete.length > 0 ||
    (remoteManifest !== null && remoteVer !== localVers.localPobVersion);

  if (!needsUpdate || options.checkOnly) {
    return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
      localPobVersion: localVers.localPobVersion,
      remotePobVersion: remoteVer,
      pobManifestEtag: options.checkOnly ? prevEtag : newEtag,
      updateAvailable: needsUpdate,
      pobFilesChanged: diff.toDownload.length,
      pobFilesDeleted: diff.toDelete.length,
    });
  }

  try {
    return await withEngineUpdateLock(activeDir, async () => {
      if (remoteManifest === null) {
        return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
          localPobVersion: localVers.localPobVersion,
          remotePobVersion: remoteVer,
        });
      }
      const stagingDir = path.join(activeDir, STAGING_DIRNAME);
      fs.rmSync(stagingDir, { recursive: true, force: true });
      fs.mkdirSync(stagingDir, { recursive: true });
      const staged = await downloadManifestEntriesToStaging(
        remoteManifest,
        diff.toDownload,
        stagingDir,
        { fetcher, mirror: effMirror, env },
      );
      const manifestOut = path.join(stagingDir, "PoE2", "manifest.xml");
      fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
      fs.writeFileSync(manifestOut, remoteManifest.rawXml, "utf8");
      staged.set("PoE2/manifest.xml", manifestOut);

      const applyRes = await applyStagedFilesWithGate(activeDir, staged, {
        deletedRelPaths: diff.toDelete,
        probeFn: options.probeFn,
      });
      if (!applyRes.ok) {
        return makeSnapshotRecord(STATE_DEGRADED_ROLLBACK, activeDir, rtDir, env, {
          localPobVersion: localVers.localPobVersion,
          remotePobVersion: remoteVer,
          networkError: applyRes.error ?? "gate_result failed",
          rolledBack: applyRes.rolledBack,
        });
      }
      return makeSnapshotRecord(STATE_UPDATED, activeDir, rtDir, env, {
        localPobVersion: remoteVer,
        remotePobVersion: remoteVer,
        pobManifestEtag: newEtag,
        updatedFilesCount: staged.size,
        deletedFilesCount: diff.toDelete.length,
        signatureVerified: manifestSigVerified,
        manifestSignatureVerified: manifestSigVerified,
        ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
      });
    });
  } catch (err) {
    if (err instanceof EngineLockError) {
      return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
        localPobVersion: localVers.localPobVersion,
        remotePobVersion: remoteVer,
        updateAvailable: true,
        updateSkipped: err.message,
      });
    }
    throw err;
  }
}
