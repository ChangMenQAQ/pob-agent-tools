// SPDX-License-Identifier: GPL-3.0-only
export {
  isRecord,
  isUnknownArray,
  normalizeLookupKey,
  readStringArray,
  roundDecimals,
} from "@pob4agents/core";

import {
  AppError,
  EXIT_CODES,
  echoArg,
  err,
  isUnknownArray,
  ok,
  type Result,
} from "@pob4agents/core";
import { TRADE2_REALM_HOSTS, type Trade2Realm } from "@pob4agents/schema";

export type Realm = Trade2Realm;

export const REALMS = ["intl", "tw", "cn"] as const;

export interface SecurableTrade2Status {
  readonly option: "securable";
}

export function isRealm(value: string): value is Realm {
  return value === "intl" || value === "tw" || value === "cn";
}

export function parseRealm(raw: string): Result<Realm> {
  const normalized = raw.trim().toLowerCase();
  if (isRealm(normalized)) {
    return ok(normalized);
  }
  return err(
    new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported realm: ${echoArg(raw)} (expected intl|tw|cn)`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    ),
  );
}

export function readNumberArray(obj: Record<string, unknown>, key: string): readonly number[] {
  const val = obj[key];
  if (!isUnknownArray(val)) {
    return [];
  }
  const out: number[] = [];
  for (const item of val) {
    if (typeof item === "number" && Number.isFinite(item)) {
      out.push(item);
    }
  }
  return out;
}

export function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareStringArrays(a: readonly string[], b: readonly string[]): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i += 1) {
    const ai = a[i] ?? "";
    const bi = b[i] ?? "";
    if (ai !== bi) {
      return ai < bi ? -1 : 1;
    }
  }
  return a.length - b.length;
}

export function encodeTrade2SearchUrl(
  realm: Realm,
  league: string,
  payload: Readonly<Record<string, unknown>>,
): string {
  const base = TRADE2_REALM_HOSTS[realm];
  const leagueSeg = encodeURIComponent(league);
  const compact = JSON.stringify(payload);
  const q = encodeURIComponent(compact);
  return `${base}/trade2/search/poe2/${leagueSeg}?q=${q}`;
}

export function makeSecurableStatus(): SecurableTrade2Status {
  return { option: "securable" };
}
