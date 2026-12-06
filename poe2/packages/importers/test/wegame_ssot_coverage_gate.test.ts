// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { GameDataStore } from "@pob4agents/importers";
import {
  extractWeGameItemMods,
  renderWeGameItemText,
  WeGameStatTemplateIndex,
} from "@pob4agents/importers/pure";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";

const SEA_HARD_BUDGET_BYTES = 1_572_864; // 1.50 MiB

function readGzJson(filePath: string): unknown {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function countHashChars(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 35) {
      n += 1;
    }
  }
  return n;
}

function buildCompactNumericSkeleton(text: string): {
  readonly skeleton: string;
  readonly hasDigits: boolean;
} {
  let out = "";
  let hasDigits = false;
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === " " || ch === "\t" || ch === "\u00a0" || ch === "\u3000" || ch === "+") {
      i += 1;
      continue;
    }
    const code = text.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      hasDigits = true;
      i += 1;
      while (i < text.length) {
        const c2 = text.charCodeAt(i);
        if ((c2 >= 48 && c2 <= 57) || c2 === 46) {
          i += 1;
        } else {
          break;
        }
      }
      out += "#";
      continue;
    }
    out += ch.toLowerCase();
    i += 1;
  }
  return { skeleton: out, hasDigits };
}

describe("WeGame SSOT offline coverage and safety regression gate", () => {
  it("enforces high CN coverage on runes, instills (with explicit homonyms), and item bases in SSOT assets", () => {
    const { dataDir } = locatePoe2Assets();

    // 1. wegame_runes_gems.json.gz rune zh_cn coverage >= 95% (up from 1.4%)
    const wegameRaw = readGzJson(path.join(dataDir, "wegame_runes_gems.json.gz"));
    assert.ok(isRecord(wegameRaw) && Array.isArray(wegameRaw.runes));
    const totalRunes = wegameRaw.runes.length;
    assert.ok(totalRunes >= 280, `Expected >=280 runes, got ${totalRunes}`);
    let cnRunes = 0;
    for (const row of wegameRaw.runes) {
      if (Array.isArray(row) && typeof row[1] === "string" && row[1].trim().length > 0) {
        cnRunes += 1;
      }
    }
    const runeCnRatio = cnRunes / totalRunes;
    assert.ok(
      runeCnRatio >= 0.95,
      `wegame_runes_gems.json.gz rune zh_cn coverage regressed: ${cnRunes}/${totalRunes} (${(runeCnRatio * 100).toFixed(1)}%) < 95%`,
    );

    // 2. rune_instill_catalog.json.gz instills 100% zh_cn coverage + documented homonyms
    const catalogRaw = readGzJson(path.join(dataDir, "rune_instill_catalog.json.gz"));
    assert.ok(isRecord(catalogRaw) && Array.isArray(catalogRaw.instills));
    const instills = catalogRaw.instills;
    assert.ok(instills.length >= 870, `Expected >=870 instills, got ${instills.length}`);

    const byZhCn = new Map<string, Set<string>>();
    let lightningStormZh = "";
    let emptyInstillCount = 0;
    for (const entry of instills) {
      if (!isRecord(entry)) continue;
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      const zhCn = typeof entry.zh_cn === "string" ? entry.zh_cn.trim() : "";
      if (zhCn.length === 0) {
        emptyInstillCount += 1;
      } else {
        const names = byZhCn.get(zhCn) ?? new Set<string>();
        names.add(name);
        byZhCn.set(zhCn, names);
      }
      if (name === "Lightning Storm") {
        lightningStormZh = zhCn;
      }
    }
    assert.equal(emptyInstillCount, 0, "Expected 0 empty zh_cn instills in rune_instill_catalog");
    assert.equal(lightningStormZh, "闪电风暴");

    const duplicateHomonyms = [...byZhCn.entries()]
      .filter(([, names]) => names.size > 1)
      .map(([zh, names]) => ({ zh, names: [...names].sort() }))
      .sort((a, b) => (a.zh < b.zh ? -1 : a.zh > b.zh ? 1 : 0));
    assert.deepEqual(duplicateHomonyms, [
      { zh: "如履薄冰", names: ["Slippery Ice", "Thin Ice"] },
      { zh: "活靶子", names: ["Easy Target", "Sitting Duck"] },
    ]);

    // 3. poe2_craft_l10n.json.gz base zh coverage >= 95% including shields/foci/bucklers/targes/quivers
    const enBasesRaw = readGzJson(path.join(dataDir, "poe2_en_bases.json.gz"));
    const craftL10nRaw = readGzJson(path.join(dataDir, "poe2_craft_l10n.json.gz"));
    assert.ok(isRecord(enBasesRaw) && isRecord(craftL10nRaw) && isRecord(craftL10nRaw.zh_to_base));
    const totalBases = Object.keys(enBasesRaw).length;
    const coveredBases = new Set<string>();
    for (const enName of Object.values(craftL10nRaw.zh_to_base)) {
      if (typeof enName === "string" && Object.hasOwn(enBasesRaw, enName)) {
        coveredBases.add(enName);
      }
    }
    const baseRatio = coveredBases.size / totalBases;
    assert.ok(
      baseRatio >= 0.95,
      `poe2_craft_l10n.json.gz base coverage regressed: ${coveredBases.size}/${totalBases} (${(baseRatio * 100).toFixed(1)}%) < 95%`,
    );
    assert.equal(craftL10nRaw.zh_to_base.宽矢箭袋, "Broadhead Quiver");
    assert.equal(craftL10nRaw.zh_to_base.枝条法器, "Twig Focus");
    assert.equal(craftL10nRaw.zh_to_base.硬木圆盾, "Hardwood Targe");
    assert.equal(craftL10nRaw.zh_to_base.嵌板轻盾, "Plated Buckler");
    assert.equal(craftL10nRaw.zh_to_base.朽木塔盾, "Splintered Tower Shield");
  });

  it("locks Trade2 CN stat patch safety invariants (0 >=2-# entries, 0 literal shadows) and <=1.50 MiB SSOT budget", () => {
    const { dataDir } = locatePoe2Assets();
    const patchRaw = readGzJson(path.join(dataDir, "wegame_cn_stat_patch.json.gz"));
    assert.ok(isRecord(patchRaw));
    assert.equal(patchRaw.schema_version, 1);
    assert.equal(patchRaw.max_placeholders, 1);
    assert.ok(isRecord(patchRaw.templates));
    assert.ok(isRecord(patchRaw.zh_to_unique));

    const templateEntries = Object.entries(patchRaw.templates);
    assert.ok(
      templateEntries.length >= 2_000,
      `Expected >=2000 CN patch templates, got ${templateEntries.length}`,
    );

    const paramSkeletons = new Set<string>();
    const literalEntries: Array<readonly [string, string]> = [];
    let multiHashViolations = 0;
    let multilineCount = 0;

    for (const [cn, en] of templateEntries) {
      assert.equal(typeof en, "string");
      if (typeof en !== "string") continue;
      const cnHashes = countHashChars(cn);
      const enHashes = countHashChars(en);
      if (cnHashes > 1 || enHashes > 1 || cnHashes !== enHashes) {
        multiHashViolations += 1;
      }
      if (cn.includes("\n")) {
        multilineCount += 1;
      }
      const sk = buildCompactNumericSkeleton(cn);
      if (cnHashes === 1) {
        paramSkeletons.add(sk.skeleton);
      } else if (sk.hasDigits) {
        literalEntries.push([cn, sk.skeleton]);
      }
    }

    assert.equal(
      multiHashViolations,
      0,
      `HARD RED LINE VIOLATED: found ${multiHashViolations} entries with >=2 '#' or mismatched '#' counts`,
    );
    assert.ok(multilineCount >= 50, `Expected >=50 multiline CN templates, got ${multilineCount}`);

    const shadowedLiterals = literalEntries.filter(([, sk]) => paramSkeletons.has(sk));
    assert.equal(
      shadowedLiterals.length,
      0,
      `Found ${shadowedLiterals.length} literal entries shadowing parameterized skeletons`,
    );

    const uniqueEnTargets = new Set(
      Object.values(patchRaw.zh_to_unique).filter((v): v is string => typeof v === "string"),
    );
    assert.ok(
      uniqueEnTargets.size >= 400,
      `Expected >=400 unique EN items in zh_to_unique, got ${uniqueEnTargets.size}`,
    );

    // Every single asset file AND total assets/data bundle must stay <= 1.50 MiB SEA budget
    let totalBytes = 0;
    for (const entry of fs.readdirSync(dataDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const size = fs.statSync(path.join(dataDir, entry.name)).size;
      assert.ok(
        size <= SEA_HARD_BUDGET_BYTES,
        `Asset '${entry.name}' (${size} B) exceeds 1.50 MiB SEA single-file budget`,
      );
      totalBytes += size;
    }
    assert.ok(
      totalBytes <= SEA_HARD_BUDGET_BYTES,
      `Total assets/data bundle (${totalBytes} B) exceeds 1.50 MiB SEA budget`,
    );
  });

  it("verifies end-to-end offline The Adorned multiline, compound prefix, magic base fallback, and Exposure preservation", () => {
    const store = new GameDataStore();
    const tr = createWeGameTranslatorFromStore(store, undefined, {});

    // The Adorned 2-line CN mod
    const adornedWarnings = new Set<string>();
    const adornedMods = extractWeGameItemMods(
      { explicitMods: ["含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 92%"] },
      "explicitMods",
      tr,
      adornedWarnings,
      false,
    );
    assert.equal(adornedWarnings.size, 0);
    assert.deepEqual(adornedMods[0]?.lines, [
      "92% increased Effect of Jewel Socket Passive Skills",
      "containing Corrupted Magic Jewels",
    ]);

    // Compound prefix recursion with number preservation
    assert.equal(
      tr.translateStatLine("左戒指栏位：生命上限 +64").translated,
      "Left ring slot: +64 to maximum Life",
    );

    // Magic item missing baseType resolves via longest-substring fallback
    const magicWarnings = new Set<string>();
    const magicText = renderWeGameItemText(
      { frameType: 1, typeLine: "迅捷的 宽矢箭袋 之 精准" },
      tr,
      magicWarnings,
      false,
    );
    assert.equal(magicWarnings.size, 0);
    assert.ok(magicText.includes("Rarity: MAGIC\nBroadhead Quiver"));

    // Exposure element preservation
    const idx = new WeGameStatTemplateIndex();
    idx.register("擊中時造成火焰曝曬", "Inflict Fire Exposure on Hit", { priority: 10 });
    idx.register("擊中時造成火焰曝曬", "Inflict Exposure on Hit", { priority: 10 });
    assert.equal(idx.translate("擊中時造成火焰曝曬"), "Inflict Fire Exposure on Hit");
    idx.register("擊中時造成閃電曝曬", "Inflict Exposure on Hit", { priority: 10 });
    idx.register("擊中時造成閃電曝曬", "Inflict Lightning Exposure on Hit", { priority: 10 });
    assert.equal(idx.translate("擊中時造成閃電曝曬"), "Inflict Lightning Exposure on Hit");
  });
});
