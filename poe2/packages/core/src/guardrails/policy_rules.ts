// SPDX-License-Identifier: GPL-3.0-only
export type DomainGuardrailKind = "R" | "B";

export interface DomainGuardrailRule {
  readonly id: string;
  readonly kind: DomainGuardrailKind;
  readonly title: string;
  readonly enforcement: "hard_block" | "disclosure" | "won_t_do";
  readonly summary: string;
  readonly remediation: string;
}

/**
 * Empirically verified PoE2 domain & non-goal guardrails (`R-01..R-13` and `B-01..B-09`).
 */
export const DOMAIN_GUARDRAIL_RULES: readonly DomainGuardrailRule[] = [
  // R-01 .. R-13: Engine, mechanics & external-data pseudo-requirement red lines
  {
    id: "R-01",
    kind: "R",
    title: "No fabricated Timeless Jewel notable seed LUT",
    enforcement: "hard_block",
    summary:
      "Upstream PoB2 has not implemented notable seed decoding tables for Undying Hate / Heroic Tragedy.",
    remediation: "Report only verified keystone mappings; never fabricate notable seed outcomes.",
  },
  {
    id: "R-02",
    kind: "R",
    title: "No PoE1 placeholder simulation for Sanctify / Double-Corrupt",
    enforcement: "hard_block",
    summary:
      "PoE2 Vaal corruption and Sanctification pools diverge from PoE1; reusing PoE1 placeholders yields false probabilities.",
    remediation: "Only simulate corruption/sanctification backed by verified PoE2 data tables.",
  },
  {
    id: "R-03",
    kind: "R",
    title: "Never invoke GUI M.buy_similar from headless Lua bridge",
    enforcement: "hard_block",
    summary: "Calling desktop GUI browser-open hooks in headless daemon mode deadlocks workers.",
    remediation: "Generate Trade2 queries and URLs strictly via the TS/Python Trade2 modules.",
  },
  {
    id: "R-04",
    kind: "R",
    title: "No hardcoded Charm uptime percentages in boss audits",
    enforcement: "disclosure",
    summary:
      "Charm trigger charges depend heavily on boss phase adds and hit cadence; fixed uptime assumptions inflate EHP.",
    remediation: "Strip inflated Charm uptime assumptions during dehydration audits.",
  },
  {
    id: "R-05",
    kind: "R",
    title: "No subjective scoring of random Tame Beast rare monster mods",
    enforcement: "hard_block",
    summary:
      "Wild rare monster modifier combinations are random and lack complete aura simulation in PoB2.",
    remediation: "Limit companion lookups to base Spirit cost and map location from Spectres.lua.",
  },
  {
    id: "R-06",
    kind: "R",
    title: "Honest [PoB2未模拟] red-card disclosure for unmodeled skills",
    enforcement: "disclosure",
    summary:
      "Skills such as Tempest Bell combos, Meta triggers, or Infernal Cry interactions are not fully simulated in PoB2.",
    remediation: "Emit an explicit unsimulated warning instead of inventing manual multipliers.",
  },
  {
    id: "R-07",
    kind: "R",
    title: "Strict account-security boundary for session cookies",
    enforcement: "hard_block",
    summary:
      "Never solicit passwords or leak cookies; optional local POB2_POESESSID (temporary INTL/TW) and POB2_CN_POESESSID (CN) must obey per-realm host whitelists, env purging, redaction, and automatic L0/Guest degradation.",
    remediation:
      "Route all Trade2 auth exclusively through auth_guard.ts, forbid CLI argv cookie flags, and degrade gracefully on 401/403.",
  },
  {
    id: "R-08",
    kind: "R",
    title: "No Cloudflare-bypassing bulk scraping of poe.ninja/poe2/builds/*",
    enforcement: "hard_block",
    summary: "poe.ninja bulk build index pages are Cloudflare-403 protected.",
    remediation: "Only import explicit user-supplied single character links or share codes.",
  },
  {
    id: "R-09",
    kind: "R",
    title: "No Chinese localization translator for .filter BaseType/Class",
    enforcement: "won_t_do",
    summary:
      "INTL, TW, and CN PoE2 clients all require canonical English BaseType and Class tokens in .filter files.",
    remediation: "Keep .filter tokens strictly in canonical English across all realms.",
  },
  {
    id: "R-10",
    kind: "R",
    title: "No fabricated crafting odds on DropChance=1 placeholder pools",
    enforcement: "disclosure",
    summary:
      "Tablet and Relic modifiers carry DropChance=1 placeholders rather than verified equal spawn weights.",
    remediation:
      "Mark confidence as unmeasured and explicitly disclose that DropChance=1 weights are undisclosed.",
  },
  {
    id: "R-11",
    kind: "R",
    title: "No Orb of Chance EV calculation without published rarity weights",
    enforcement: "hard_block",
    summary: "GGG does not publish T0/T1 unique drop tier weights for Orb of Chance outcomes.",
    remediation: "Refuse to fabricate Orb of Chance expected value.",
  },
  {
    id: "R-12",
    kind: "R",
    title: "No unsourced static Trial of Chaos fatality tier list",
    enforcement: "won_t_do",
    summary: "Trial of Chaos negative modifier lethality depends on build-specific immunities.",
    remediation: "Evaluate hazards against actual build stats rather than static subjective tiers.",
  },
  {
    id: "R-13",
    kind: "R",
    title: "Never label raw datamined boss base damage as zero-error one-shot lines",
    enforcement: "disclosure",
    summary:
      "Actual boss hits depend on map modifiers, phase multipliers, and undisclosed server scaling.",
    remediation: "Present datamined values only with explicit uncertainty caveats.",
  },

  // B-01 .. B-09: Non-goal boundaries (economic arbitrage & filter studio exclusions)
  {
    id: "B-01",
    kind: "B",
    title: "No Alva Currency Exchange spread arbitrage / gold flipping scanner",
    enforcement: "won_t_do",
    summary:
      "Order books fluctuate by the second with thin-book traps and fall outside build analysis.",
    remediation: "Use official CDN Currency Exchange snapshots strictly for build/craft valuation.",
  },
  {
    id: "B-02",
    kind: "B",
    title: "No market-wide profit crafting / niche competition scanner",
    enforcement: "won_t_do",
    summary: "The tool answers how to craft or buy a specific build item, not market flipping.",
    remediation: "Use targeted Buy-vs-Craft evaluation for the user's build slot only.",
  },
  {
    id: "B-03",
    kind: "B",
    title: "No subjective divines-per-hour farming strategy leaderboard",
    enforcement: "won_t_do",
    summary:
      "Hourly profit rankings rely on hidden drop rates and personal clear speed that rot after hotfixes.",
    remediation:
      "Limit tablet plan to deterministic mechanic synergy and build survivability warnings.",
  },
  {
    id: "B-04",
    kind: "B",
    title: "No boss ticket vs chase-unique EV gambling calculator",
    enforcement: "won_t_do",
    summary: "Boss exclusive drop rates are unpublished and roll-dependent (false precision).",
    remediation: "Avoid fabricating boss-run expected value.",
  },
  {
    id: "B-05",
    kind: "B",
    title: "No unthrottled stash-tab mass pricing or market mover spam",
    enforcement: "won_t_do",
    summary:
      "Unthrottled bulk Trade2 queries breach GGG 30/300s rate limits and risk 30m timeouts.",
    remediation: "Respect Trade2 rate-limit headers and degrade to L0 shortlinks under load.",
  },
  {
    id: "B-06",
    kind: "B",
    title: "No full from-scratch loot filter generator",
    enforcement: "won_t_do",
    summary: "NeverSink / FilterBlade are the established ecosystem standards for full filters.",
    remediation: "Direct users to FilterBlade / NeverSink for full loot filters.",
  },
  {
    id: "B-07",
    kind: "B",
    title: "No loot filter visual restyling / theme studio",
    enforcement: "won_t_do",
    summary: "Visual color theme studios are unrelated to deterministic build calculation.",
    remediation: "Out of scope for the CLI.",
  },
  {
    id: "B-08",
    kind: "B",
    title: "No audio synthesizer or custom filter voicepack generator",
    enforcement: "won_t_do",
    summary: "WAV/MP3 sound synthesis falls outside build engineering tooling.",
    remediation: "Out of scope for the CLI.",
  },
  {
    id: "B-09",
    kind: "B",
    title: "No filter doctor/healer IDE or interactive HTML ground-drop preview",
    enforcement: "won_t_do",
    summary: "Filter IDE repair and HTML ground preview belong to dedicated filter tools.",
    remediation: "Out of scope for the CLI.",
  },
] as const;

const RULE_BY_ID: ReadonlyMap<string, DomainGuardrailRule> = new Map(
  DOMAIN_GUARDRAIL_RULES.map((rule) => [rule.id.toUpperCase(), rule]),
);

export function lookupGuardrailRule(id: string): DomainGuardrailRule | null {
  return RULE_BY_ID.get(id.trim().toUpperCase()) ?? null;
}

export function getGuardrailRulesByKind(kind: DomainGuardrailKind): readonly DomainGuardrailRule[] {
  return DOMAIN_GUARDRAIL_RULES.filter((rule) => rule.kind === kind);
}
