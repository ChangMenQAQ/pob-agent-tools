// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  applyRunesToItemRaw,
  effectiveAttrDeficits,
  parseRuneInstillCatalog,
  type RuneInstillCatalog,
  resolveItemAugmentTypes,
  statSnapshotFromPobStats,
  stripReplaceableRunesFromItemRaw,
} from "@pob4agents/solvers";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = path.resolve(HERE, "../../../../assets/data/rune_instill_catalog.json.gz");

function loadRealCatalog(): RuneInstillCatalog {
  const raw: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
  const res = parseRuneInstillCatalog(raw);
  assert.equal(res.ok, true);
  if (!res.ok) {
    throw new Error("failed to parse rune instill catalog");
  }
  return res.value;
}

describe("fix-gaps net_gap stat extraction & rune socket overflow guard", () => {
  it("extracts real engine Str/Dex/Int, ReqStr/ReqDex/ReqInt, and capped/total/overcap resistances", () => {
    const snap = statSnapshotFromPobStats(
      {
        Str: 107,
        Dex: 111,
        Int: 84,
        ReqStr: 98,
        ReqDex: 82,
        ReqInt: 120,
        FireResist: 75,
        FireResistMax: 75,
        FireResistTotal: 99,
        FireResistOverCap: 24,
        ColdResist: 75,
        ColdResistMax: 75,
        ColdResistTotal: 94,
        ColdResistOverCap: 19,
        LightningResist: 75,
        LightningResistMax: 75,
        LightningResistTotal: 84,
        LightningResistOverCap: 9,
        ChaosResist: 12,
        ChaosResistMax: 75,
        Spirit: 130,
        SpiritUnreserved: 40,
      },
      { level: 88, ascendancy: "Witchhunter" },
    );

    assert.equal(snap.strVal, 107);
    assert.equal(snap.dexVal, 111);
    assert.equal(snap.intVal, 84);
    assert.equal(snap.reqStr, 98);
    assert.equal(snap.reqDex, 82);
    assert.equal(snap.reqInt, 120);
    assert.equal(snap.fireTotal, 99);
    assert.equal(snap.fireMax, 75);
    assert.equal(snap.coldTotal, 94);
    assert.equal(snap.coldMax, 75);
    assert.equal(snap.lightningTotal, 84);
    assert.equal(snap.lightningMax, 75);
    assert.equal(snap.chaosTotal, 12);
    assert.equal(snap.spiritTotal, 130);
    assert.equal(snap.spiritUnreserved, 40);
    assert.deepEqual(effectiveAttrDeficits(snap), { str: 0, dex: 0, int: 36 });
  });

  it("merges WS2 requirement deficits cleanly when ws2Stats is provided", () => {
    const snap = statSnapshotFromPobStats(
      {
        Str: 100,
        Dex: 100,
        Int: 100,
        ReqStr: 90,
        ReqDex: 90,
        ReqInt: 90,
        FireResist: 75,
        FireResistTotal: 90,
        ColdResist: 75,
        ColdResistTotal: 90,
        LightningResist: 75,
        LightningResistTotal: 90,
      },
      {
        level: 90,
        ws2Stats: {
          Str: 100,
          Dex: 85,
          Int: 100,
          ReqStr: 90,
          ReqDex: 112,
          ReqInt: 90,
        },
      },
    );

    assert.equal(snap.ws2DexVal, 85);
    assert.equal(snap.ws2ReqDex, 112);
    assert.deepEqual(effectiveAttrDeficits(snap), { str: 0, dex: 27, int: 0 });
  });

  it("caps existingRunes to authoritative Sockets: count and ignores leaked post-Implicits Rune/Sockets lines", () => {
    const catalog = loadRealCatalog();
    const corruptedLegacyRaw = [
      "Rarity: RARE",
      "Test Brigandine",
      "Brigandine",
      "Sockets: S S",
      "Rune: Glacial Rune",
      "Rune: Glacial Rune",
      "Implicits: 2",
      "{enchant}{rune}+14% to Cold Resistance",
      "{enchant}{rune}+14% to Cold Resistance",
      "Sockets: S S",
      "Rune: Glacial Rune",
      "Rune: Glacial Rune",
      "Rune: Glacial Rune",
      "Rune: Glacial Rune",
      "Rune: Glacial Rune",
      "Rune: Glacial Rune",
      "Implicits: 2",
      "+80 to maximum Life",
    ].join("\n");

    const parity = resolveItemAugmentTypes({
      itemType: "Body Armour",
      rawText: corruptedLegacyRaw,
      baseName: "Brigandine",
      socketBoundNames: catalog.socketBoundNames,
    });
    assert.equal(parity.runeSocketCount, 2);
    assert.equal(parity.existingRunes.length, 2);

    const stripped = stripReplaceableRunesFromItemRaw(corruptedLegacyRaw, catalog, {
      itemType: "Body Armour",
      baseName: "Brigandine",
    });
    assert.equal(stripped.strippedRunes.length, 2);
    assert.ok(!stripped.strippedRawText.includes("\nRune:"));
    assert.ok(!stripped.strippedRawText.includes("{rune}"));
    const socketsLines = stripped.strippedRawText
      .split("\n")
      .filter((ln) => ln.trim().startsWith("Sockets:"));
    const implicitsLines = stripped.strippedRawText
      .split("\n")
      .filter((ln) => ln.trim().startsWith("Implicits:"));
    assert.equal(socketsLines.length, 1);
    assert.equal(implicitsLines.length, 1);

    const applied = applyRunesToItemRaw(
      corruptedLegacyRaw,
      ["Greater Storm Rune", "Greater Storm Rune"],
      catalog,
      { itemType: "Body Armour", baseName: "Brigandine" },
    );
    assert.equal(applied.ok, true);
    if (applied.ok) {
      assert.ok(applied.value.includes("Rune: Greater Storm Rune"));
      assert.ok(applied.value.includes("+80 to maximum Life"));
    }
  });

  it("handles untranslated CN rune headers without triggering socket overflow", () => {
    const catalog = loadRealCatalog();
    const rawWithCnRunes = [
      "Rarity: UNIQUE",
      "Enfolding Dawn",
      "Pilgrim Vestments",
      "Sockets: S S",
      "Rune: 高级坚毅符文",
      "Rune: 高级风暴符文",
      "Implicits: 2",
      "{enchant}{rune}+12 智慧",
      "{enchant}{rune}+18% 闪电抗性",
      "+100 to Spirit",
    ].join("\n");

    const stripped = stripReplaceableRunesFromItemRaw(rawWithCnRunes, catalog, {
      itemType: "Body Armour",
      baseName: "Pilgrim Vestments",
    });
    assert.equal(stripped.strippedRunes.length, 2);
    assert.equal(stripped.preservedBoundRunes.length, 0);
    assert.ok(stripped.strippedRawText.includes("+100 to Spirit"));
    assert.ok(!stripped.strippedRawText.includes("{rune}"));
  });
});
