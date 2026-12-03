// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { findUpDir, isRunningAsSea, resolveRealExecPath } from "../paths.js";

export type KoffiNativeFn = (...args: readonly unknown[]) => unknown;

export interface KoffiLibrary {
  func(name: string, result: unknown, args: readonly unknown[]): KoffiNativeFn;
  unload?: () => void;
}

export interface KoffiApi {
  version: string;
  load(dllPath: string): KoffiLibrary;
  struct(name: string, fields: Record<string, string>): unknown;
  sizeof(typeSpec: unknown): number;
  pointer(ref: unknown): unknown;
  out(typeSpec: unknown): unknown;
  inout(typeSpec: unknown): unknown;
  decode(ptr: unknown, typeSpec: unknown, len?: number): unknown;
}

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

function isKoffiApi(val: unknown): val is KoffiApi {
  if (!isObjectRecord(val)) {
    return false;
  }
  return (
    typeof val.load === "function" &&
    typeof val.struct === "function" &&
    typeof val.sizeof === "function" &&
    typeof val.pointer === "function" &&
    typeof val.out === "function" &&
    typeof val.inout === "function" &&
    typeof val.decode === "function"
  );
}

function unwrapKoffi(raw: unknown): KoffiApi | null {
  if (isKoffiApi(raw)) {
    return raw;
  }
  if (isObjectRecord(raw) && isKoffiApi(raw.default)) {
    return raw.default;
  }
  return null;
}

function getPlatformAddonSubpath(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  const pkgName = `koffi-${platform}-${arch}`;
  const triplet = `${platform}_${arch}`;
  return path.join("@koromix", pkgName, triplet, "koffi.node");
}

function createBridgeRequire(): NodeRequire {
  if (!isRunningAsSea()) {
    try {
      return createRequire(import.meta.url);
    } catch {
      // Fall through to execPath/argv anchor below.
    }
  }
  const anchorFile =
    !isRunningAsSea() && process.argv[1] ? path.resolve(process.argv[1]) : resolveRealExecPath();
  return createRequire(anchorFile);
}

function loadNativeAddon(addonPath: string, req: NodeRequire): KoffiApi | null {
  if (!fs.existsSync(addonPath)) {
    return null;
  }
  try {
    const loaded: unknown = req(addonPath);
    const api = unwrapKoffi(loaded);
    if (api) {
      return api;
    }
  } catch {
    // Fall through to process.dlopen fallback.
  }
  try {
    const mod: { exports: unknown } = { exports: {} };
    process.dlopen(mod, addonPath);
    return unwrapKoffi(mod.exports);
  } catch {
    return null;
  }
}

export function resolveKoffiAddonPath(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  const req = createBridgeRequire();
  const subpath = getPlatformAddonSubpath(platform, arch);
  const pkgSpec = `@koromix/koffi-${platform}-${arch}/${platform}_${arch}/koffi.node`;

  try {
    return req.resolve(pkgSpec);
  } catch {
    // Fall through to filesystem search.
  }

  const execDir = path.dirname(resolveRealExecPath());
  const scriptDir = process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : execDir;
  const candidates: string[] = [
    path.join(execDir, "koffi.node"),
    path.join(scriptDir, "koffi.node"),
    path.join(execDir, "node_modules", subpath),
    path.join(scriptDir, "node_modules", subpath),
  ];

  const foundRoot = findUpDir(path.join("node_modules", subpath));
  if (foundRoot) {
    candidates.push(path.join(foundRoot, "node_modules", subpath));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

let cachedKoffi: KoffiApi | null = null;

export function loadKoffi(): KoffiApi {
  if (cachedKoffi !== null) {
    return cachedKoffi;
  }

  const req = createBridgeRequire();
  const execDir = path.dirname(resolveRealExecPath());
  const scriptDir = process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : execDir;
  const subpath = getPlatformAddonSubpath();

  const candidateAddons: string[] = [
    path.join(execDir, "koffi.node"),
    path.join(scriptDir, "koffi.node"),
    path.join(execDir, "node_modules", subpath),
    path.join(scriptDir, "node_modules", subpath),
  ];

  const resolvedAddon = resolveKoffiAddonPath();
  if (resolvedAddon && !candidateAddons.includes(resolvedAddon)) {
    candidateAddons.unshift(resolvedAddon);
  }

  for (const candidate of candidateAddons) {
    const api = loadNativeAddon(candidate, req);
    if (api) {
      cachedKoffi = api;
      return api;
    }
  }

  try {
    const loaded: unknown = req("koffi");
    const api = unwrapKoffi(loaded);
    if (api) {
      cachedKoffi = api;
      return api;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      `Failed to load native koffi addon (searched ${candidateAddons.join(", ")} and 'koffi'): ${msg}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE, cause: err },
    );
  }

  throw new AppError(
    "POE2-BRIDGE-ERROR",
    "BridgeError",
    "Loaded koffi module did not expose expected FFI methods.",
    { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
  );
}
