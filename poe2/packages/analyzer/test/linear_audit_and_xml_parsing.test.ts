// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { auditLineageSupportConflicts } from "../src/audit/l2_quest_lineage.js";
import { detectQualityBreakpoints } from "../src/audit/quality_breakpoints.js";
import { auditCampaignQuestRewards } from "../src/audit/quest_rewards.js";
import { parseXmlAttributes } from "../src/xml_utils.js";

describe("@pob4agents/analyzer linear audit and XML attribute parsing", () => {
  it("strips Support suffix linearly in lineage and quality breakpoint audits", () => {
    const longSpaces = `custom${" ".repeat(20_000)}x`;
    const lineage = auditLineageSupportConflicts([
      {
        enabled: true,
        gems: [
          { enabled: true, nameSpec: "Rakiata's Flow   Support" },
          { enabled: true, nameSpec: longSpaces },
        ],
      },
      {
        enabled: true,
        gems: [{ enabled: true, nameSpec: "Rakiata's Flow" }],
      },
    ]);
    assert.equal(lineage.conflicts.length, 1);
    assert.equal(lineage.conflicts[0]?.kind, "lineage_limit_1_conflict");

    const bp = detectQualityBreakpoints(
      [{ enabled: true, gems: [{ enabled: true, nameSpec: longSpaces, quality: 0 }] }],
      {
        qualityRules: [
          {
            gemPattern: "spark",
            exactGemName: `Spark${" ".repeat(20_000)}Support`,
            statLabel: "+1 Projectile",
            valuePerQuality: 0.2,
          },
        ],
      },
    );
    assert.equal(bp.gemsInspected, 1);
  });

  it("parses skill point quest bonuses linearly on multiline and adversarial stat text", () => {
    const audit = auditCampaignQuestRewards(
      { vars: {} },
      {
        questMetadata: [
          {
            key: "questAct1SkillPoints",
            act: "Act 1",
            area: "Clearfell",
            stat: "+2 to Weapon Set Passive Skill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questMultilineSkillPoints",
            act: "Act 1",
            area: "Ogham",
            stat: "+2\nto Skill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questMultilinePassiveSkillPoints",
            act: "Act 2",
            area: "Keth",
            stat: "+1\nto Passive\nSkill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questSeparateLineNonMatch",
            act: "Act 2",
            area: "Spire",
            stat: "+3\nto Fire Resistance\nSkill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questSecondPlusSameLineMultiline",
            act: "Act 2",
            area: "Valley",
            stat: "+1 to Strength and +2\nto Skill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questAdversarialNewlineRuns",
            act: "Act 3",
            area: "Canyon",
            stat: `${"+0\n".repeat(20_000)}skill point`,
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questAdversarialSpaces",
            act: "Act 2",
            area: "Desert",
            stat: `+0 ${" ".repeat(20_000)}`,
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questAdversarialPlusRuns",
            act: "Act 3",
            area: "Marsh",
            stat: "+0 ".repeat(15_000),
            useConfig: true,
            isPermanent: true,
          },
        ],
      },
    );
    assert.equal(audit.missingSkillPointsTotal, 7);
    assert.equal(audit.checkedCount, 8);
  });

  it("parses XML attributes linearly on normal headers and long unclosed identifier runs", () => {
    const attrs = parseXmlAttributes(
      ' level="95" className="Witch" __proto__="ignored" treeVersion = "0_5" ',
    );
    assert.equal(attrs.level, "95");
    assert.equal(attrs.className, "Witch");
    assert.equal(attrs.treeVersion, "0_5");
    assert.equal(Object.hasOwn(attrs, "__proto__"), false);

    const longIdent = "A".repeat(20_000);
    assert.deepEqual(Object.keys(parseXmlAttributes(longIdent)), []);
  });
});
