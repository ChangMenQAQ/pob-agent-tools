// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { atomicWriteFile, releaseFileLock, tryAcquireFileLock } from "@pob4agents/updater";
import {
  diffPobManifest,
  hasIncompleteLocalSlimFiles,
  parsePobManifest,
} from "../src/engine/manifest.js";

function withLockPath(fn: (lockPath: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-file-lock-"));
  try {
    fn(path.join(dir, "test.lock"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeLock(lockPath: string, payload: Record<string, unknown>): void {
  fs.writeFileSync(lockPath, JSON.stringify(payload), "utf8");
}

describe("@pob4agents/updater file locks", () => {
  it("excludes a second holder and releases only with the holder's token", () => {
    withLockPath((lockPath) => {
      const token = tryAcquireFileLock(lockPath, 60);
      assert.notEqual(token, null);
      assert.equal(tryAcquireFileLock(lockPath, 60), null);
      releaseFileLock(lockPath, "not-the-token");
      assert.equal(fs.existsSync(lockPath), true);
      releaseFileLock(lockPath, token ?? "");
      assert.equal(fs.existsSync(lockPath), false);
    });
  });

  it("breaks a lock whose holder died or that outlived its stale age", () => {
    withLockPath((lockPath) => {
      writeLock(lockPath, { pid: 0x7ffffff0, ts: Date.now() / 1000, token: "dead" });
      assert.notEqual(tryAcquireFileLock(lockPath, 60), null);
      fs.rmSync(lockPath);
      writeLock(lockPath, { pid: process.pid, ts: Date.now() / 1000 - 120, token: "old" });
      assert.notEqual(tryAcquireFileLock(lockPath, 60), null);
    });
  });

  it("never lets a holder that outlived its stale age release its successor's lock", () => {
    withLockPath((lockPath) => {
      const slow = tryAcquireFileLock(lockPath, 60);
      assert.notEqual(slow, null);
      // The slow holder's lock ages past the stale limit and a second process takes over.
      const parsed: unknown = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      writeLock(lockPath, { ...Object(parsed), ts: Date.now() / 1000 - 120 });
      const next = tryAcquireFileLock(lockPath, 60);
      assert.notEqual(next, null);
      releaseFileLock(lockPath, slow ?? "");
      assert.equal(fs.existsSync(lockPath), true, "the successor's lock must survive");
      assert.equal(tryAcquireFileLock(lockPath, 60), null);
      releaseFileLock(lockPath, next ?? "");
      assert.equal(fs.existsSync(lockPath), false);
    });
  });
});

describe("atomicWriteFile", () => {
  it("writes bytes and text in place and leaves no temp file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-atomic-"));
    try {
      const target = path.join(dir, "nested", "cache.bin");
      atomicWriteFile(target, new Uint8Array([0, 1, 2, 255]));
      assert.deepEqual([...fs.readFileSync(target)], [0, 1, 2, 255]);
      atomicWriteFile(target, "text", { ensureTrailingNewline: true });
      assert.equal(fs.readFileSync(target, "utf8"), "text\n");
      assert.deepEqual(fs.readdirSync(path.dirname(target)), ["cache.bin"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("@pob4agents/updater manifest path normalization", () => {
  it("normalizes backslash manifest paths for diffPobManifest and hasIncompleteLocalSlimFiles", () => {
    const sha1 = (s: string) => crypto.createHash("sha1").update(s, "utf8").digest("hex");
    const buildXml = (entries: ReadonlyArray<readonly [string, string, string]>) =>
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<PoBVersion>",
        '  <Version number="0.23.1" branch="master" platform="win32" />',
        '  <Source part="program" url="https://example.invalid/{branch}/src/" />',
        '  <Source part="tree" url="https://example.invalid/{branch}/src/" />',
        ...entries.map(
          ([name, part, body]) => `  <File name="${name}" part="${part}" sha1="${sha1(body)}" />`,
        ),
        "</PoBVersion>",
      ].join("\n");

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-backslash-manifest-"));
    try {
      const poe2Dir = path.join(tmp, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_1"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "Modules"), { recursive: true });
      const treeBody = "return { v = '0_1' }\n";
      const modBody = "-- mod\n";
      const oldBody = "-- removed\n";
      fs.writeFileSync(path.join(poe2Dir, "TreeData", "0_1", "tree.lua"), treeBody, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "Modules", "Active.lua"), modBody, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "Modules", "Old.lua"), oldBody, "utf8");

      const localXml = buildXml([
        ["TreeData\\0_1\\tree.lua", "tree", treeBody],
        ["Modules\\Active.lua", "program", modBody],
        ["Modules\\Old.lua", "program", oldBody],
      ]);
      const remoteXml = buildXml([
        ["TreeData\\0_1\\tree.lua", "tree", treeBody],
        ["Modules\\Active.lua", "program", modBody],
      ]);
      fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), localXml, "utf8");

      assert.equal(hasIncompleteLocalSlimFiles(poe2Dir, { includeWin32Runtime: false }), false);
      const remoteManifest = parsePobManifest(remoteXml, {
        includeWin32Runtime: false,
        slim: true,
      });
      const diff = diffPobManifest(poe2Dir, remoteManifest, {
        verifyLocalSha1: true,
        slim: true,
        includeWin32Runtime: false,
      });
      assert.deepEqual(diff.toDownload, []);
      assert.deepEqual(diff.toDelete, ["PoE2/Modules/Old.lua"]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
