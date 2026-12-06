// SPDX-License-Identifier: GPL-3.0-only

import {
  type Pob2QuestReward,
  Pob2QuestRewardSchema,
  type Pob2Spectre,
  Pob2SpectreSchema,
  parseWithSchema,
} from "../schemas.js";
import {
  isLuaTable,
  type LuaValue,
  luaBoolean,
  luaNumber,
  luaString,
  luaStringArray,
  parseLuaIndexedTable,
  parseLuaReturnTable,
} from "./lua_reader.js";

function parseActNumber(raw: LuaValue | string | undefined): number {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    return raw;
  }
  if (typeof raw === "string") {
    const match = /(\d+)/.exec(raw);
    if (match?.[1] !== undefined) {
      return Number.parseInt(match[1], 10);
    }
  }
  return 0;
}

function inferRewardType(rewardText: string, questPoints: number | undefined): string {
  if (questPoints !== undefined && questPoints > 0) {
    return "Passive";
  }
  const lower = rewardText.toLowerCase();
  if (lower.includes("spirit")) {
    return "Spirit";
  }
  if (lower.includes("passive") || lower.includes("skill point")) {
    return "Passive";
  }
  if (lower.includes("resistance")) {
    return "Resistance";
  }
  if (lower.includes("life") || lower.includes("mana")) {
    return "LifeMana";
  }
  if (lower.includes("charm")) {
    return "Charm";
  }
  return "Attribute";
}

function extractEntriesMap(source: string, indexedVar: string): Readonly<Record<string, LuaValue>> {
  const indexed = parseLuaIndexedTable(source, indexedVar);
  if (Object.keys(indexed).length > 0) {
    return indexed;
  }
  return parseLuaReturnTable(source).entries;
}

function buildQuestRewardRow(
  entries: Readonly<Record<string, LuaValue>>,
  fallbackAct: number,
  fallbackType: string | undefined,
  fallbackArea: string | undefined,
  formatVersion: "legacy" | "act_type_area_1_0",
  indexHint: string,
): Pob2QuestReward {
  const act = parseActNumber(entries.Act ?? entries.act ?? fallbackAct);
  const description = luaString(entries.Description) ?? luaString(entries.description);
  const area = luaString(entries.Area) ?? luaString(entries.area) ?? fallbackArea ?? "";
  const info = luaString(entries.Info) ?? luaString(entries.info);
  const stat = luaString(entries.Stat) ?? luaString(entries.stat);
  const questPoints = luaNumber(entries.questPoints);
  const optionsRaw = luaStringArray(entries.Options ?? entries.options);
  const options = optionsRaw.length > 0 ? optionsRaw : undefined;
  const areaLevel = luaNumber(entries.AreaLevel) ?? luaNumber(entries.areaLevel);
  const useConfig = luaBoolean(entries.useConfig);

  const explicitReward = luaString(entries.Reward) ?? luaString(entries.reward);
  const reward =
    explicitReward ??
    stat ??
    (options !== undefined ? options.map((o) => o.replace(/\s+/g, " ").trim()).join(" | ") : "") ??
    "";
  const quest = luaString(entries.Quest) ?? luaString(entries.quest) ?? info ?? description ?? area;
  const rewardType =
    luaString(entries.Type) ??
    luaString(entries.type) ??
    fallbackType ??
    inferRewardType(reward, questPoints);
  const amount = luaNumber(entries.Amount) ?? luaNumber(entries.amount) ?? questPoints;
  const isPermanent = luaBoolean(entries.Permanent) ?? luaBoolean(entries.permanent) ?? true;
  const id =
    luaString(entries.id) ??
    `act${act}:${rewardType}:${area}:${quest}${description !== undefined ? `:${description}` : ""}`;

  return parseWithSchema(
    Pob2QuestRewardSchema,
    {
      id,
      act,
      rewardType,
      area,
      quest,
      reward,
      isPermanent,
      formatVersion,
      ...(description !== undefined ? { description } : {}),
      ...(info !== undefined ? { info } : {}),
      ...(stat !== undefined ? { stat } : {}),
      ...(amount !== undefined ? { amount } : {}),
      ...(questPoints !== undefined ? { questPoints } : {}),
      ...(options !== undefined ? { options } : {}),
      ...(areaLevel !== undefined ? { areaLevel } : {}),
      ...(useConfig !== undefined ? { useConfig } : {}),
    },
    `QuestRewards.lua[${indexHint}]`,
  );
}

