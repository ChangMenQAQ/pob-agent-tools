// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameDataStore } from "@pob4agents/importers";
import {
  extractWeGameItemMods,
  renderWeGameItemText,
  WeGameTranslator,
} from "@pob4agents/importers/pure";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";

describe("WeGame multiline sliding window, compound prefixes, magic base fallback, and CN stat patch", () => {
  it("matches 3-line and 2-line multiline mods via forward sliding window while keeping single-line fallback and Bonded safety", () => {
    const tr = new WeGameTranslator({
      zhStatTemplateLayers: [
        {
          priority: 25,
          entries: [
            [
              "含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 #%",
              "#% increased Effect of Jewel Socket Passive Skills\ncontaining Corrupted Magic Jewels",
            ],
            [
              "每隔5秒替换：\n承受 {0}% 更多击中伤害\n承受 {1}% 更多持续伤害",
              "Alternating every 5 seconds:\nTake {0}% more Damage from Hits\nTake {1}% more Damage over time",
            ],
          ],
        },
      ],
    });

    assert.equal(tr.maxMultilineLines, 3);

    // 2-line The Adorned surrounded by normal single-line mod
    const w2 = new Set<string>();
    const mods2 = extractWeGameItemMods(
      {
        explicitMods: [
          "生命上限 +40\n含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 85%\n火焰抗性 +18%",
        ],
      },
      "explicitMods",
      tr,
      w2,
      false,
    );
    assert.equal(w2.size, 0);
    assert.deepEqual(mods2[0]?.lines, [
      "+40 to maximum Life",
      "85% increased Effect of Jewel Socket Passive Skills",
      "containing Corrupted Magic Jewels",
      "+18% to Fire Resistance",
    ]);

    // 3-line sliding window match
    const w3 = new Set<string>();
    const mods3 = extractWeGameItemMods(
      {
        explicitMods: ["每隔5秒替换：\n承受 15% 更多击中伤害\n承受 25% 更多持续伤害"],
      },
      "explicitMods",
      tr,
      w3,
      false,
    );
    assert.equal(w3.size, 0);
    assert.deepEqual(mods3[0]?.lines, [
      "Alternating every 5 seconds:",
      "Take 15% more Damage from Hits",
      "Take 25% more Damage over time",
    ]);

    // Non-Shaman Bonded lines are never merged into multiline windows and remain stripped
    const wBonded = new Set<string>();
    const modsBonded = extractWeGameItemMods(
      {
        runeMods: ["羁绊：生命上限 +20\n火焰抗性 +12%"],
      },
      "runeMods",
      tr,
      wBonded,
      false,
    );
    assert.deepEqual(modsBonded[0]?.lines, ["+12% to Fire Resistance"]);
    assert.ok([...wBonded].some((w) => w.includes("Shaman-only Bonded")));
  });

  it("recursively translates compound prefixes and rejects inner matches that drop or alter numbers", () => {
    const tr = new WeGameTranslator({
      zhStatTemplates: {
        "增加 {0}% 火焰伤害": "{0}% increased Fire Damage",
        "生命上限 +{0}": "+{0} to maximum Life",
        // Deliberately buggy template that drops {0} -> must be rejected by number-survival guard!
        "损坏测试词缀 {0}": "Broken Stat Without Number",
      },
    });

    assert.equal(
      tr.translateStatLine("左戒指栏位：生命上限 +50").translated,
      "Left ring slot: +50 to maximum Life",
    );
    assert.equal(
      tr.translateStatLine("右边的戒指栏位：增加 24% 火焰伤害").translated,
      "Right ring slot: 24% increased Fire Damage",
    );
    assert.equal(
      tr.translateStatLine("增加的小天赋还获得：生命上限 +12").translated,
      "Added Small Passive Skills grant: +12 to maximum Life",
    );
    assert.equal(
      tr.translateStatLine("范围内的小天赋还获得：增加 8% 火焰伤害").translated,
      "Small Passive Skills in Radius also grant 8% increased Fire Damage",
    );

    // Number-survival guard: inner template lost `42`, so compound recursion refuses it
    const bad = tr.translateStatLine("左戒指栏位：损坏测试词缀 42");
    assert.equal(bad.matched, false);
  });

  it("resolves magic items missing baseType via longest-substring base fallback while blocking <2 CJK noise", () => {
    const tr = new WeGameTranslator({
      validBases: ["Broadhead Quiver", "Hardwood Targe", "Spiked Shield", "Iron Ring"],
      zhToBase: {
        宽矢箭袋: "Broadhead Quiver",
        硬木圆盾: "Hardwood Targe",
        铁戒: "Iron Ring",
        盾: "Spiked Shield", // 1-CJK noise key must be ignored!
      },
    });

    // Magic item without baseType resolves via longest-substring fallback
    const wMagic = new Set<string>();
    const magicText = renderWeGameItemText(
      {
        frameType: 1,
        typeLine: "炽热的 宽矢箭袋 之 迅捷",
        explicitMods: ["火焰抗性 +22%"],
      },
      tr,
      wMagic,
      false,
    );
    assert.equal(wMagic.size, 0);
    assert.ok(magicText.includes("Rarity: MAGIC\nBroadhead Quiver"));

    // 1-CJK noise key `盾` must NEVER cause false match on unknown base
    const noiseRes = tr.translateItemName("未知巨盾", false, true);
    assert.equal(noiseRes.matched, false);

    // Non-magic item (e.g. RARE) with unknown baseType does NOT use substring fallback
    const wRare = new Set<string>();
    renderWeGameItemText(
      {
        frameType: 2,
        name: "测试稀有",
        typeLine: "炽热的 宽矢箭袋",
      },
      tr,
      wRare,
      false,
    );
    assert.ok([...wRare].some((w) => w.includes("Untranslated item base preserved")));
  });

  it("loads offline SSOT Trade2 CN stat patch (The Adorned, Against the Darkness, uniques, and shield/focus bases) without local Data/poe2", () => {
    const store = new GameDataStore();
    const tr = createWeGameTranslatorFromStore(store, undefined, {});

    // Offline unique names (from wegame_cn_stat_patch.json.gz zh_to_unique)
    assert.equal(tr.translateItemName("无生之辱", true).translated, "Morior Invictus");
    assert.equal(tr.translateItemName("艾佐的诗篇", true).translated, "Rondel de Ezo");
    assert.equal(tr.translateItemName("无尽之钻", true).translated, "From Nothing");

    // Offline CN shield/focus/quiver bases (from poe2_craft_l10n.json.gz Trade2 CN alignment)
    assert.equal(tr.translateItemName("宽矢箭袋", false).translated, "Broadhead Quiver");
    assert.equal(tr.translateItemName("枝条法器", false).translated, "Twig Focus");
    assert.equal(
      tr.translateItemName("符文师匠枝条法器", false).translated,
      "Runemastered Twig Focus",
    );
    assert.equal(tr.translateItemName("嵌板轻盾", false).translated, "Plated Buckler");

    // Offline Trade2 CN official runes (from rune_instill_catalog.json.gz)
    assert.equal(
      tr.translateRune("海幽夏的耐热灵核").translated,
      "Hayoxi's Soul Core of Heatproofing",
    );
    assert.equal(tr.translateRune("艾丁的獠牙之遗产").translated, "Legacy of Edyrns Tusks");

    // Offline The Adorned 2-line CN mod via sliding window
    const wAdorned = new Set<string>();
    const adornedMods = extractWeGameItemMods(
      { explicitMods: ["含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 85%"] },
      "explicitMods",
      tr,
      wAdorned,
      false,
    );
    assert.equal(wAdorned.size, 0);
    assert.deepEqual(adornedMods[0]?.lines, [
      "85% increased Effect of Jewel Socket Passive Skills",
      "containing Corrupted Magic Jewels",
    ]);

    // Offline Against the Darkness real Tencent CN mods
    const atdSmall = tr.translateStatLine("范围内的小型天赋同时提供 15 生命上限");
    assert.equal(atdSmall.matched, true);
    assert.equal(
      atdSmall.translated,
      "Small Passive Skills in Radius also grant 15 to maximum Life",
    );
    const atdNotable = tr.translateStatLine("范围内的核心天赋同时提供 12 精魂");
    assert.equal(atdNotable.matched, true);
    assert.equal(atdNotable.translated, "Notable Passive Skills in Radius also grant 12 to Spirit");
  });
});
