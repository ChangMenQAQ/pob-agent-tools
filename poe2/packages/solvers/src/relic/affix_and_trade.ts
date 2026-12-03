// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, err, ok, ownValue, type Result } from "@pob4agents/core";
import { encodeTrade2SearchUrl, makeSecurableStatus, type Realm } from "../shared/guards.js";
import {
  RELIC_R10_DISCLOSURE,
  type RelicAffixValidationResult,
  type RelicPoolItem,
  type RelicShapeKey,
  type RelicShapeSpec,
  type RelicTradeCurrency,
  type RelicTradeQueryResult,
  SEKHEMA_RELIC_SHAPES,
  type SecurableRelicQueryPayload,
} from "./types.js";

const RELIC_SHAPE_ALIASES: Readonly<Record<string, RelicShapeKey>> = {
  urn: "urn_1x2",
  "1x2": "urn_1x2",
  seal: "seal_2x1",
  "2x1": "seal_2x1",
  amphora: "amphora_1x3",
  "1x3": "amphora_1x3",
  tapestry: "tapestry_3x1",
  "3x1": "tapestry_3x1",
  coffer: "coffer_2x2",
  "2x2": "coffer_2x2",
  incense: "incense_1x4",
  "1x4": "incense_1x4",
  censer: "censer_4x1",
  "4x1": "censer_4x1",
};

export function findRelicShape(
  width: number,
  height: number,
  shapes: readonly RelicShapeSpec[] = SEKHEMA_RELIC_SHAPES,
): RelicShapeSpec | null {
  for (const spec of shapes) {
    if (spec.width === width && spec.height === height) {
      return spec;
    }
  }
  return null;
}

export function findRelicShapeByKey(
  key: RelicShapeKey,
  shapes: readonly RelicShapeSpec[] = SEKHEMA_RELIC_SHAPES,
): RelicShapeSpec | null {
  for (const spec of shapes) {
    if (spec.key === key) {
      return spec;
    }
  }
  return null;
}

export function parseRelicShapeKey(
  raw: string,
  shapes: readonly RelicShapeSpec[] = SEKHEMA_RELIC_SHAPES,
): Result<RelicShapeKey> {
  const trimmed = raw.trim();
  const low = trimmed.toLowerCase();
  const alias = ownValue(RELIC_SHAPE_ALIASES, low);
  if (alias !== undefined) {
    return ok(alias);
  }
  for (const spec of shapes) {
    if (
      spec.key === low ||
      spec.intlBase.toLowerCase() === low ||
      spec.twBase === trimmed ||
      spec.cnBase === trimmed
    ) {
      return ok(spec.key);
    }
  }
  return err(
    new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported Sekhema relic shape '${echoArg(raw)}' (expected urn_1x2|seal_2x1|amphora_1x3|tapestry_3x1|coffer_2x2|incense_1x4|censer_4x1).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    ),
  );
}

