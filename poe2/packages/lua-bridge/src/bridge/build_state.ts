// SPDX-License-Identifier: GPL-3.0-only

/** RPC methods that put a new build into the engine. */
const BUILD_LOADING_METHODS: ReadonlySet<string> = new Set([
  "import_code",
  "load_xml",
  "new_build",
]);

/**
 * What one engine slot holds: the last share code known to load cleanly (kept across engine
 * restarts so the build can be restored), whether the live process has a build, and whether
 * the process has been written to since it started (then it is recycled before a different
 * build replaces it, so no state leaks between builds).
 */
export class BuildStateTracker {
  lastGoodCode: string | null = null;
  hasLoadedBuild = false;
  buildInfo: Record<string, unknown> | null = null;
  private dirty = false;

  recordLoaded(shareCode: string, buildInfo?: Readonly<Record<string, unknown>>): void {
    this.lastGoodCode = shareCode;
    this.hasLoadedBuild = true;
    this.dirty = true;
    this.buildInfo = buildInfo ? { ...buildInfo } : this.buildInfo;
  }

  /** A reply to `method` succeeded. */
  noteResult(method: string): void {
    if (BUILD_LOADING_METHODS.has(method)) {
      this.hasLoadedBuild = true;
      this.dirty = true;
    }
  }

  /** A batch that replaces the build is about to run. */
  noteReplacing(): void {
    this.dirty = true;
  }

  /** The engine process is gone (crash, close, recycle or a fresh start). */
  noteProcessGone(): void {
    this.hasLoadedBuild = false;
    this.dirty = false;
  }

  /** The live process holds state that a different build must not inherit. */
  needsRecycle(): boolean {
    return this.hasLoadedBuild || this.dirty;
  }
}
