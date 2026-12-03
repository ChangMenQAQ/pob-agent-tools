// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { POE1_INSTALL_URL, poe1Redirect } from "@pob4agents/core";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const POE1_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding><Build level="95" className="Witch" ascendClassName="Necromancer" /></PathOfBuilding>`;

function listSources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return listSources(full);
    }
    return /\.(?:ts|mts)$/.test(entry.name) ? [full] : [];
  });
}

describe("PoE1 input refusals", () => {
  it("names the pob4agents install page in every language", () => {
    for (const [lang, phrase] of [
      ["en", "pob2 supports Path of Exile 2 only"],
      ["zh-CN", "pob2 只支持"],
      ["zh-TW", "pob2 只支援"],
      ["xx", "Path of Exile 2 only"],
    ] as const) {
      const line = poe1Redirect(lang);
      assert.ok(line.includes(phrase) && line.includes(POE1_INSTALL_URL), line);
      assert.ok(line.includes("pob4agents"), line);
    }
  });

  it("adds otherProduct to JSON and the redirect line to human output", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-redirect-"));
    try {
      const poe1Xml = path.join(tmpDir, "poe1.xml");
      fs.writeFileSync(poe1Xml, POE1_XML, "utf8");

      const json = await captureCli(["fix-gaps", "--build", poe1Xml, "--json"]);
      assert.equal(json.code, 1);
      const env = CliErrorEnvelopeSchema.parse(JSON.parse(json.stdout));
      assert.equal(env.code, "POE2-CROSS-GAME-BLOCK");
      assert.deepEqual(env.details?.otherProduct, {
        name: "pob4agents",
        installUrl: POE1_INSTALL_URL,
      });
      assert.equal(env.equivalentCommand, undefined);

      const human = await captureCli(["fix-gaps", "--build", poe1Xml]);
      assert.equal(human.code, 1);
      assert.ok(human.stderr.includes(POE1_INSTALL_URL), human.stderr);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("never tells the agent to run a pob command or set a POB_ variable", () => {
    const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
    const roots = [
      path.join(workspace, "apps", "cli", "src"),
      ...fs
        .readdirSync(path.join(workspace, "packages"))
        .map((pkg) => path.join(workspace, "packages", pkg, "src")),
    ].filter((dir) => fs.existsSync(dir));
    const bad = /[`'"]pob [a-z]|[`'"]POB_[A-Z]|env\.POB_/;
    const hits = roots.flatMap((root) =>
      listSources(root).flatMap((file) =>
        fs
          .readFileSync(file, "utf8")
          .split("\n")
          .flatMap((line, i) =>
            bad.test(line) ? [`${path.relative(workspace, file)}:${i + 1}`] : [],
          ),
      ),
    );
    assert.deepEqual(hits, []);
  });
});
