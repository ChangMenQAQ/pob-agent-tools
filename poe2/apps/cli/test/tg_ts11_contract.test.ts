// SPDX-License-Identifier: GPL-3.0-only
/**
 * `#TG-TS11` contract: the behaviours CONTRACT.md promises for the commands the
 * frozen Python oracle has no counterpart for.
 *
 * The oracle cannot be compared against here (it has no `knowledge`, `verify`,
 * `ablate`, `craft omens` or `craft base-price`), so these assertions pin the
 * documented contract directly, the way the other tightening fixtures do.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { z } from "zod";
import { captureCli } from "./support/cli.js";

const RememberSchema = z.object({ id: z.string() });

const ErrorEnvelopeSchema = z.object({
  ok: z.literal(false),
  code: z.string(),
  error: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const AuditFailureSchema = ErrorEnvelopeSchema.extend({
  details: z.object({ findings: z.array(z.string()) }),
});

const OmensSchema = z.object({
  omens: z.array(z.object({ modelled: z.boolean(), reason: z.string().nullable() })),
});

const BasePriceSchema = z.object({
  status: z.string(),
  cheapestExalted: z.number().nullable(),
  medianExalted: z.number().nullable(),
});

describe("#TG-TS11 contract", () => {
  let runtimeDir = "";
  const env = { POB2_OFFLINE: "1" } as const;

  before(() => {
    runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tgts11-"));
  });
  after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  it("knowledge audit --strict emits one ok:false envelope when it fails", async () => {
    const remembered = await captureCli(
      [
        "knowledge",
        "remember",
        "--topic",
        "stale",
        "--text",
        "old patch note",
        "--command",
        "c",
        "--patch",
        "0.5.4",
        "--json",
      ],
      { env, runtimeDir },
    );
    assert.equal(remembered.code, 0, remembered.stderr);
    const { id } = RememberSchema.parse(JSON.parse(remembered.stdout));

    const res = await captureCli(["knowledge", "audit", "--strict", "--json"], { env, runtimeDir });
    assert.equal(res.code, 1, res.stdout);
    const parsed = AuditFailureSchema.parse(JSON.parse(res.stdout));
    assert.equal(parsed.code, "POE2-KNOWLEDGE-MISSING");
    assert.ok(parsed.details.findings.some((finding) => finding.includes(id)));

    await captureCli(["knowledge", "forget", id, "--json"], { env, runtimeDir });
  });

  it("rejects an unknown ablate kind before touching an engine", async () => {
    const res = await captureCli(["ablate", "--kind", "weapon", "--json"], { env, runtimeDir });
    assert.equal(res.code, 1);
    const parsed = ErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
    assert.equal(parsed.code, "POE2-INVALID-ARGS");
  });

  it("refuses verify without a prediction", async () => {
    const res = await captureCli(["verify", "tree", "--node", "1", "--json"], { env, runtimeDir });
    assert.equal(res.code, 1);
    const parsed = ErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
    assert.equal(parsed.code, "POE2-INVALID-ARGS");
    assert.match(parsed.error, /--expect/);
  });

  it("craft omens stays offline and names a reason for every unmodelled omen", async () => {
    const res = await captureCli(["craft", "omens", "--json"], { env, runtimeDir });
    assert.equal(res.code, 0, res.stderr);
    const parsed = OmensSchema.parse(JSON.parse(res.stdout));
    for (const omen of parsed.omens) {
      if (!omen.modelled) {
        assert.ok(omen.reason !== null && omen.reason.length > 0);
      }
    }
  });

  it("craft base-price reports a status instead of a price without a league", async () => {
    const res = await captureCli(["craft", "base-price", "--base", "Sapphire Ring", "--json"], {
      env,
      runtimeDir,
    });
    assert.equal(res.code, 0, res.stderr);
    const parsed = BasePriceSchema.parse(JSON.parse(res.stdout));
    assert.notEqual(parsed.status, "ok");
    assert.equal(parsed.cheapestExalted, null);
    assert.equal(parsed.medianExalted, null);
  });
});
