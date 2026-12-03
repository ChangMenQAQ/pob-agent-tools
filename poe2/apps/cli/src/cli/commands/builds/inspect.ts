// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import {
  isRecord,
  isTruthyEnv,
  isUnknownArray,
  normalizePoe2EquipmentSlot,
  readBooleanOr,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import type { DaemonRpcParams } from "@pob4agents/schema";
import { callDaemon } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";

function resolveTarget(
  parsed: ReturnType<typeof parseSubFlags>,
  env: Readonly<NodeJS.ProcessEnv>,
): string {
  return resolveTargetSlot(parsed.strings.get("--target") ?? parsed.strings.get("--slot"), env);
}

export function formatSummaryMarkdown(res: Readonly<Record<string, unknown>>): string {
  const build = isRecord(res.build) ? res.build : {};
  const def = isRecord(res.defence) ? res.defence : {};
  const cls = readStringOr(build, "className", "Unknown");
  const asc = readStringOr(build, "ascendClassName", "");
  const lvl = readNumberOr(build, "level", 1);
  const dpsKey = readStringOr(res, "primaryDpsKey", "CombinedDPS");
  const dps = readNumberOr(res, "primaryDps", 0);
  const ehp = readNumberOr(res, "totalEhp", 0);
  const life = readNumberOr(res, "life", 0);
  const spirit = readNumberOr(res, "spirit", 0);
  const fRes = readNumberOr(def, "FireResist", 0);
  const cRes = readNumberOr(def, "ColdResist", 0);
  const lRes = readNumberOr(def, "LightningResist", 0);
  const chRes = readNumberOr(def, "ChaosResist", 0);

  const lines = [
    `### PoE2 Build Summary — ${cls}${asc ? ` (${asc})` : ""} Lv${lvl}`,
    `- ${dpsKey}: **${dps.toFixed(1)}** | TotalEHP: **${ehp.toFixed(1)}** | Life: **${life.toFixed(0)}** | Spirit: **${spirit.toFixed(0)}**`,
    `- Resists: Fire ${fRes}% / Cold ${cRes}% / Lightning ${lRes}% / Chaos ${chRes}%`,
  ];
  const warns: readonly unknown[] = isUnknownArray(res.warnings) ? res.warnings : [];
  for (const w of warns) {
    if (typeof w === "string" && w.length > 0) {
      lines.push(`- [warning] ${w}`);
    }
  }
  return lines.join("\n");
}

function formatRedTextBanner(rawGate: unknown): string | null {
  if (!isRecord(rawGate) || readBooleanOr(rawGate, "required", false) !== true) {
    return null;
  }
  const coreCount = readNumberOr(rawGate, "coreCount", 0);
  const gateKey = readStringOr(rawGate, "gateKey", "");
  if (coreCount <= 0 || gateKey.length === 0) {
    return null;
  }
  return `> **[RED-TEXT-GATE]** 检测到 ${coreCount} 条核心红字/未模拟机制未计入 PoB2 面板（gateKey=\`${gateKey}\`）；优化/换装/改天赋/市集推荐前请先向用户确认保护范围（详见下方红字清单）；未获用户明确回复前严禁跑下游优化或自填 \`--red-text-ack\`。`;
}

function formatRedTextEntryLine(entry: unknown, tag: string): string | null {
  if (!isRecord(entry)) {
    return null;
  }
  const slot = readStringOr(entry, "slot");
  const sourceName = readStringOr(entry, "sourceName", "Unknown");
  const label = slot.length > 0 ? `${slot} / ${sourceName}` : sourceName;
  const line = readStringOr(entry, "line");
  const summary = readStringOr(entry, "impactSummary");
  const extraFlags: string[] = [];
  if (readBooleanOr(entry, "demotedFromCore", false)) {
    extraFlags.push("溢出降级");
  }
  const untranslatedCount = readNumberOr(entry, "untranslatedLineCount", 0);
  if (untranslatedCount > 0) {
    extraFlags.push(`${untranslatedCount}条未译`);
  }
  const flagSuffix = extraFlags.length > 0 ? ` [${extraFlags.join(" / ")}]` : "";
  return `- [${tag}] ${label}${flagSuffix}: ${line}${summary.length > 0 ? ` — ${summary}` : ""}`;
}

