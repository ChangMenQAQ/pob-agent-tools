// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import fs from "node:fs";
import {
  type ColumnValueType,
  type FingerprintViolation,
  type PipelineVersionDiffReport,
  PipelineVersionDiffReportSchema,
  parseWithSchema,
  type SchemaFingerprintsFile,
  SchemaFingerprintsFileSchema,
  type TableColumnShape,
  type TableSchemaFingerprint,
  type TableVersionDiff,
} from "../schemas.js";
import { isRecord } from "../types.js";

function sha256Hex(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function classifyColumnValueType(value: unknown): ColumnValueType {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  if (typeof value === "string") {
    return "string";
  }
  if (typeof value === "number") {
    return "number";
  }
  if (typeof value === "boolean") {
    return "boolean";
  }
  return "object";
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const child = value[key];
      if (child !== undefined) {
        out[key] = canonicalizeValue(child);
      }
    }
    return out;
  }
  return value;
}

export interface TableDatasetInput {
  readonly tableName: string;
  readonly keyField: string;
  readonly rows: readonly Record<string, unknown>[];
  readonly minExpectedRows?: number;
}

export function computeTableSchemaFingerprint(input: TableDatasetInput): TableSchemaFingerprint {
  const { tableName, keyField, rows } = input;
  const rowCount = rows.length;
  const fieldTypeSets = new Map<string, Set<ColumnValueType>>();
  const fieldCounts = new Map<string, number>();

  for (const row of rows) {
    for (const [field, value] of Object.entries(row)) {
      if (value === undefined) {
        continue;
      }
      fieldCounts.set(field, (fieldCounts.get(field) ?? 0) + 1);
      let typeSet = fieldTypeSets.get(field);
      if (typeSet === undefined) {
        typeSet = new Set<ColumnValueType>();
        fieldTypeSets.set(field, typeSet);
      }
      typeSet.add(classifyColumnValueType(value));
    }
  }

  const sortedFields = [...fieldTypeSets.keys()].sort();
  const columns: TableColumnShape[] = [];
  const requiredKeys: string[] = [];

  for (const field of sortedFields) {
    const count = fieldCounts.get(field) ?? 0;
    const typeSet = fieldTypeSets.get(field) ?? new Set<ColumnValueType>();
    const types = [...typeSet].sort();
    const nullable = typeSet.has("null");
    const optional = count < rowCount;
    const presenceRatio = rowCount === 0 ? 0 : Math.round((count / rowCount) * 10_000) / 10_000;
    if (!optional && rowCount > 0) {
      requiredKeys.push(field);
    }
    columns.push({ field, types, nullable, optional, presenceRatio });
  }

  const keyShapeHash = sha256Hex({
    tableName,
    keyField,
    columns: columns.map((c) => ({
      field: c.field,
      types: c.types,
      nullable: c.nullable,
      optional: c.optional,
    })),
  });

  const sortedCanonicalRows = rows
    .map((row) => ({
      key: String(row[keyField] ?? ""),
      data: canonicalizeValue(row),
    }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((item) => item.data);

  const contentHash = sha256Hex(sortedCanonicalRows);
  const minExpectedRows = input.minExpectedRows ?? Math.max(0, Math.floor(rowCount * 0.7));

  return {
    tableName,
    keyField,
    rowCount,
    minExpectedRows,
    columnCount: columns.length,
    keyShapeHash,
    contentHash,
    requiredKeys,
    columns,
  };
}

export function buildSchemaFingerprintsFile(
  datasets: readonly TableDatasetInput[],
  poe2Patch: string,
  generatedAt = "1970-01-01T00:00:00Z",
): SchemaFingerprintsFile {
  const sorted = [...datasets].sort((a, b) => a.tableName.localeCompare(b.tableName));
  const tables: Record<string, TableSchemaFingerprint> = {};
  const hashInputs: Record<string, { keyShapeHash: string; contentHash: string }> = {};

  for (const dataset of sorted) {
    const fp = computeTableSchemaFingerprint(dataset);
    tables[fp.tableName] = fp;
    hashInputs[fp.tableName] = {
      keyShapeHash: fp.keyShapeHash,
      contentHash: fp.contentHash,
    };
  }

  const overallHash = sha256Hex(hashInputs);
  return parseWithSchema(
    SchemaFingerprintsFileSchema,
    {
      schemaVersion: "1.0.0",
      poe2Patch,
      generatedAt,
      overallHash,
      tables,
    },
    "schema_fingerprints.json",
  );
}

export function readSchemaFingerprintsFile(filePath: string): SchemaFingerprintsFile {
  const raw: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return parseWithSchema(SchemaFingerprintsFileSchema, raw, filePath);
}

export function writeSchemaFingerprintsFile(filePath: string, data: SchemaFingerprintsFile): void {
  const validated = parseWithSchema(SchemaFingerprintsFileSchema, data, filePath);
  fs.writeFileSync(filePath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
}

export interface VerifyFingerprintsOptions {
  readonly maxRowDropRatio?: number;
}

export interface FingerprintCheckResult {
  readonly ok: boolean;
  readonly breakingViolations: readonly FingerprintViolation[];
  readonly warnings: readonly FingerprintViolation[];
  readonly passedTables: readonly string[];
}

function compareTableFingerprints(
  baseTable: TableSchemaFingerprint,
  candTable: TableSchemaFingerprint,
  maxRowDropRatio: number,
): FingerprintViolation[] {
  const violations: FingerprintViolation[] = [];
  const tableName = baseTable.tableName;

  if (candTable.rowCount === 0 && baseTable.rowCount > 0) {
    violations.push({
      tableName,
      kind: "ROW_COUNT_DROP",
      severity: "breaking",
      message: `Table '${tableName}' collapsed to 0 rows (baseline had ${baseTable.rowCount}).`,
    });
  } else if (candTable.rowCount < baseTable.minExpectedRows) {
    violations.push({
      tableName,
      kind: "ROW_COUNT_DROP",
      severity: "breaking",
      message: `Table '${tableName}' has ${candTable.rowCount} rows (< minExpectedRows ${baseTable.minExpectedRows}).`,
    });
  } else if (baseTable.rowCount > 0) {
    const dropRatio = (baseTable.rowCount - candTable.rowCount) / baseTable.rowCount;
    if (dropRatio > maxRowDropRatio) {
      violations.push({
        tableName,
        kind: "ROW_COUNT_DROP",
        severity: "breaking",
        message: `Table '${tableName}' row count dropped by ${Math.round(dropRatio * 100)}% (${baseTable.rowCount} -> ${candTable.rowCount}).`,
      });
    }
  }

  const baseCols = new Map(baseTable.columns.map((c) => [c.field, c]));
  const candCols = new Map(candTable.columns.map((c) => [c.field, c]));

  for (const [field, baseCol] of baseCols) {
    const candCol = candCols.get(field);
    if (candCol === undefined) {
      violations.push({
        tableName,
        field,
        kind: "REMOVED_COLUMN",
        severity: "breaking",
        message: `Column '${tableName}.${field}' disappeared in candidate schema.`,
      });
      continue;
    }

    const baseNonNullTypes = baseCol.types.filter((t) => t !== "null");
    const candNonNullTypes = candCol.types.filter((t) => t !== "null");
    const missingBaseTypes = baseNonNullTypes.filter((t) => !candNonNullTypes.includes(t));
    const unexpectedNewTypes = candNonNullTypes.filter((t) => !baseNonNullTypes.includes(t));
    if (missingBaseTypes.length > 0 || unexpectedNewTypes.length > 0) {
      violations.push({
        tableName,
        field,
        kind: "COLUMN_TYPE_CHANGED",
        severity: "breaking",
        message: `Column '${tableName}.${field}' changed type from [${baseCol.types.join("|")}] to [${candCol.types.join("|")}].`,
      });
    }

    if (!baseCol.optional && candCol.optional) {
      violations.push({
        tableName,
        field,
        kind: "REQUIRED_FIELD_BROKE",
        severity: "breaking",
        message: `Required column '${tableName}.${field}' became optional (presenceRatio=${candCol.presenceRatio}).`,
      });
    }
  }

  for (const field of candCols.keys()) {
    if (!baseCols.has(field)) {
      violations.push({
        tableName,
        field,
        kind: "ADDED_COLUMN",
        severity: "warning",
        message: `New column '${tableName}.${field}' appeared in candidate schema.`,
      });
    }
  }

  return violations;
}

export function verifySchemaFingerprints(
  baseline: SchemaFingerprintsFile,
  candidate: SchemaFingerprintsFile,
  options: VerifyFingerprintsOptions = {},
): FingerprintCheckResult {
  const maxRowDropRatio = options.maxRowDropRatio ?? 0.3;
  const breakingViolations: FingerprintViolation[] = [];
  const warnings: FingerprintViolation[] = [];
  const passedTables: string[] = [];

  for (const [tableName, baseTable] of Object.entries(baseline.tables)) {
    const candTable = candidate.tables[tableName];
    if (candTable === undefined) {
      breakingViolations.push({
        tableName,
        kind: "MISSING_TABLE",
        severity: "breaking",
        message: `Expected table '${tableName}' is missing from candidate schema.`,
      });
      continue;
    }

    const tableViolations = compareTableFingerprints(baseTable, candTable, maxRowDropRatio);
    let hasBreak = false;
    for (const v of tableViolations) {
      if (v.severity === "breaking") {
        breakingViolations.push(v);
        hasBreak = true;
      } else {
        warnings.push(v);
      }
    }
    if (!hasBreak) {
      passedTables.push(tableName);
    }
  }

  for (const tableName of Object.keys(candidate.tables)) {
    if (baseline.tables[tableName] === undefined) {
      warnings.push({
        tableName,
        kind: "ADDED_TABLE",
        severity: "warning",
        message: `New table '${tableName}' appeared in candidate schema.`,
      });
    }
  }

  passedTables.sort();
  return {
    ok: breakingViolations.length === 0,
    breakingViolations,
    warnings,
    passedTables,
  };
}

function indexRowsByKey(
  rows: readonly Record<string, unknown>[],
  keyField: string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of rows) {
    const key = String(row[keyField] ?? "");
    if (key.length > 0) {
      out.set(key, sha256Hex(canonicalizeValue(row)));
    }
  }
  return out;
}

export function generateVersionDiffReport(
  baselineDatasets: readonly TableDatasetInput[],
  candidateDatasets: readonly TableDatasetInput[],
  fromVersion: string,
  toVersion: string,
  missingTranslationsCount = 0,
): PipelineVersionDiffReport {
  const baseFp = buildSchemaFingerprintsFile(baselineDatasets, fromVersion);
  const candFp = buildSchemaFingerprintsFile(candidateDatasets, toVersion);
  const check = verifySchemaFingerprints(baseFp, candFp);

  const baseByName = new Map(baselineDatasets.map((d) => [d.tableName, d]));
  const candByName = new Map(candidateDatasets.map((d) => [d.tableName, d]));
  const allNames = [...new Set([...baseByName.keys(), ...candByName.keys()])].sort();

  const tables: TableVersionDiff[] = [];
  let hasDrift = false;

  for (const tableName of allNames) {
    const baseData = baseByName.get(tableName);
    const candData = candByName.get(tableName);
    const keyField = candData?.keyField ?? baseData?.keyField ?? "id";
    const baseIdx = indexRowsByKey(baseData?.rows ?? [], keyField);
    const candIdx = indexRowsByKey(candData?.rows ?? [], keyField);

    const addedKeys: string[] = [];
    const removedKeys: string[] = [];
    const modifiedKeys: string[] = [];

    for (const [key, hash] of candIdx) {
      const prevHash = baseIdx.get(key);
      if (prevHash === undefined) {
        addedKeys.push(key);
      } else if (prevHash !== hash) {
        modifiedKeys.push(key);
      }
    }
    for (const key of baseIdx.keys()) {
      if (!candIdx.has(key)) {
        removedKeys.push(key);
      }
    }
    addedKeys.sort();
    removedKeys.sort();
    modifiedKeys.sort();

    const structuralBreaks = check.breakingViolations.filter((v) => v.tableName === tableName);
    if (
      addedKeys.length > 0 ||
      removedKeys.length > 0 ||
      modifiedKeys.length > 0 ||
      structuralBreaks.length > 0
    ) {
      hasDrift = true;
    }

    tables.push({
      tableName,
      baselineRows: baseData?.rows.length ?? 0,
      candidateRows: candData?.rows.length ?? 0,
      addedKeys,
      removedKeys,
      modifiedKeys,
      structuralBreaks,
    });
  }

  const hasBreakingChanges = !check.ok;
  const summaryLines = [
    `PoE2 Data Diff: ${fromVersion} -> ${toVersion} | breaking=${hasBreakingChanges} | drift=${hasDrift} | missingTranslations=${missingTranslationsCount}`,
    ...tables.map(
      (t) =>
        `  ${t.tableName}: ${t.baselineRows}->${t.candidateRows} rows (+${t.addedKeys.length}/-${t.removedKeys.length}/~${t.modifiedKeys.length}, breaks=${t.structuralBreaks.length})`,
    ),
  ];

  return parseWithSchema(
    PipelineVersionDiffReportSchema,
    {
      fromVersion,
      toVersion,
      hasBreakingChanges,
      hasDrift,
      missingTranslationsCount,
      tables,
      summaryLines,
    },
    "PipelineVersionDiffReport",
  );
}

export function formatVersionDiffMarkdown(report: PipelineVersionDiffReport): string {
  const lines: string[] = [
    `# PoE2 Data Pipeline Diff (${report.fromVersion} -> ${report.toVersion})`,
    "",
    `- Structural status: **${report.hasBreakingChanges ? "FAIL-CLOSED (BREAKING)" : "PASS"}**`,
    `- Data drift detected: **${report.hasDrift ? "yes" : "no"}**`,
    `- Missing translations (English fallback): **${report.missingTranslationsCount}**`,
    "",
    "| Table | Rows | Added | Removed | Modified | Structural Breaks |",
    "| :--- | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const t of report.tables) {
    lines.push(
      `| \`${t.tableName}\` | ${t.baselineRows} -> ${t.candidateRows} | +${t.addedKeys.length} | -${t.removedKeys.length} | ~${t.modifiedKeys.length} | ${t.structuralBreaks.length} |`,
    );
  }

  const allBreaks = report.tables.flatMap((t) => t.structuralBreaks);
  if (allBreaks.length > 0) {
    lines.push("", "## Fail-Closed Structural Breaks");
    for (const brk of allBreaks) {
      lines.push(`- [${brk.kind}] ${brk.message}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
