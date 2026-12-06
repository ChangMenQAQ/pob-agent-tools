// SPDX-License-Identifier: GPL-3.0-only
import { parseColonHeaderValue } from "@pob4agents/core";

export const CASTER_TYPES: ReadonlySet<string> = new Set(["wand", "staff", "sceptre"]);

export const MARTIAL_WEAPON_TYPES: ReadonlySet<string> = new Set([
  "bow",
  "crossbow",
  "quarterstaff",
  "warstaff",
  "one hand mace",
  "two hand mace",
  "spear",
  "talisman",
  "one hand sword",
  "two hand sword",
  "one hand axe",
  "two hand axe",
  "claw",
  "dagger",
  "flail",
  "weapon",
]);

export const ARMOUR_TYPES: ReadonlySet<string> = new Set([
  "helmet",
  "body armour",
  "gloves",
  "boots",
  "shield",
  "buckler",
  "focus",
  "armour",
]);

const ITEM_TYPE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/quartersta(?:ff|ves)/, "quarterstaff"],
  [/sceptre/, "sceptre"],
  [/wand/, "wand"],
  [/\b(?:staff|staves)\b/, "staff"],
  [/crossbow/, "crossbow"],
  [/bow/, "bow"],
  [/buckler/, "buckler"],
  [/shield/, "shield"],
  [/focus/, "focus"],
  [/spear/, "spear"],
  [/talisman/, "talisman"],
  [/\b(?:two[- ]hand(?:ed)?\s+maces?|2h\s+maces?)\b/, "two hand mace"],
  [/mace/, "one hand mace"],
  [/\b(?:two[- ]hand(?:ed)?\s+swords?|2h\s+swords?|greatswords?)\b/, "two hand sword"],
  [
    /\b(?:one[- ]hand(?:ed)?\s+swords?|1h\s+swords?|broadswords?|longswords?|shortswords?|swords?)\b/,
    "one hand sword",
  ],
  [
    /\b(?:two[- ]hand(?:ed)?\s+axes?|2h\s+axes?|greataxes?|battleaxes?|poleaxes?)\b/,
    "two hand axe",
  ],
  [
    /\b(?:one[- ]hand(?:ed)?\s+axes?|1h\s+axes?|handaxes?|broadaxes?|waraxes?|axes?)\b/,
    "one hand axe",
  ],
  [/\bdaggers?\b/, "dagger"],
  [/\bclaws?\b/, "claw"],
  [/\bflails?\b/, "flail"],
  [/helmet|helm/, "helmet"],
  [/boots/, "boots"],
  [/gloves/, "gloves"],
  [/body armour|coat|robe|jacket|armour/, "body armour"],
];

export function matchItemTypeInText(textLow: string): string {
  if (textLow.length === 0) {
    return "";
  }
  for (const [pattern, mapped] of ITEM_TYPE_RULES) {
    if (pattern.test(textLow)) {
      return mapped;
    }
  }
  return "";
}

export function inferItemTypeFromText(rawText: string, baseLow: string): string {
  for (const line of rawText.split(/\r?\n/)) {
    const itemClass = parseColonHeaderValue(line, "Item Class");
    if (itemClass !== null) {
      const fromClass = matchItemTypeInText(itemClass.toLowerCase());
      if (fromClass.length > 0) {
        return fromClass;
      }
      break;
    }
  }
  const fromBase = matchItemTypeInText(baseLow);
  if (fromBase.length > 0) {
    return fromBase;
  }
  return matchItemTypeInText(rawText.toLowerCase());
}
