// SPDX-License-Identifier: GPL-3.0-only
import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { isRecord, ownValue } from "@pob4agents/core";
import type { z } from "zod";
import { McpGuardError } from "../security.js";

const STRIPPED_SCHEMA_KEYS: ReadonlySet<string> = new Set([
  "$schema",
  "additionalProperties",
  "propertyNames",
]);

function sanitizeSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeSchemaNode(item));
  }
  if (!isRecord(node)) {
    return node;
  }

  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(node)) {
    if (STRIPPED_SCHEMA_KEYS.has(key)) {
      continue;
    }
    if (key === "properties" && isRecord(value)) {
      const propEntries: Array<[string, unknown]> = [];
      for (const [propName, propSchema] of Object.entries(value)) {
        propEntries.push([propName, sanitizeSchemaNode(propSchema)]);
      }
      entries.push(["properties", Object.fromEntries(propEntries)]);
      continue;
    }
    entries.push([key, sanitizeSchemaNode(value)]);
  }
  return Object.fromEntries(entries);
}

/**
 * Strip JSON Schema keywords that Gemini's FunctionDeclaration / Protobuf schema
 * validator rejects (`$schema`, `additionalProperties`, `propertyNames`) while ensuring
 * the root always declares `type: "object"` and a `properties` map.
 */
function sanitizeJsonSchemaForGemini(
  raw: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const cleaned = sanitizeSchemaNode(raw);
  const root: Record<string, unknown> = isRecord(cleaned) ? cleaned : {};
  if (root.type === undefined) {
    root.type = "object";
  }
  if (!isRecord(root.properties)) {
    root.properties = {};
  }
  return root;
}

/**
 * Wrap a Zod v4 schema as a `StandardSchemaWithJSON` whose advertised JSON Schema
 * (emitted by `tools/list`) is sanitized for Gemini compatibility, while runtime
 * `validate()` runs against `runtimeSchema` (preserving `.strict()` unknown-key
 * rejection and any backwards-compatible scalar coercion without polluting JSON Schema).
 */
export function wrapDualGeminiInputSchema<TRuntime extends z.ZodType>(
  jsonSchemaSource: z.ZodType,
  runtimeSchema: TRuntime,
): StandardSchemaWithJSON<z.input<TRuntime>, z.output<TRuntime>> {
  const jsonStd = jsonSchemaSource["~standard"];
  const valStd = runtimeSchema["~standard"];

  const convert = (io: "input" | "output") => {
    return (options: {
      readonly target: string;
      readonly libraryOptions?: Record<string, unknown> | undefined;
    }): Record<string, unknown> => {
      const raw = jsonStd.jsonSchema[io](options);
      return sanitizeJsonSchemaForGemini(raw);
    };
  };

  return {
    "~standard": {
      version: 1,
      vendor: valStd.vendor,
      validate: (value) => valStd.validate(value),
      jsonSchema: {
        input: convert("input"),
        output: convert("output"),
      },
    },
  };
}

export function wrapGeminiCompatibleInputSchema<TSchema extends z.ZodType>(
  schema: TSchema,
): StandardSchemaWithJSON<z.input<TSchema>, z.output<TSchema>> {
  return wrapDualGeminiInputSchema(schema, schema);
}

/**
 * Enforce that a flattened multi-mode tool invocation only provides parameters belonging
 * to its selected discriminator branch (`action` or `mode`), using prototype-safe lookup.
 */
export function assertAllowedBranchKeys(
  args: Readonly<Record<string, unknown>>,
  branchField: string,
  branchValue: string,
  allowedByBranch: Readonly<Record<string, ReadonlySet<string>>>,
  toolLabel: string,
): void {
  const allowed = ownValue(allowedByBranch, branchValue);
  if (allowed === undefined) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      `Unsupported ${branchField}='${branchValue}' for ${toolLabel}.`,
    );
  }
  for (const [key, val] of Object.entries(args)) {
    if (val !== undefined && !allowed.has(key)) {
      throw new McpGuardError(
        "POE2-INVALID-ARGS",
        `Parameter '${key}' is not allowed for ${toolLabel} ${branchField}='${branchValue}'.`,
      );
    }
  }
}

export function requireNonEmptyParam(
  val: string | undefined,
  field: string,
  contextLabel: string,
): string {
  if (val === undefined || val.trim().length === 0) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      `Parameter '${field}' is required for ${contextLabel}.`,
    );
  }
  return val;
}
