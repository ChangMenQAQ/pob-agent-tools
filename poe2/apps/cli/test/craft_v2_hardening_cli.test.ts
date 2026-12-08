// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { captureCli } from "./support/cli.js";

describe("@pob4agents/pob2-cli craft hardening (--quality/--catalyst, omen guards, plan-v2 --auto-target)", () => {
  it("supports --quality & --catalyst on craft odds and rejects incompatible omens with exit 1", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-craft-hardening-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      const q0 = await captureCli(
        [
          "craft",
          "odds",
          "--base",
          "Amethyst Ring",
          "--ilvl",
          "82",
          "--want",
          "T1 Cast Speed",
          "--lever",
          "Exalted Orb",
          "--omen",
          "Omen of Catalysing Exaltation",
          "--json",
        ],
        { env },
      );
      assert.equal(q0.code, 0, q0.stderr || q0.stdout);

      const q20 = await captureCli(
        [
          "craft",
          "odds",
          "--base",
          "Amethyst Ring",
          "--ilvl",
          "82",
          "--want",
          "T1 Cast Speed",
          "--lever",
          "Exalted Orb",
          "--omen",
          "Omen of Catalysing Exaltation",
          "--quality",
          "20",
          "--catalyst",
          "caster",
          "--json",
        ],
        { env },
      );
      assert.equal(q20.code, 0, q20.stderr || q20.stdout);

      const p0: unknown = JSON.parse(q0.stdout);
      const p20: unknown = JSON.parse(q20.stdout);
      assert.equal(isRecord(p0) && isRecord(p0.evaluation), true);
      assert.equal(isRecord(p20) && isRecord(p20.evaluation), true);
      if (isRecord(p0) && isRecord(p0.evaluation) && isRecord(p20) && isRecord(p20.evaluation)) {
        const hit0 = Number(p0.evaluation.hitProbability);
        const hit20 = Number(p20.evaluation.hitProbability);
        assert.ok(hit0 > 0.005, `Expected calibrated CastSpeed odds >0.5%, got ${hit0}`);
        assert.ok(
          hit20 > hit0 * 3.5,
          `Expected 20% caster catalyst to boost odds (${hit20} vs ${hit0})`,
        );
      }

      // Incompatible omen rejected cleanly with POE2-INVALID-ARGS
      const badOmen = await captureCli(
        [
          "craft",
          "odds",
          "--base",
          "Amethyst Ring",
          "--ilvl",
          "82",
          "--want",
          "T1 maximum Life",
          "--lever",
          "Chaos Orb",
          "--omen",
          "Omen of Sinistral Exaltation",
          "--json",
        ],
        { env },
      );
      assert.equal(badOmen.code, 1);
      assert.ok(badOmen.stdout.includes("POE2-INVALID-ARGS"));

      // plan-v2 --auto-target requires --slot and fails fast with POE2-DAEMON-ERROR when daemon is stopped
      const missingSlot = await captureCli(
        ["craft", "plan-v2", "--base", "Amethyst Ring", "--auto-target", "--json"],
        { env },
      );
      assert.equal(missingSlot.code, 1);
      assert.ok(missingSlot.stdout.includes("POE2-INVALID-ARGS"));

      const noDaemon = await captureCli(
        [
          "craft",
          "plan-v2",
          "--base",
          "Amethyst Ring",
          "--auto-target",
          "--slot",
          "Ring 1",
          "--target",
          "main",
          "--json",
        ],
        { env },
      );
      assert.equal(noDaemon.code, 5);
      assert.ok(noDaemon.stdout.includes("POE2-DAEMON-ERROR"));
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