export function parseRelicStatFilter(raw: string): RelicStatFilterInput {
  const trimmed = raw.trim();
  const rangeMatch = /^([^:>=<]+?):(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (rangeMatch?.[1] !== undefined && rangeMatch[2] !== undefined && rangeMatch[3] !== undefined) {
    return {
      id: rangeMatch[1].trim(),
      min: Number(rangeMatch[2]),
      max: Number(rangeMatch[3]),
    };
  }
  const gteMatch = /^([^:>=<]+?)(?:>=|:)(-?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (gteMatch?.[1] !== undefined && gteMatch[2] !== undefined) {
    return {
      id: gteMatch[1].trim(),
      min: Number(gteMatch[2]),
    };
  }
  const lteMatch = /^([^:>=<]+?)<=(-?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (lteMatch?.[1] !== undefined && lteMatch[2] !== undefined) {
    return {
      id: lteMatch[1].trim(),
      max: Number(lteMatch[2]),
    };
  }
  return { id: trimmed };
}

export function localizedRelicBase(spec: RelicShapeSpec, realm: Realm): string {
  if (realm === "tw") {
    return spec.twBase;
  }
  if (realm === "cn") {
    return spec.cnBase;
  }
  return spec.intlBase;
}

export interface ValidateRelicAffixOptions {
  readonly shapes?: readonly RelicShapeSpec[] | undefined;
  readonly maxMods?: number | undefined;
}

export function validateRelicAffixes(
  relic: RelicPoolItem,
  options: ValidateRelicAffixOptions = {},
): RelicAffixValidationResult {
  const shapes = options.shapes ?? SEKHEMA_RELIC_SHAPES;
  const maxMods = options.maxMods ?? 2;
  const issues: string[] = [];

  const shape = findRelicShape(relic.width, relic.height, shapes);
  if (shape === null) {
    issues.push(
      `Unsupported Sekhema relic geometry ${relic.width}x${relic.height} for '${relic.id}' (no rotation allowed).`,
    );
    return {
      valid: false,
      shapeKey: null,
      issues,
      weightDisclosure: RELIC_R10_DISCLOSURE,
    };
  }

  const allowedTagSet = new Set(shape.allowedTags);
  for (const tag of relic.tags) {
    if (!allowedTagSet.has(tag)) {
      issues.push(
        `Tag '${tag}' is outside the size-isolated affix pool for ${shape.key} (${shape.intlBase}, ${shape.width}x${shape.height}).`,
      );
    }
  }

  if (relic.mods !== undefined && relic.mods.length > maxMods) {
    issues.push(
      `Relic '${relic.id}' has ${relic.mods.length} mods exceeding magic relic cap (${maxMods}).`,
    );
  }

  return {
    valid: issues.length === 0,
    shapeKey: shape.key,
    issues,
    weightDisclosure: RELIC_R10_DISCLOSURE,
  };
}

export interface RelicStatFilterInput {
  readonly id: string;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
}

export interface BuildRelicTradeQueryOptions {
  readonly realm: Realm;
  readonly league: string;
  readonly shapeKey?: RelicShapeKey | undefined;
  readonly shape?: RelicShapeKey | string | undefined;
  readonly statFilters?: readonly RelicStatFilterInput[] | undefined;
  readonly stats?: readonly (string | RelicStatFilterInput)[] | undefined;
  readonly minMatchCount?: number | undefined;
  readonly maxPrice?: number | undefined;
  readonly budget?: number | undefined;
  readonly priceCurrency?: RelicTradeCurrency | undefined;
  readonly currency?: RelicTradeCurrency | undefined;
  readonly shapes?: readonly RelicShapeSpec[] | undefined;
}

function resolveShapeSpecFromOptions(
  opts: BuildRelicTradeQueryOptions,
  shapes: readonly RelicShapeSpec[],
): RelicShapeSpec | null {
  if (opts.shapeKey !== undefined) {
    return findRelicShapeByKey(opts.shapeKey, shapes);
  }
  if (opts.shape !== undefined && opts.shape.trim().length > 0) {
    const parsed = parseRelicShapeKey(opts.shape, shapes);
    if (parsed.ok) {
      return findRelicShapeByKey(parsed.value, shapes);
    }
  }
  return null;
}

export function buildRelicTradeQuery(opts: BuildRelicTradeQueryOptions): RelicTradeQueryResult {
  const shapes = opts.shapes ?? SEKHEMA_RELIC_SHAPES;
  const spec = resolveShapeSpecFromOptions(opts, shapes);
  const localBase = spec !== null ? localizedRelicBase(spec, opts.realm) : null;

  const rawStatInputs: RelicStatFilterInput[] = [];
  for (const sf of opts.statFilters ?? []) {
    if (sf.id.trim().length > 0) {
      rawStatInputs.push(sf);
    }
  }
  for (const st of opts.stats ?? []) {
    if (typeof st === "string") {
      if (st.trim().length > 0) {
        rawStatInputs.push(parseRelicStatFilter(st));
      }
    } else if (st.id.trim().length > 0) {
      rawStatInputs.push(st);
    }
  }

  const filters = rawStatInputs.map((sf) => {
    const val: { min?: number; max?: number } = {};
    if (sf.min !== undefined) {
      val.min = sf.min;
    }
    if (sf.max !== undefined) {
      val.max = sf.max;
    }
    return Object.keys(val).length > 0 ? { id: sf.id, value: val } : { id: sf.id };
  });

  const statGroups: Array<{
    readonly type: "and" | "count";
    readonly value?: { readonly min: number };
    readonly filters: readonly {
      readonly id: string;
      readonly value?: { readonly min?: number; readonly max?: number };
    }[];
  }> = [];

  if (filters.length > 0) {
    if (opts.minMatchCount !== undefined && opts.minMatchCount < filters.length) {
      statGroups.push({
        type: "count",
        value: { min: Math.max(1, opts.minMatchCount) },
        filters,
      });
    } else {
      statGroups.push({
        type: "and",
        filters,
      });
    }
  }

  const effectiveMaxPrice = opts.maxPrice ?? opts.budget;
  const effectiveCurrency = opts.priceCurrency ?? opts.currency;
  const tradeFilters =
    effectiveMaxPrice !== undefined && effectiveMaxPrice > 0
      ? {
          trade_filters: {
            filters: {
              price: {
                max: effectiveMaxPrice,
                ...(effectiveCurrency !== undefined ? { option: effectiveCurrency } : {}),
              },
            },
          },
        }
      : {};

  const queryPayload: SecurableRelicQueryPayload = {
    query: {
      status: makeSecurableStatus(),
      ...(localBase !== null ? { type: localBase } : {}),
      stats: statGroups,
      filters: {
        type_filters: {
          filters: {
            category: { option: "sanctum.relic" },
          },
        },
        ...tradeFilters,
      },
    },
    sort: { price: "asc" },
  };

  const tradeUrl = encodeTrade2SearchUrl(opts.realm, opts.league, {
    query: queryPayload.query,
    sort: queryPayload.sort,
  });

  return {
    ok: true,
    game: "poe2",
    realm: opts.realm,
    league: opts.league,
    shapeKey: spec !== null ? spec.key : null,
    localBase,
    queryPayload,
    tradeUrl,
    weightDisclosure: RELIC_R10_DISCLOSURE,
  };
}