function formatUnsupportedModsMarkdown(raw: unknown): string {
  if (!isRecord(raw)) {
    return "";
  }
  const core = isUnknownArray(raw.coreSuspects) ? raw.coreSuspects : [];
  const impactful = isUnknownArray(raw.impactful) ? raw.impactful : [];
  const lowRel = isUnknownArray(raw.lowRelevance) ? raw.lowRelevance : null;
  const lowCount = readNumberOr(raw, "lowRelevanceCount", 0);
  const filteredCount = readNumberOr(raw, "filteredLowNoiseCount", 0);

  if (core.length === 0 && impactful.length === 0 && lowCount === 0) {
    return "";
  }

  const lines = [
    "#### PoB2 红字 / 未模拟影响清单",
    `- 核心待确认: **${core.length}** | 中度影响: **${impactful.length}** | 低相关（非激活武器组）: **${lowCount}** | 已过滤低噪: ${filteredCount}`,
  ];
  for (const item of core) {
    const formatted = formatRedTextEntryLine(item, "CORE");
    if (formatted !== null) {
      lines.push(formatted);
    }
  }
  for (const item of impactful.slice(0, 15)) {
    const formatted = formatRedTextEntryLine(item, "IMPACT");
    if (formatted !== null) {
      lines.push(formatted);
    }
  }
  if (impactful.length > 15) {
    lines.push(`- ... 其余 ${impactful.length - 15} 条中度红字请用 \`--json\` 查看`);
  }
  if (lowRel !== null && lowRel.length > 0) {
    for (const item of lowRel.slice(0, 15)) {
      const formatted = formatRedTextEntryLine(item, "LOW");
      if (formatted !== null) {
        lines.push(formatted);
      }
    }
  } else if (lowCount > 0) {
    lines.push(`- 另有 ${lowCount} 条非激活武器组低相关词条已折叠（传 \`--all-red\` 展开）。`);
  }
  const prompts = isUnknownArray(raw.confirmPrompts) ? raw.confirmPrompts : [];
  for (const p of prompts) {
    if (typeof p === "string" && p.length > 0) {
      lines.push(`- [待确认] ${p}`);
    }
  }
  const guardrail = readStringOr(raw, "guardrailNotice");
  if (guardrail.length > 0) {
    lines.push(`- [红线] ${guardrail}`);
  }
  return lines.join("\n");
}

export function formatAuditMarkdown(
  res: Readonly<Record<string, unknown>>,
  options: { readonly includeBanner?: boolean } = {},
): string {
  const resAudit = isRecord(res.resistances) ? res.resistances : {};
  const policy = readStringOr(resAudit, "policy", "cap_plus_overcap_buffer_no_equalization");
  const findings: readonly unknown[] = isUnknownArray(res.findings) ? res.findings : [];
  const sections: string[] = [];
  if (options.includeBanner !== false) {
    const banner = formatRedTextBanner(res.redTextGate);
    if (banner !== null) {
      sections.push(banner);
    }
  }
  const lines = [
    `### PoE2 Deep Audit | Resistance Policy: \`${policy}\` | Findings: ${findings.length}`,
  ];
  const redTextSection = formatUnsupportedModsMarkdown(res.unsupportedMods);
  if (redTextSection.length > 0) {
    lines.push("", redTextSection, "");
  }
  for (const item of findings.slice(0, 25)) {
    if (!isRecord(item)) continue;
    const sev = readStringOr(item, "severity", "info").toUpperCase();
    const cat = readStringOr(item, "category", "audit");
    const msg = readStringOr(item, "message", "");
    lines.push(`- [${sev} ${cat}] ${msg}`);
  }
  const quest = isRecord(res.questRewards) ? res.questRewards : null;
  if (quest !== null && isUnknownArray(quest.missedRewards) && quest.missedRewards.length > 0) {
    lines.push(`- Missed campaign quest rewards: ${quest.missedRewards.length}`);
  }
  const mana = isRecord(res.manaSustainability) ? res.manaSustainability : null;
  if (mana !== null && typeof mana.firstOomLevelDelta === "number") {
    lines.push(`- Mana OOM curve: first OOM at +${mana.firstOomLevelDelta} gem level(s)`);
  }
  sections.push(lines.join("\n"));
  return sections.join("\n\n");
}

