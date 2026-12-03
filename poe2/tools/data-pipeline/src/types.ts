// SPDX-License-Identifier: GPL-3.0-only
export const TRADE2_REALMS = ["intl", "tw", "cn"] as const;
export type Trade2Realm = (typeof TRADE2_REALMS)[number];

export const TRADE2_ENDPOINTS = ["leagues", "items", "stats"] as const;
export type Trade2Endpoint = (typeof TRADE2_ENDPOINTS)[number];

export const REALM_BASE_URLS: Readonly<Record<Trade2Realm, string>> = {
  intl: "https://www.pathofexile.com",
  tw: "https://pathofexile.tw",
  cn: "https://poe.game.qq.com",
} as const;

export interface Trade2LeagueEntry {
  readonly id: string;
  readonly realm?: string;
  readonly text?: string;
}

export interface Trade2LeaguesDoc {
  readonly result: readonly Trade2LeagueEntry[];
}

export interface Trade2ItemFlags {
  readonly unique?: boolean;
}

export interface Trade2ItemEntry {
  readonly type: string;
  readonly text?: string;
  readonly name?: string;
  readonly flags?: Trade2ItemFlags;
}

export interface Trade2ItemGroup {
  readonly id: string;
  readonly label: string;
  readonly entries: readonly Trade2ItemEntry[];
}

export interface Trade2ItemsDoc {
  readonly result: readonly Trade2ItemGroup[];
}

export interface Trade2StatEntry {
  readonly id: string;
  readonly text: string;
  readonly type: string;
}

export interface Trade2StatGroup {
  readonly id: string;
  readonly label: string;
  readonly entries: readonly Trade2StatEntry[];
}

export interface Trade2StatsDoc {
  readonly result: readonly Trade2StatGroup[];
}

export interface RealmMetadataBundle {
  readonly realm: Trade2Realm;
  readonly leagues: Trade2LeaguesDoc;
  readonly items: Trade2ItemsDoc;
  readonly stats: Trade2StatsDoc;
}

export interface RealmFingerprint {
  readonly realm: Trade2Realm;
  readonly sha256: string;
  readonly leaguesCount: number;
  readonly defaultLeague: string | null;
  readonly itemCount: number;
  readonly tabletBases: readonly string[];
  readonly uniqueTabletCount: number;
  readonly statGroupCounts: Readonly<Record<string, number>>;
  readonly totalStats: number;
}

export interface SnapshotFingerprint {
  readonly dir: string;
  readonly overallSha256: string;
  readonly realms: Readonly<Record<Trade2Realm, RealmFingerprint>>;
  readonly resolvedIntents: Readonly<Record<string, string | null>>;
  readonly brokenIntents: readonly string[];
  readonly resolvedWaystoneIntents?: Readonly<Record<string, string | null>>;
  readonly brokenWaystoneIntents?: readonly string[];
  readonly resolvedCraftCoreIntents?: Readonly<Record<string, string | null>>;
  readonly brokenCraftCoreIntents?: readonly string[];
}

export interface RealmDriftDiff {
  readonly realm: Trade2Realm;
  readonly changed: boolean;
  readonly addedTabletBases: readonly string[];
  readonly removedTabletBases: readonly string[];
  readonly addedStatIds: readonly string[];
  readonly removedStatIds: readonly string[];
  readonly baselineSha256: string;
  readonly candidateSha256: string;
}

export interface SnapshotDriftReport {
  readonly drifted: boolean;
  readonly baselineDir: string;
  readonly candidateDir: string;
  readonly baselineSha256: string;
  readonly candidateSha256: string;
  readonly realms: Readonly<Record<Trade2Realm, RealmDriftDiff>>;
  readonly newlyBrokenIntents: readonly string[];
  readonly recoveredIntents: readonly string[];
  readonly candidateBrokenIntents: readonly string[];
  readonly newlyBrokenWaystoneIntents?: readonly string[];
  readonly newlyBrokenCraftCoreIntents?: readonly string[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
