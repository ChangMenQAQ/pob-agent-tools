// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  alignTrade2InstillsCnNames,
  alignTrade2ItemsCnNames,
  alignTrade2StaticCnNames,
  buildTrade2CnStatPatch,
  compileSsotArtifacts,
  emitSsotBundle,
  loadTrade2CnOverlayDir,
  lookupStaticCnName,
  type Trade2ItemsInput,
  type Trade2StaticDoc,
  type Trade2StatsDoc,
} from "../src/index.js";

describe("Trade2 CN dual-source alignment (static, items, instills, and 0/1-# stat patch)", () => {
  it("aligns /static runes/soul cores/idols 1:1 by id with apostrophe normalization and skips DNT/sep", () => {
    const intlStatic: Trade2StaticDoc = {
      result: [
        {
          id: "Runes",
          label: "Runes",
          entries: [
            { id: "sep", text: "Runes" },
            { id: "iron-rune", text: "Iron Rune" },
            { id: "soul-core-of-ticaba", text: "Soul Core of Ticaba" },
            { id: "legacy-of-edyrns-tusks", text: "Legacy of Edyrn's Tusks" },
            { id: "dnt-rune", text: "[DNT] Playtest Rune" },
          ],
        },
      ],
    };
    const cnStatic: Trade2StaticDoc = {
      result: [
        {
          id: "Runes",
          label: "符文",
          entries: [
            { id: "sep", text: "符文" },
            { id: "iron-rune", text: "钢铁符文" },
            { id: "soul-core-of-ticaba", text: "提卡巴的灵核" },
            { id: "legacy-of-edyrns-tusks", text: "艾丁的獠牙之遗产" },
            { id: "dnt-rune", text: "[DNT] 测试符文" },
          ],
        },
      ],
    };

    const aligned = alignTrade2StaticCnNames(intlStatic, cnStatic);
    assert.equal(aligned.alignedCount, 3);
    assert.equal(lookupStaticCnName(aligned, "Iron Rune"), "钢铁符文");
    assert.equal(lookupStaticCnName(aligned, "Soul Core of Ticaba"), "提卡巴的灵核");
    assert.equal(lookupStaticCnName(aligned, "Legacy of Edyrns Tusks"), "艾丁的獠牙之遗产");
    assert.equal(lookupStaticCnName(aligned, "[DNT] Playtest Rune"), undefined);
  });

  it("aligns /items exact groups, quivers, active RF/RM shield families, and singleton uniques fail-closed", () => {
    const intlItems: Trade2ItemsInput = {
      result: [
        {
          id: "flask",
          label: "Flasks",
          entries: [{ type: "Sapphire Charm" }, { type: "Antidote Charm" }],
        },
        {
          id: "armour",
          label: "Armour",
          entries: [
            { type: "Broadhead Quiver" },
            { type: "Fire Quiver" },
            { type: "Twig Focus" },
            { type: "Runeforged Twig Focus" },
            { type: "Runemastered Twig Focus" },
            { type: "Wreath Focus" }, // Legacy inactive root (no RF/RM) -> skipped!
            { type: "Plated Buckler" },
            { type: "Runeforged Plated Buckler" },
            { type: "Runemastered Plated Buckler" },
            { type: "Plated Buckler", name: "Rondel de Ezo", flags: { unique: true } },
          ],
        },
      ],
    };
    const cnItems: Trade2ItemsInput = {
      result: [
        {
          id: "flask",
          label: "药剂",
          entries: [{ type: "蓝玉咒符" }, { type: "解毒咒符" }],
        },
        {
          id: "armour",
          label: "护甲",
          entries: [
            { type: "宽矢箭袋" },
            { type: "火灵箭袋" },
            { type: "枝条法器" },
            { type: "符文枝条法器" },
            { type: "符文师匠枝条法器" },
            { type: "嵌板轻盾" },
            { type: "符文嵌板轻盾" },
            { type: "符文师匠嵌板轻盾" },
            { type: "嵌板轻盾", name: "艾佐的诗篇", flags: { unique: true } },
          ],
        },
      ],
    };

    const aligned = alignTrade2ItemsCnNames(intlItems, cnItems);
    assert.equal(aligned.baseEnToCn.get("Sapphire Charm"), "蓝玉咒符");
    assert.equal(aligned.baseEnToCn.get("Broadhead Quiver"), "宽矢箭袋");
    assert.equal(aligned.baseEnToCn.get("Twig Focus"), "枝条法器");
    assert.equal(aligned.baseEnToCn.get("Runeforged Twig Focus"), "符文枝条法器");
    assert.equal(aligned.baseEnToCn.get("Runemastered Twig Focus"), "符文师匠枝条法器");
    assert.equal(aligned.baseEnToCn.has("Wreath Focus"), false);
    assert.equal(aligned.baseEnToCn.get("Plated Buckler"), "嵌板轻盾");
    assert.equal(aligned.uniqueEnToCn.get("Rondel de Ezo"), "艾佐的诗篇");
  });

  it("aligns instills from Trade2 enchant stats including Lightning Storm and reports official CN homonyms", () => {
    const cnStats: Trade2StatsDoc = {
      result: [
        {
          id: "enchant",
          label: "Enchant",
          entries: [
            { id: "enchant.stat_2954116742|60878", text: "配置 闪电风暴", type: "enchant" },
            { id: "enchant.stat_2954116742|64525", text: "配置 活靶子", type: "enchant" },
            { id: "enchant.stat_2954116742|12906", text: "配置 活靶子", type: "enchant" },
            { id: "enchant.stat_2954116742|23362", text: "配置 如履薄冰", type: "enchant" },
            { id: "enchant.stat_2954116742|19722", text: "配置 如履薄冰", type: "enchant" },
          ],
        },
      ],
    };

    const aligned = alignTrade2InstillsCnNames(cnStats, [
      { nodeId: 60878, name: "Lightning Storm" },
      { nodeId: 64525, name: "Easy Target" },
      { nodeId: 12906, name: "Sitting Duck" },
      { nodeId: 23362, name: "Slippery Ice" },
      { nodeId: 19722, name: "Thin Ice" },
    ]);

    assert.equal(aligned.alignedCount, 5);
    assert.equal(aligned.nodeIdToCn.get(60878), "闪电风暴");
    assert.equal(aligned.duplicateZhCn.length, 2);
    assert.deepEqual(
      aligned.duplicateZhCn.map((d) => ({ zhCn: d.zhCn, names: d.names })),
      [
        { zhCn: "如履薄冰", names: ["Slippery Ice", "Thin Ice"] },
        { zhCn: "活靶子", names: ["Easy Target", "Sitting Duck"] },
      ],
    );
  });

  it("hard-rejects >=2 # templates (reversed-slot red line), literal shadows, pseudo stats, and contradictions while keeping 0/1-# multiline", () => {
    const intlStats: Trade2StatsDoc = {
      result: [
        {
          id: "pseudo",
          label: "Pseudo",
          entries: [{ id: "pseudo.total_life", text: "+# total to maximum Life", type: "pseudo" }],
        },
        {
          id: "explicit",
          label: "Explicit",
          entries: [
            // RED LINE: >= 2 `#` MUST be rejected!
            {
              id: "explicit.stat_two_hash_reversed",
              text: "Totems have #% increased Life per # Strength in Radius",
              type: "explicit",
            },
            {
              id: "explicit.stat_two_hash_range",
              text: "Adds # to # Fire Damage",
              type: "explicit",
            },
            // Hash count mismatch MUST be rejected
            {
              id: "explicit.stat_mismatch",
              text: "#% increased Fire Damage",
              type: "explicit",
            },
            // Valid 1-# multiline (The Adorned)
            {
              id: "explicit.stat_461663422",
              text: "#% increased Effect of Jewel Socket Passive Skills\ncontaining Corrupted Magic Jewels",
              type: "explicit",
            },
            // Valid 1-# with (Local) scope disambiguator stripped
            {
              id: "explicit.stat_local_armour",
              text: "#% increased Armour (Local)",
              type: "explicit",
            },
            // Parameterized vs literal shadow (literal 200% must NEVER enter)
            {
              id: "explicit.stat_kb_param",
              text: "#% increased Knockback Distance",
              type: "explicit",
            },
            {
              id: "explicit.stat_kb_lit",
              text: "200% increased Knockback Distance",
              type: "explicit",
            },
            // Starting point class contradiction MUST be rejected
            {
              id: "explicit.stat_split_bad",
              text: "This Jewel's Socket has 25% increased effect per Allocated Passive Skill between it and your chosen Class's starting point from the Warrior's starting point",
              type: "explicit",
            },
            // Non-element contradiction MUST be rejected
            {
              id: "explicit.stat_non_cold_bad",
              text: "Deal no Non-Cold damage",
              type: "explicit",
            },
            // Allocates skipped (handled by instills/passives)
            {
              id: "explicit.stat_2954116742|60878",
              text: "Allocates Lightning Storm",
              type: "explicit",
            },
          ],
        },
      ],
    };

    const cnStats: Trade2StatsDoc = {
      result: [
        {
          id: "pseudo",
          label: "伪属性",
          entries: [{ id: "pseudo.total_life", text: "总生命上限 +#", type: "pseudo" }],
        },
        {
          id: "explicit",
          label: "词缀",
          entries: [
            {
              id: "explicit.stat_two_hash_reversed",
              text: "范围内每配置 # 点力量，图腾生命提高 #%",
              type: "explicit",
            },
            {
              id: "explicit.stat_two_hash_range",
              text: "附加 # 至 # 点火焰伤害",
              type: "explicit",
            },
            {
              id: "explicit.stat_mismatch",
              text: "火焰伤害提高",
              type: "explicit",
            },
            {
              id: "explicit.stat_461663422",
              text: "含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 #%",
              type: "explicit",
            },
            {
              id: "explicit.stat_local_armour",
              text: "护甲提高 #% (区域)",
              type: "explicit",
            },
            {
              id: "explicit.stat_kb_param",
              text: "击退距离提高 #%",
              type: "explicit",
            },
            {
              id: "explicit.stat_kb_lit",
              text: "击退距离提高 200%",
              type: "explicit",
            },
            {
              id: "explicit.stat_split_bad",
              text: "距离游侠起始点每配置 1 点天赋提高 25% 效果",
              type: "explicit",
            },
            {
              id: "explicit.stat_non_cold_bad",
              text: "不造成冰霜伤害",
              type: "explicit",
            },
            {
              id: "explicit.stat_2954116742|60878",
              text: "配置 闪电风暴",
              type: "explicit",
            },
          ],
        },
      ],
    };

    const patch = buildTrade2CnStatPatch(intlStats, cnStats);
    assert.equal(patch.rejectedMultiHashCount, 2);
    assert.equal(patch.rejectedHashMismatchCount, 1);
    assert.equal(patch.rejectedLiteralShadowCount, 1);
    assert.equal(patch.statCount, 3);
    assert.equal(patch.multilineCount, 1);
    assert.equal(
      patch.templates["含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 #%"],
      "#% increased Effect of Jewel Socket Passive Skills\ncontaining Corrupted Magic Jewels",
    );
    assert.equal(patch.templates["护甲提高 #%"], "#% increased Armour");
    assert.equal(patch.templates["击退距离提高 #%"], "#% increased Knockback Distance");
    assert.equal(patch.templates["击退距离提高 200%"], undefined);
    assert.equal(patch.templates["范围内每配置 # 点力量，图腾生命提高 #%"], undefined);
    assert.equal(patch.templates["附加 # 至 # 点火焰伤害"], undefined);
    assert.equal(patch.templates.不造成冰霜伤害, undefined);
    assert.equal(patch.templates["总生命上限 +#"], undefined);
  });

  it("normalizes missing '+' after also grant, have, and bonded: clauses in Trade2 CN stat patch", () => {
    const intlStats: Trade2StatsDoc = {
      result: [
        {
          id: "explicit",
          label: "Explicit",
          entries: [
            {
              id: "explicit.stat_atd_life",
              text: "Small Passive Skills in Radius also grant # to maximum Life",
              type: "explicit",
            },
            {
              id: "explicit.stat_atd_fire_res",
              text: "Notable Passive Skills in Radius also grant #% to Fire Resistance",
              type: "explicit",
            },
            {
              id: "explicit.stat_allies_chaos",
              text: "You and Allies in your Presence have #% to Chaos Resistance",
              type: "explicit",
            },
            {
              id: "rune.stat_bonded_es",
              text: "Bonded: # to maximum Energy Shield",
              type: "rune",
            },
            {
              id: "rune.stat_bonded_frenzy",
              text: "Bonded: # to Maximum Frenzy Charges",
              type: "rune",
            },
          ],
        },
      ],
    };
    const cnStats: Trade2StatsDoc = {
      result: [
        {
          id: "explicit",
          label: "词缀",
          entries: [
            {
              id: "explicit.stat_atd_life",
              text: "范围内的小型天赋同时提供 # 生命上限",
              type: "explicit",
            },
            {
              id: "explicit.stat_atd_fire_res",
              text: "范围内的核心天赋同时提供 #% 火焰抗性",
              type: "explicit",
            },
            {
              id: "explicit.stat_allies_chaos",
              text: "你和在场的友军混沌抗性 #%",
              type: "explicit",
            },
            {
              id: "rune.stat_bonded_es",
              text: "羁绊： # 能量护盾上限",
              type: "rune",
            },
            {
              id: "rune.stat_bonded_frenzy",
              text: "羁绊： 狂怒球数量上限 #",
              type: "rune",
            },
          ],
        },
      ],
    };

    const patch = buildTrade2CnStatPatch(intlStats, cnStats);
    assert.equal(patch.statCount, 5);
    assert.equal(
      patch.templates["范围内的小型天赋同时提供 # 生命上限"],
      "Small Passive Skills in Radius also grant +# to maximum Life",
    );
    assert.equal(
      patch.templates["范围内的核心天赋同时提供 #% 火焰抗性"],
      "Notable Passive Skills in Radius also grant +#% to Fire Resistance",
    );
    assert.equal(
      patch.templates["你和在场的友军混沌抗性 #%"],
      "You and Allies in your Presence have +#% to Chaos Resistance",
    );
    assert.equal(patch.templates["羁绊： # 能量护盾上限"], "Bonded: +# to maximum Energy Shield");
    assert.equal(
      patch.templates["羁绊： 狂怒球数量上限 #"],
      "Bonded: +# to Maximum Frenzy Charges",
    );

    const spellingPatch = buildTrade2CnStatPatch(
      {
        result: [
          {
            id: "explicit",
            label: "Explicit",
            entries: [
              {
                id: "explicit.stat_runic_ward_overflow",
                text: "Runic Ward recovery can Overflow maximum Runic Ward",
                type: "explicit",
              },
            ],
          },
        ],
      },
      {
        result: [
          {
            id: "explicit",
            label: "词缀",
            entries: [
              {
                id: "explicit.stat_runic_ward_overflow",
                text: "符文结界回复可溢出符文结界上限",
                type: "explicit",
              },
            ],
          },
        ],
      },
    );
    assert.equal(
      spellingPatch.templates.符文结界回复可溢出符文结界上限,
      "Runic Ward recovery can can Overflow maximum Runic Ward",
    );
  });

  it("throws descriptive errors when --trade2-cn-dir is missing or incomplete", () => {
    const missingDir = path.join(os.tmpdir(), `pob2-nonexistent-trade2-cn-${process.pid}`);
    assert.throws(
      () => loadTrade2CnOverlayDir(missingDir),
      /--trade2-cn-dir directory does not exist/,
    );

    const incompleteDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-incomplete-trade2-cn-"));
    try {
      fs.writeFileSync(path.join(incompleteDir, "intl_static.json"), '{"result":[]}', "utf8");
      assert.throws(
        () => loadTrade2CnOverlayDir(incompleteDir),
        /missing required Trade2 snapshot file\(s\): cn_static\.json/,
      );
    } finally {
      fs.rmSync(incompleteDir, { recursive: true, force: true });
    }
  });

  it("emits wegame_cn_stat_patch.json.gz through compileSsotArtifacts + emitSsotBundle within budget", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ssot-cn-patch-"));
    try {
      const staticCn = alignTrade2StaticCnNames(
        { result: [{ id: "Runes", entries: [{ id: "iron-rune", text: "Iron Rune" }] }] },
        { result: [{ id: "Runes", entries: [{ id: "iron-rune", text: "钢铁符文" }] }] },
      );
      const statPatch = buildTrade2CnStatPatch(
        {
          result: [
            {
              id: "rune",
              label: "Rune",
              entries: [{ id: "rune.stat_1", text: "+#% to Fire Resistance", type: "rune" }],
            },
          ],
        },
        {
          result: [
            {
              id: "rune",
              label: "符文",
              entries: [{ id: "rune.stat_1", text: "火焰抗性 +#%", type: "rune" }],
            },
          ],
        },
      );
      const compiled = compileSsotArtifacts({
        patch: "0.5.5",
        generatedAt: "2026-12-06T00:00:00Z",
        bases: [],
        runes: [
          {
            id: "iron_rune",
            name: "Iron Rune",
            kind: "Rune",
            isSocketBound: false,
            reqLevel: 1,
            slots: { weapon: ["20% increased Physical Damage"] },
          },
        ],
        gems: [],
        emotions: [],
        excludedJewelEmotions: [],
        spiritSupports: [],
        misc: null,
        tree: null,
        questRewards: [],
        spectres: [],
        trade2CnOverlay: { staticCn, statPatch },
      });

      assert.equal(compiled.wegameRunesGems.runes[0]?.[1], "钢铁符文");
      assert.equal(compiled.runeInstillCatalog.runes[0]?.zh_cn, "钢铁符文");
      assert.ok(compiled.wegameCnStatPatch !== null);
      assert.equal(compiled.wegameCnStatPatch.max_placeholders, 1);

      emitSsotBundle(tmpDir, compiled, "0.5.5", "0_5", "2026-12-06T00:00:00Z");
      const patchGz = path.join(tmpDir, "wegame_cn_stat_patch.json.gz");
      assert.equal(fs.existsSync(patchGz), true);
      const roundTrip: unknown = JSON.parse(
        zlib.gunzipSync(fs.readFileSync(patchGz)).toString("utf8"),
      );
      assert.equal(
        typeof roundTrip === "object" &&
          roundTrip !== null &&
          "max_placeholders" in roundTrip &&
          roundTrip.max_placeholders === 1,
        true,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