async function handleSummaryCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(ctx.subArgs, { strings: ["--target", "--slot"] }, "summary");
  const target = resolveTarget(parsed, ctx.env);
  const res = await callDaemon(
    "summary",
    { target },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(ctx, res, formatSummaryMarkdown(res));
}

async function handleAuditCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--all-red"],
      strings: ["--target", "--slot", "--overcap", "--chaos-floor"],
    },
    "audit",
  );
  const target = resolveTarget(parsed, ctx.env);
  const overcap = parseIntFlag(parsed.strings.get("--overcap"), "--overcap", {
    min: 0,
    max: 100,
    fallback: 15,
  });
  const chaosFloor = parseIntFlag(parsed.strings.get("--chaos-floor"), "--chaos-floor", {
    min: -60,
    max: 90,
    fallback: 0,
  });
  const allRed = parsed.booleans.get("--all-red") === true;
  const res = await callDaemon(
    "audit",
    { target, overcap, chaos_floor: chaosFloor, ...(allRed ? { all_red: true } : {}) },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(ctx, res, formatAuditMarkdown(res));
}

async function handleDiagnoseCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: 1,
      booleans: ["--clipboard", "--node-power", "--all-red"],
      strings: ["--target", "--slot", "--overcap", "--chaos-floor", "--file"],
    },
    "diagnose",
  );

  const target = resolveTarget(parsed, ctx.env);
  const overcap = parseIntFlag(parsed.strings.get("--overcap"), "--overcap", {
    min: 0,
    max: 100,
    fallback: 15,
  });
  const chaosFloor = parseIntFlag(parsed.strings.get("--chaos-floor"), "--chaos-floor", {
    min: -60,
    max: 90,
    fallback: 0,
  });
  const includeNodePower = parsed.booleans.get("--node-power") === true;
  const allRed = parsed.booleans.get("--all-red") === true;

  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const fileFlag = parsed.strings.get("--file");
  const inlinePos = parsed.positionals[0];

  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const rpcParams: DaemonRpcParams<"diagnose"> = {
    target,
    overcap,
    chaos_floor: chaosFloor,
    node_power: includeNodePower,
    ...(allRed ? { all_red: true } : {}),
    ...(isOffline ? { offline: true } : {}),
  };

  if (useClipboard || fileFlag !== undefined || inlinePos !== undefined) {
    const resolvedInput = resolveCliInput({
      inline: inlinePos,
      filePath: fileFlag,
      useClipboard,
      cwd: ctx.cwd,
      io: ctx.io,
      platform: ctx.options.platform,
      clipboardRunner: ctx.options.clipboardRunner,
    });
    const isJsonFile =
      !resolvedInput.fromClipboard &&
      resolvedInput.sourceLabel.toLowerCase().endsWith(".json") &&
      fs.existsSync(resolvedInput.sourceLabel);
    rpcParams.source = isJsonFile ? resolvedInput.sourceLabel : resolvedInput.content;
    rpcParams.sourceLabel =
      resolvedInput.sourceLabel !== "inline" &&
      resolvedInput.sourceLabel !== "stdin" &&
      !resolvedInput.fromClipboard
        ? path.basename(resolvedInput.sourceLabel)
        : resolvedInput.sourceLabel;
  }

  const res = await callDaemon("diagnose", rpcParams, {
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    platform: ctx.options.platform,
  });
  const summaryRec = isRecord(res.summary) ? res.summary : {};
  const auditRec = isRecord(res.audit) ? res.audit : {};
  const banner = formatRedTextBanner(res.redTextGate ?? auditRec.redTextGate);
  const mdParts = [
    ...(banner !== null ? [banner] : []),
    formatSummaryMarkdown(summaryRec),
    formatAuditMarkdown(auditRec, { includeBanner: false }),
  ];
  return emitCommandOutput(ctx, res, mdParts.join("\n\n"));
}

