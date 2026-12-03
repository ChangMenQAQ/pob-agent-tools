// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { compareCommandResults } from "../comparator.js";
import {
  type CommandRunResult,
  INTENTIONAL_TIGHTENING_RULES,
  isRecord,
  type ParityCheckRecord,
  type ParityPaths,
  type ParityTarget,
} from "../types.js";
import type { OracleSnapshotKey } from "./snapshots.js";
import { runCommandAsync } from "./targets.js";

export type OracleResultProvider = (
  key: OracleSnapshotKey,
  label: string,
  args: readonly string[],
  timeoutMs?: number,
) => Promise<CommandRunResult>;

function readFirstPrefix(
  json: unknown,
): { modId: string; displayTier: number; resolved: boolean } | null {
  if (!isRecord(json) || !Array.isArray(json.prefixes) || json.prefixes.length === 0) {
    return null;
  }
  const p = json.prefixes[0];
  if (
    !isRecord(p) ||
    typeof p.modId !== "string" ||
    typeof p.displayTier !== "number" ||
    typeof p.resolved !== "boolean"
  ) {
    return null;
  }
  return { modId: p.modId, displayTier: p.displayTier, resolved: p.resolved };
}

async function runBoth(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
  key: OracleSnapshotKey,
  label: string,
  args: readonly string[],
  timeoutMs = 30_000,
): Promise<{ readonly oracleRes: CommandRunResult; readonly candRes: CommandRunResult }> {
  const [oracleRes, candRes] = await Promise.all([
    getOracle(key, label, args, timeoutMs),
    runCommandAsync(candidate.buildCommand(args), {
      cwd: paths.repoRoot,
      env: candidate.env,
      timeoutMs,
    }),
  ]);
  return { oracleRes, candRes };
}

async function runTgTs1InlineTightening(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
): Promise<ParityCheckRecord | null> {
  const chaosDoc: unknown = JSON.parse(fs.readFileSync(paths.chaosPayloadsPath, "utf8"));
  const chaosCases = isRecord(chaosDoc) && Array.isArray(chaosDoc.cases) ? chaosDoc.cases : [];
  const c23 = chaosCases.find((c) => isRecord(c) && c.id === "C23");
  const c23Payload = isRecord(c23) && isRecord(c23.payload) ? c23.payload : null;
  const inlineInput = typeof c23Payload?.inlineInput === "string" ? c23Payload.inlineInput : "";
  const sentinel = typeof c23Payload?.sentinel === "string" ? c23Payload.sentinel : "";
  if (inlineInput.length <= 4096) {
    return null;
  }
  const res = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.tightening_tg_ts1_inline_guard",
    "craft inspect <C23.inlineInput> --json",
    ["craft", "inspect", inlineInput, "--json"],
  );
  const cmp = compareCommandResults(res.oracleRes, res.candRes, {
    intentionalTightening: {
      ...INTENTIONAL_TIGHTENING_RULES.TG_TS1_INLINE_INPUT_GUARD,
      requireZeroEchoOf: sentinel,
    },
  });
  return {
    name: "oracle.tightening_tg_ts1_inline_guard",
    passed: cmp.passed,
    skipped: false,
    detail: cmp.passed
      ? `IntentionalTightening [${cmp.tighteningApplied}] passed: TS rejected >4096-char bare inline (POE2-INPUT-TOO-LARGE, zero echo)`
      : cmp.diffs.map((d) => d.detail).join(" | "),
    diffs: cmp.diffs,
  };
}

