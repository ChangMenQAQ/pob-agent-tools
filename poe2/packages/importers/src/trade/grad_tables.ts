// SPDX-License-Identifier: GPL-3.0-only
export const ARMOUR_SLOTS: ReadonlySet<string> = new Set([
  "body armour",
  "helmet",
  "gloves",
  "boots",
  "weapon 2",
]);

export const WEAPON_SLOTS: ReadonlySet<string> = new Set(["weapon 1", "weapon 1 swap"]);

export const ATTACK_FLAT_SLOTS: ReadonlySet<string> = new Set([
  "gloves",
  "ring 1",
  "ring 2",
  "ring 3",
  "weapon 2",
]);

export const GEM_LEVEL_SLOTS: ReadonlySet<string> = new Set([
  "weapon 1",
  "weapon 2",
  "weapon 1 swap",
  "weapon 2 swap",
  "amulet",
  "helmet",
  "gloves",
]);

/**
 * Forbidden stat IDs that must NEVER be emitted into Weighted Sum:
 * - `explicit.stat_1898978455`: Monster Damage Penetrates #% Elemental Resistances (CN mistranslation trap!)
 * - `explicit.stat_518292764`: #% to Critical Hit Chance (base crit, non-linear with inc crit!)
 * - `explicit.stat_210067635`: #% increased Attack Speed (Local weapon speed, non-linear!)
 */
export const FORBIDDEN_WEIGHTED_STAT_IDS: ReadonlySet<string> = new Set([
  "explicit.stat_1898978455",
  "explicit.stat_518292764",
  "explicit.stat_210067635",
]);

export interface GemLevelRule {
  readonly id: string;
  readonly requiredTags: readonly string[];
  readonly allowedSlots: readonly string[];
  readonly priority: number;
}

export const GEM_LEVEL_RULES: readonly GemLevelRule[] = [
  {
    id: "explicit.stat_2162097452",
    requiredTags: ["minion"],
    allowedSlots: ["weapon 1", "helmet", "amulet"],
    priority: 100,
  },
  {
    id: "explicit.stat_591105508",
    requiredTags: ["spell", "fire"],
    allowedSlots: ["weapon 1", "weapon 2"],
    priority: 95,
  },
  {
    id: "explicit.stat_2254480358",
    requiredTags: ["spell", "cold"],
    allowedSlots: ["weapon 1", "weapon 2"],
    priority: 95,
  },
  {
    id: "explicit.stat_1545858329",
    requiredTags: ["spell", "lightning"],
    allowedSlots: ["weapon 1", "weapon 2"],
    priority: 95,
  },
  {
    id: "explicit.stat_4226189338",
    requiredTags: ["spell", "chaos"],
    allowedSlots: ["weapon 1", "weapon 2"],
    priority: 95,
  },
  {
    id: "explicit.stat_1600707273",
    requiredTags: ["spell", "physical"],
    allowedSlots: ["weapon 1", "weapon 2"],
    priority: 95,
  },
  {
    id: "explicit.stat_124131830",
    requiredTags: ["spell"],
    allowedSlots: ["weapon 1", "weapon 2", "amulet"],
    priority: 85,
  },
  {
    id: "explicit.stat_9187492",
    requiredTags: ["melee"],
    allowedSlots: ["weapon 1", "gloves", "amulet"],
    priority: 90,
  },
  {
    id: "explicit.stat_1202301673",
    requiredTags: ["projectile"],
    allowedSlots: ["weapon 1", "weapon 2", "gloves", "amulet"],
    priority: 90,
  },
  {
    id: "explicit.stat_3035140377",
    requiredTags: ["attack"],
    allowedSlots: ["weapon 1", "weapon 2", "gloves", "amulet"],
    priority: 80,
  },
  {
    id: "explicit.stat_599749213",
    requiredTags: ["fire"],
    allowedSlots: ["weapon 1", "weapon 2", "amulet"],
    priority: 60,
  },
  {
    id: "explicit.stat_1078455967",
    requiredTags: ["cold"],
    allowedSlots: ["weapon 1", "weapon 2", "amulet"],
    priority: 60,
  },
  {
    id: "explicit.stat_1147690586",
    requiredTags: ["lightning"],
    allowedSlots: ["weapon 1", "weapon 2", "amulet"],
    priority: 60,
  },
  {
    id: "explicit.stat_67169579",
    requiredTags: ["chaos"],
    allowedSlots: ["weapon 1", "weapon 2", "amulet"],
    priority: 60,
  },
  {
    id: "explicit.stat_805298720",
    requiredTags: ["curse"],
    allowedSlots: ["weapon 1", "weapon 2", "amulet"],
    priority: 70,
  },
  {
    id: "explicit.stat_1992191903",
    requiredTags: ["mark"],
    allowedSlots: ["weapon 1", "weapon 2", "amulet"],
    priority: 70,
  },
  {
    id: "explicit.stat_2901213448",
    requiredTags: ["elemental"],
    allowedSlots: ["weapon 1", "weapon 2"],
    priority: 55,
  },
  {
    id: "explicit.stat_4283407333",
    requiredTags: [],
    allowedSlots: ["amulet"],
    priority: 50,
  },
];

export const RESIST_STAT_IDS: Readonly<Record<"Fire" | "Cold" | "Lightning" | "Chaos", string>> = {
  Fire: "pseudo.pseudo_total_fire_resistance",
  Cold: "pseudo.pseudo_total_cold_resistance",
  Lightning: "pseudo.pseudo_total_lightning_resistance",
  Chaos: "pseudo.pseudo_total_chaos_resistance",
};

export const ATTR_STAT_IDS: Readonly<Record<"Str" | "Dex" | "Int", string>> = {
  Str: "pseudo.pseudo_total_strength",
  Dex: "pseudo.pseudo_total_dexterity",
  Int: "pseudo.pseudo_total_intelligence",
};

export function defaultCategoryForSlot(slotLow: string): string | undefined {
  const map: Readonly<Record<string, string>> = {
    "body armour": "armour.chest",
    helmet: "armour.helmet",
    gloves: "armour.gloves",
    boots: "armour.boots",
    amulet: "accessory.amulet",
    "ring 1": "accessory.ring",
    "ring 2": "accessory.ring",
    "ring 3": "accessory.ring",
    belt: "accessory.belt",
  };
  return map[slotLow];
}