async function handleItemsCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--include-raw"],
      strings: ["--slot", "--target"],
    },
    "items",
  );
  const rawSlot = parsed.strings.get("--slot");
  const canonSlot =
    rawSlot !== undefined && rawSlot.trim().length > 0
      ? normalizePoe2EquipmentSlot(rawSlot, { command: "items" })
      : undefined;
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const res = await callDaemon(
    "items",
    {
      target,
      ...(canonSlot !== undefined ? { slot: canonSlot } : {}),
      include_raw: parsed.booleans.get("--include-raw") === true,
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const items: readonly unknown[] = isUnknownArray(res.items) ? res.items : [];
  const lines = [`### Equipped PoE2 Items (slot=${canonSlot ?? "all"}, count=${items.length})`];
  for (const it of items.slice(0, 30)) {
    if (!isRecord(it)) continue;
    lines.push(
      `- #${String(it.id ?? "?")} ${readStringOr(it, "name", readStringOr(it, "baseName", "Item"))}`,
    );
  }
  return emitCommandOutput(ctx, res, lines.join("\n"));
}

async function handleSkillsCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(ctx.subArgs, { strings: ["--target", "--slot"] }, "skills");
  const target = resolveTarget(parsed, ctx.env);
  const res = await callDaemon(
    "skills",
    { target },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const groups: readonly unknown[] = isUnknownArray(res.groups) ? res.groups : [];
  const mainIdx = readNumberOr(res, "mainSocketGroup", 1);
  const lines = [`### PoE2 Skill Groups (main=#${mainIdx}, total=${groups.length})`];
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (!isRecord(g)) continue;
    const marker = i + 1 === mainIdx ? "*" : " ";
    lines.push(
      `- [${marker}#${i + 1}] ${readStringOr(g, "label", "Skill Group")} (enabled=${String(g.enabled ?? true)})`,
    );
  }
  return emitCommandOutput(ctx, res, lines.join("\n"));
}

async function handleConfigCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(ctx.subArgs, { strings: ["--target", "--slot"] }, "config");
  const target = resolveTarget(parsed, ctx.env);
  const res = await callDaemon(
    "config_list",
    { target },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const inputs = isRecord(res.inputs) ? res.inputs : {};
  const customMods = readStringOr(res, "customMods");
  const lines = [
    `### PoB2 Configuration (inputs=${Object.keys(inputs).length})`,
    ...(customMods.length > 0 ? [`- Custom Mods:\n${customMods}`] : ["- Custom Mods: (none)"]),
  ];
  return emitCommandOutput(ctx, res, lines.join("\n"));
}

export function registerInspectCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "summary",
    summary: "Show PoE2 build headline summary (DPS, EHP, Life, Spirit, Resists, version stamp).",
    usage: "[--target main|compare]",
    handler: handleSummaryCommand,
  });

  registry.register({
    name: "diagnose",
    summary:
      "One-shot PoE2 build diagnosis (optional <source>/--clipboard load + summary + deep audit + notes).",
    usage:
      "[<source>] [--clipboard] [--target main|compare] [--overcap 15] [--chaos-floor 0] [--node-power] [--all-red]",
    handler: handleDiagnoseCommand,
  });

  registry.register({
    name: "audit",
    summary:
      "Run PoE2 deep audit (4-dim dehydration, red-text/unsimulated triage, QuestRewards, Lineage conflicts, OOM curve, Vaal limbs).",
    usage: "[--target main|compare] [--overcap 15] [--chaos-floor 0] [--all-red]",
    handler: handleAuditCommand,
  });

  registry.register({
    name: "items",
    summary: "Inspect equipped PoE2 items and slots.",
    usage: "[--slot <slot>] [--include-raw] [--target main|compare]",
    handler: handleItemsCommand,
  });

  registry.register({
    name: "skills",
    summary: "Inspect PoE2 skill groups, gems, and weapon-set bindings.",
    usage: "[--target main|compare]",
    handler: handleSkillsCommand,
  });

  registry.register({
    name: "config",
    summary: "Inspect PoB2 Configuration toggles and custom modifiers.",
    usage: "[--target main|compare]",
    handler: handleConfigCommand,
  });
}