export function parseQuestRewardsLua(source: string): Pob2QuestReward[] {
  const tbl = parseLuaReturnTable(source);
  const out: Pob2QuestReward[] = [];

  for (let i = 0; i < tbl.array.length; i += 1) {
    const row = tbl.array[i];
    if (!isLuaTable(row)) {
      throw new Error(`Invalid QuestRewards.lua array row at index ${i}`);
    }
    const has10Shape =
      row.entries.Act !== undefined ||
      row.entries.Type !== undefined ||
      row.entries.Area !== undefined;
    out.push(
      buildQuestRewardRow(
        row.entries,
        0,
        undefined,
        undefined,
        has10Shape ? "act_type_area_1_0" : "legacy",
        `row#${i}`,
      ),
    );
  }

  for (const [actKey, actVal] of Object.entries(tbl.entries)) {
    const actNum = parseActNumber(actKey);
    if (!isLuaTable(actVal)) {
      continue;
    }
    for (const [typeKey, typeVal] of Object.entries(actVal.entries)) {
      if (!isLuaTable(typeVal)) {
        continue;
      }
      for (const [areaKey, areaVal] of Object.entries(typeVal.entries)) {
        if (!isLuaTable(areaVal)) {
          continue;
        }
        if (areaVal.array.length > 0) {
          for (let j = 0; j < areaVal.array.length; j += 1) {
            const sub = areaVal.array[j];
            if (isLuaTable(sub)) {
              out.push(
                buildQuestRewardRow(
                  sub.entries,
                  actNum,
                  typeKey,
                  areaKey,
                  "act_type_area_1_0",
                  `${actKey}.${typeKey}.${areaKey}#${j}`,
                ),
              );
            }
          }
        } else {
          out.push(
            buildQuestRewardRow(
              areaVal.entries,
              actNum,
              typeKey,
              areaKey,
              "act_type_area_1_0",
              `${actKey}.${typeKey}.${areaKey}`,
            ),
          );
        }
      }
    }
  }

  out.sort((a, b) => a.act - b.act || a.id.localeCompare(b.id));
  return out;
}

export function parseSpectresLua(source: string): Pob2Spectre[] {
  const rawMap = extractEntriesMap(source, "minions");
  const out: Pob2Spectre[] = [];

  for (const [monsterTypeId, rawVal] of Object.entries(rawMap)) {
    if (!isLuaTable(rawVal)) {
      throw new Error(`Invalid Spectres.lua entry '${monsterTypeId}': expected Lua table`);
    }
    const e = rawVal.entries;
    const spiritCost =
      luaNumber(e.spiritCost) ??
      luaNumber(e.spectreReservation) ??
      luaNumber(e.reservation) ??
      luaNumber(e.cost);
    if (spiritCost === undefined) {
      // Skip monster entries without numeric reservation rather than aborting the pipeline
      // or fabricating a synthetic 0 Spirit cost against Pob2SpectreSchema.
      continue;
    }

    const companionCost = luaNumber(e.companionReservation);
    const areas = [
      ...luaStringArray(e.areas),
      ...luaStringArray(e.spawnAreas),
      ...luaStringArray(e.spawnLocation),
      ...luaStringArray(e.areaList),
    ];
    const skills = [...luaStringArray(e.skillList), ...luaStringArray(e.skills)];
    const monsterTags = luaStringArray(e.monsterTags);
    const monsterCategory = luaString(e.monsterCategory);
    const categoryLower = (monsterCategory ?? "").toLowerCase();
    const tameable =
      luaBoolean(e.tameable) ??
      luaBoolean(e.isBeast) ??
      (categoryLower.includes("beast") || companionCost !== undefined);
    const bindable = luaBoolean(e.bindable) ?? true;

    out.push(
      parseWithSchema(
        Pob2SpectreSchema,
        {
          id: monsterTypeId,
          name: luaString(e.name) ?? "",
          monsterTypeId,
          spiritCost,
          ...(companionCost !== undefined ? { companionCost } : {}),
          ...(monsterCategory !== undefined ? { monsterCategory } : {}),
          ...(monsterTags.length > 0 ? { monsterTags } : {}),
          lifeMultiplier: luaNumber(e.life) ?? 1,
          damageMultiplier: luaNumber(e.damage) ?? 1,
          damageSpread: luaNumber(e.damageSpread) ?? 0.2,
          attackTime: luaNumber(e.attackTime) ?? 1,
          areas: [...new Set(areas)].sort(),
          skills: [...new Set(skills)],
          tameable,
          bindable,
        },
        `Spectres.lua[${monsterTypeId}]`,
      ),
    );
  }

  out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return out;
}