async function runEmpirical34Improvements(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
  tmpDir: string,
): Promise<ParityCheckRecord[]> {
  const checks: ParityCheckRecord[] = [];

  // #34-B1: CN 44% vs 174% tier resolution
  const cn44 = path.join(tmpDir, "oracle_34_b1_44.txt");
  const cn174 = path.join(tmpDir, "oracle_34_b1_174.txt");
  fs.writeFileSync(
    cn44,
    "稀 有 度: 稀有\n测试弓\nWarmonger Bow\n--------\n物品等级: 82\n--------\n物理伤害提高 44%\n",
    "utf8",
  );
  fs.writeFileSync(
    cn174,
    "稀 有 度: 稀有\n测试弓\nWarmonger Bow\n--------\n物品等级: 82\n--------\n物理伤害提高 174%\n",
    "utf8",
  );
  const b1Low = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.improvement_34_b1_low",
    "craft inspect --file <cn44> --json",
    ["craft", "inspect", "--file", cn44, "--json"],
  );
  const b1High = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.improvement_34_b1_high",
    "craft inspect --file <cn174> --json",
    ["craft", "inspect", "--file", cn174, "--json"],
  );
  const cmpB1 = compareCommandResults(b1Low.oracleRes, b1Low.candRes, {
    intentionalTightening: {
      ...INTENTIONAL_TIGHTENING_RULES.EMPIRICAL_34_B1_CN_NUMERIC_TIERS,
      assertCandidate: (candLow) => {
        const pLow = readFirstPrefix(candLow.json);
        const pHigh = readFirstPrefix(b1High.candRes.json);
        if (pLow === null || pHigh === null || !pLow.resolved || !pHigh.resolved) {
          return ["Candidate failed to resolve CN physical damage rolls"];
        }
        if (pLow.modId === pHigh.modId || pLow.displayTier === pHigh.displayTier) {
          return [
            `Candidate collapsed 44% and 174% to same tier (${pLow.modId}/T${pLow.displayTier})`,
          ];
        }
        return [];
      },
    },
  });
  checks.push({
    name: "oracle.improvement_34_b1_cn_tiers",
    passed: cmpB1.passed,
    skipped: false,
    detail: cmpB1.passed
      ? `IntentionalTightening [${cmpB1.tighteningApplied}] passed: TS resolved distinct tiers for 44% vs 174% CN bow`
      : cmpB1.diffs.map((d) => d.detail).join(" | "),
    diffs: cmpB1.diffs,
  });

  // #34-B2: Tencent CN prefix `该装备的物理伤害提高 145%`
  const b2File = path.join(tmpDir, "oracle_34_b2.txt");
  fs.writeFileSync(
    b2File,
    "稀 有 度: 稀有\n测试弓\nWarmonger Bow\n--------\n物品等级: 82\n--------\n该装备的物理伤害提高 145%\n",
    "utf8",
  );
  const b2 = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.improvement_34_b2",
    "craft inspect --file <cn_tencent_prefix> --json",
    ["craft", "inspect", "--file", b2File, "--json"],
  );
  const cmpB2 = compareCommandResults(b2.oracleRes, b2.candRes, {
    intentionalTightening: {
      ...INTENTIONAL_TIGHTENING_RULES.EMPIRICAL_34_B2_CN_TENCENT_PREFIX,
      assertCandidate: (cand) => {
        const pref = readFirstPrefix(cand.json);
        if (pref === null || !pref.resolved || pref.modId.startsWith("Unresolved_")) {
          return ["Candidate failed to resolve Tencent prefix '该装备的物理伤害提高 145%'"];
        }
        return [];
      },
    },
  });
  checks.push({
    name: "oracle.improvement_34_b2_tencent_prefix",
    passed: cmpB2.passed,
    skipped: false,
    detail: cmpB2.passed
      ? `IntentionalTightening [${cmpB2.tighteningApplied}] passed: TS normalized Tencent prefix without Unresolved_0`
      : cmpB2.diffs.map((d) => d.detail).join(" | "),
    diffs: cmpB2.diffs,
  });

  // #34-B6: CN official tablet base `驱灵仪式石板`
  const b6File = path.join(tmpDir, "oracle_34_b6.txt");
  fs.writeFileSync(
    b6File,
    "物 品 类 别: 碑牌\n稀 有 度: 稀有\nRitual Tablet\n驱灵仪式石板\n--------\n物品等级: 82\n--------\n地图包含 2 个额外的稀有宝箱\n",
    "utf8",
  );
  const b6 = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.improvement_34_b6",
    "craft inspect --file <cn_ritual_tablet> --json",
    ["craft", "inspect", "--file", b6File, "--json"],
  );
  const cmpB6 = compareCommandResults(b6.oracleRes, b6.candRes, {
    intentionalTightening: {
      ...INTENTIONAL_TIGHTENING_RULES.EMPIRICAL_34_B6_OFFICIAL_TABLET_BASES,
      assertCandidate: (cand) => {
        if (!isRecord(cand.json) || cand.json.baseSlug !== "Ritual_Tablet") {
          return [
            `Expected baseSlug='Ritual_Tablet', got ${isRecord(cand.json) ? String(cand.json.baseSlug) : "null"}`,
          ];
        }
        return [];
      },
    },
  });
  checks.push({
    name: "oracle.improvement_34_b6_cn_tablet_base",
    passed: cmpB6.passed,
    skipped: false,
    detail: cmpB6.passed
      ? `IntentionalTightening [${cmpB6.tighteningApplied}] passed: TS resolved 驱灵仪式石板 -> Ritual_Tablet (Oracle rc=${b6.oracleRes.exitCode})`
      : cmpB6.diffs.map((d) => d.detail).join(" | "),
    diffs: cmpB6.diffs,
  });

  // #34-B3: Expert Hexer's Robe stale-base warning
  const b3File = path.join(tmpDir, "oracle_34_b3.txt");
  fs.writeFileSync(
    b3File,
    "Rarity: RARE\nDoom Shell\nExpert Hexer's Robe\n--------\nItem Level: 82\n--------\n120% increased Energy Shield\n+90 to maximum Life\n",
    "utf8",
  );
  const b3 = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.improvement_34_b3",
    "craft inspect --file <expert_hexer_robe> --json",
    ["craft", "inspect", "--file", b3File, "--json"],
  );
  const cmpB3 = compareCommandResults(b3.oracleRes, b3.candRes, {
    intentionalTightening: {
      ...INTENTIONAL_TIGHTENING_RULES.EMPIRICAL_34_B3_STALE_BASE_WARNING,
      assertCandidate: (cand) => {
        if (!isRecord(cand.json) || !isRecord(cand.json.staleBaseWarning)) {
          return ["Expected non-null staleBaseWarning on Expert Hexer's Robe"];
        }
        return [];
      },
    },
  });
  checks.push({
    name: "oracle.improvement_34_b3_stale_base",
    passed: cmpB3.passed,
    skipped: false,
    detail: cmpB3.passed
      ? `IntentionalTightening [${cmpB3.tighteningApplied}] passed: TS emitted structured staleBaseWarning on Expert Hexer's Robe`
      : cmpB3.diffs.map((d) => d.detail).join(" | "),
    diffs: cmpB3.diffs,
  });

  return checks;
}

export async function runTighteningAndEmpiricalDiffs(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
  tmpDir: string,
): Promise<ParityCheckRecord[]> {
  const checks: ParityCheckRecord[] = [];
  const tg1 = await runTgTs1InlineTightening(paths, getOracle, candidate);
  if (tg1 !== null) {
    checks.push(tg1);
  }
  checks.push(...(await runEmpirical34Improvements(paths, getOracle, candidate, tmpDir)));
  return checks;
}
