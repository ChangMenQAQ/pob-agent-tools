// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const WorkerInitDataSchema = z.object({
  weightsPath: z.string().min(1).optional(),
  casesPath: z.string().min(1).optional(),
  relicPath: z.string().min(1).optional(),
});

export type WorkerInitData = z.infer<typeof WorkerInitDataSchema>;

export const WorkerCraftPolicyStepSchema = z.object({
  stateKey: z.string(),
  action: z.string(),
  expectedCostEx: z.number(),
  successProbability: z.number(),
});

export const WorkerCraftResultSchema = z.object({
  caseId: z.string(),
  converged: z.boolean(),
  expectedCostEx: z.number(),
  iterations: z.number().int(),
  steps: z.array(WorkerCraftPolicyStepSchema),
});

export type WorkerCraftResult = z.infer<typeof WorkerCraftResultSchema>;

export const WorkerRelicPlacementSchema = z.object({
  relicId: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  rotated: z.boolean(),
});

export const WorkerRelicResultSchema = z.object({
  totalScore: z.number(),
  placedCount: z.number().int(),
  placements: z.array(WorkerRelicPlacementSchema),
});

export type WorkerRelicResult = z.infer<typeof WorkerRelicResultSchema>;

export const WorkerPingResultSchema = z.object({
  echo: z.string(),
  workerId: z.number().int(),
});

export type WorkerPingResult = z.infer<typeof WorkerPingResultSchema>;

export const WorkerTaskRequestSchema = z.discriminatedUnion("op", [
  z.object({
    id: z.number().int(),
    op: z.literal("ping"),
    payload: z.string(),
  }),
  z.object({
    id: z.number().int(),
    op: z.literal("craft_mdp"),
    caseId: z.string().min(1),
  }),
  z.object({
    id: z.number().int(),
    op: z.literal("relic_2d"),
  }),
]);

export type WorkerTaskRequest = z.infer<typeof WorkerTaskRequestSchema>;

export const WorkerReadyMsgSchema = z.object({
  type: z.literal("ready"),
  workerId: z.number().int(),
  loadedCases: z.array(z.string()),
  loadedRelics: z.number().int(),
});

export const WorkerPingOkMsgSchema = z.object({
  type: z.literal("result"),
  id: z.number().int(),
  op: z.literal("ping"),
  ok: z.literal(true),
  result: WorkerPingResultSchema,
});

export const WorkerCraftOkMsgSchema = z.object({
  type: z.literal("result"),
  id: z.number().int(),
  op: z.literal("craft_mdp"),
  ok: z.literal(true),
  result: WorkerCraftResultSchema,
});

export const WorkerRelicOkMsgSchema = z.object({
  type: z.literal("result"),
  id: z.number().int(),
  op: z.literal("relic_2d"),
  ok: z.literal(true),
  result: WorkerRelicResultSchema,
});

export const WorkerErrMsgSchema = z.object({
  type: z.literal("result"),
  id: z.number().int(),
  ok: z.literal(false),
  code: z.string().optional(),
  error: z.string(),
});

export const WorkerOutMsgSchema = z.union([
  WorkerReadyMsgSchema,
  WorkerPingOkMsgSchema,
  WorkerCraftOkMsgSchema,
  WorkerRelicOkMsgSchema,
  WorkerErrMsgSchema,
]);

export type WorkerOutMsg = z.infer<typeof WorkerOutMsgSchema>;
