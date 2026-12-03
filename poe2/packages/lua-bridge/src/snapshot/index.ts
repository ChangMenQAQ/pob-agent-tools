// SPDX-License-Identifier: GPL-3.0-only
export {
  captureDigest,
  compactDigestSummary,
  diffDigest,
  digestFromStats,
  headlineFromDigest,
} from "./digest.js";
export {
  CORE_STAT_KEYS,
  callBatchOrSequential,
  cleanPointsRecord,
  DEFENCE_SUMMARY_KEYS,
  DERIVED_CACHE_STAT_KEYS,
  extractPointsUsed,
  formatStatDelta,
  formatStatNumber,
  jsonSafeStat,
  OFFENCE_SUMMARY_KEYS,
  parseNumericOrNull,
  safeMinEleMaxHit,
  statFloat,
  stripPobEscapes,
} from "./helpers.js";
export {
  BuildTransaction,
  dropSnapshot,
  fallBackToCode,
  restoreSnapshot,
  supportsCowSnapshot,
  takeSnapshot,
  withCowSnapshot,
} from "./transaction.js";
export type {
  BuildDigest,
  BuildScope,
  BuildSnapshot,
  CowSnapshotOptions,
  CowSnapshotResult,
  DigestDiff,
  HeadlineDigest,
  SnapshotWorker,
  StatDeltaRow,
  VerifyBuildResult,
} from "./types.js";
export { statDrift, verifyBuildRestored } from "./verify.js";
