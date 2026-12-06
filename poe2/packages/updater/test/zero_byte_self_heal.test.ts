// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { hasIncompleteLocalSlimFiles } from "../src/engine/manifest.js";
import { saveUpdateState } from "../src/engine/state.js";
import {
  checkAndApplyUpdates,
  type HttpFetcher,
  POB2_MANIFEST_URL,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "../src/index.js";

function sha1(text: string): string {
  return crypto.createHash("sha1").update(text, "utf8").digest("hex");
}

function makeManifest(
  baseUrl: string,
  entries: ReadonlyArray<{ readonly name: string; readonly part: string; readonly sha1: string }>,
): string {
  const tags = entries
    .map((e) => `  <File name="${e.name}" part="${e.part}" sha1="${e.sha1}" />`)
    .join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    '  <Version number="0.23.2" branch="master" platform="win32" />',
    `  <Source part="program" url="${baseUrl}/{branch}/src/" />`,
    `  <Source part="tree" url="${baseUrl}/{branch}/src/" />`,
    `  <Source part="runtime" platform="win32" url="${baseUrl}/{branch}/runtime/" />`,
    tags,
    "</PoBVersion>",
    "",
  ].join("\n");
}

describe("@pob4agents/updater non-TreeData 0-byte truncation self-heal", () => {
  it("self-heals a 0-byte truncated Launch.lua without --force while allowing legitimate empty-SHA1 files", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-zero-byte-heal-"));
    try {
      const rtDir = path.join(tmp, "runtime");
      const engDir = path.join(rtDir, "engine");
      const poe2Dir = path.join(engDir, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_1"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });

      const launchContent = "-- Launch.lua real body\nreturn true\n";
      const treeContent = "return { v = '0_1' }\n";
      const luaDll = "MZ-lua51";
      const zlibDll = "MZ-zlib1";
      const baseUrl = "https://example.invalid/pob2";

      const manifestXml = makeManifest(baseUrl, [
        { name: "Launch.lua", part: "program", sha1: sha1(launchContent) },
        // Legitimate 0-byte entry declared with uppercase empty-byte SHA-1 to verify case-insensitive handling.
        {
          name: "EmptyMarker.lua",
          part: "program",
          sha1: "DA39A3EE5E6B4B0D3255BFEF95601890AFD80709",
        },
        { name: "lua51.dll", part: "runtime", sha1: sha1(luaDll) },
        { name: "zlib1.dll", part: "runtime", sha1: sha1(zlibDll) },
        { name: "TreeData/0_1/tree.lua", part: "tree", sha1: sha1(treeContent) },
      ]);

      fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), manifestXml, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), launchContent, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "EmptyMarker.lua"), "", "utf8");
      fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), luaDll, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), zlibDll, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "TreeData", "0_1", "tree.lua"), treeContent, "utf8");
      fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

      // 1. Legitimate 0-byte entry passes intact check and preserves ETag 304 fast-path.
      assert.equal(hasIncompleteLocalSlimFiles(poe2Dir, { includeWin32Runtime: true }), false);

      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UP_TO_DATE,
          localPobVersion: "0.23.2",
          remotePobVersion: "0.23.2",
          checkedAt: Date.now() / 1000,
          engineDir: engDir,
          pobManifestEtag: '"etag-steady"',
        },
        rtDir,
        {},
      );

      const steadyInm: Array<string | undefined> = [];
      const steadyFetcher: HttpFetcher = async (url, init) => {
        if (url === POB2_MANIFEST_URL) {
          steadyInm.push(init?.headers?.["If-None-Match"]);
          return { status: 304, url, headers: { etag: '"etag-steady"' }, body: new Uint8Array() };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };
      const steady = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        fetcher: steadyFetcher,
        probeFn: () => ({ ok: true, pobVersion: "0.23.2" }),
        platform: "win32",
        env: {},
      });
      assert.equal(steady.state, STATE_UP_TO_DATE);
      assert.equal(steadyInm[0], '"etag-steady"');

      // 2. Truncate Launch.lua (non-empty manifest SHA-1) to 0 bytes -> detected as incomplete
      // and healed automatically without --force, bypassing cached ETag.
      fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), "", "utf8");
      assert.equal(hasIncompleteLocalSlimFiles(poe2Dir, { includeWin32Runtime: true }), true);

      const healInm: Array<string | undefined> = [];
      const downloadedUrls: string[] = [];
      const healFetcher: HttpFetcher = async (url, init) => {
        if (url === POB2_MANIFEST_URL) {
          healInm.push(init?.headers?.["If-None-Match"]);
          return {
            status: 200,
            url,
            headers: { etag: '"etag-steady"' },
            body: Buffer.from(manifestXml, "utf8"),
          };
        }
        if (url === `${POB2_MANIFEST_URL}.sig`) {
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        }
        if (url === `${baseUrl}/master/src/Launch.lua`) {
          downloadedUrls.push(url);
          return { status: 200, url, headers: {}, body: Buffer.from(launchContent, "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const healed = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        fetcher: healFetcher,
        probeFn: () => ({ ok: true, pobVersion: "0.23.2" }),
        platform: "win32",
        env: {},
      });
      assert.equal(healed.state, STATE_UPDATED);
      assert.equal(healInm[0], undefined, "0-byte truncated Launch.lua must bypass cached ETag");
      assert.deepEqual(downloadedUrls, [`${baseUrl}/master/src/Launch.lua`]);
      assert.equal(fs.readFileSync(path.join(poe2Dir, "Launch.lua"), "utf8"), launchContent);
      assert.equal(fs.readFileSync(path.join(poe2Dir, "EmptyMarker.lua"), "utf8"), "");
      assert.equal(hasIncompleteLocalSlimFiles(poe2Dir, { includeWin32Runtime: true }), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
