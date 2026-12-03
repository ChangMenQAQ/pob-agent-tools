// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const DataFingerprintSchema = z.object({
  target: z.string().min(1),
  schemaHash: z.string().regex(/^[a-f0-9]{64}$/),
  fieldCount: z.number().int().nonnegative(),
  generatedAt: z.iso.datetime(),
});

export type DataFingerprint = z.infer<typeof DataFingerprintSchema>;

export const SchemaDriftKindSchema = z.enum(["added", "removed", "type_changed"]);
export type SchemaDriftKind = z.infer<typeof SchemaDriftKindSchema>;

export const SchemaDriftItemSchema = z.object({
  path: z.string().min(1),
  kind: SchemaDriftKindSchema,
  expected: z.string().optional(),
  actual: z.string().optional(),
});

export type SchemaDriftItem = z.infer<typeof SchemaDriftItemSchema>;

export const SchemaDriftReportSchema = z.object({
  baselineFingerprint: z.string().min(1),
  candidateFingerprint: z.string().min(1),
  drifted: z.boolean(),
  changes: z.array(SchemaDriftItemSchema),
});

export type SchemaDriftReport = z.infer<typeof SchemaDriftReportSchema>;
