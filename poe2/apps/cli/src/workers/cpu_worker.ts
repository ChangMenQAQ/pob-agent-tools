// SPDX-License-Identifier: GPL-3.0-only
import { parentPort, threadId, workerData } from "node:worker_threads";
import { createSkeletonCraftSolver } from "@pob4agents/craft";
import { createSkeletonRelicSolver } from "@pob4agents/solvers";
import { WorkerInitDataSchema, WorkerTaskRequestSchema } from "./cpu_worker_protocol.js";

const port = parentPort;
if (port === null) {
  throw new Error("cpu_worker must be executed inside a worker_threads Worker");
}

WorkerInitDataSchema.parse(workerData ?? {});
const craftSolver = createSkeletonCraftSolver();
const relicSolver = createSkeletonRelicSolver();

port.postMessage({
  type: "ready",
  workerId: threadId,
  loadedCases: [],
  loadedRelics: 0,
});

port.on("message", (raw: unknown) => {
  const parsed = WorkerTaskRequestSchema.safeParse(raw);
  if (!parsed.success) {
    // Answer with the request's own id when it has one, so the pool fails
    // that task instead of taking the worker for out of step.
    const rawId: unknown =
      typeof raw === "object" && raw !== null ? Reflect.get(raw, "id") : undefined;
    port.postMessage({
      type: "result",
      id: typeof rawId === "number" && Number.isInteger(rawId) ? rawId : -1,
      ok: false,
      code: "POE2-WORKER-ERROR",
      error: `Invalid worker request: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    });
    return;
  }

  const req = parsed.data;
  try {
    if (req.op === "ping") {
      port.postMessage({
        type: "result",
        id: req.id,
        op: "ping",
        ok: true,
        result: { echo: req.payload, workerId: threadId },
      });
      return;
    }

    if (req.op === "craft_mdp") {
      const solved = craftSolver.solve({
        caseId: req.caseId,
        baseType: "Unknown",
        itemLevel: 82,
        targets: [],
      });
      if (!solved.ok) {
        port.postMessage({
          type: "result",
          id: req.id,
          ok: false,
          code: solved.error.code,
          error: solved.error.message,
        });
        return;
      }
      port.postMessage({
        type: "result",
        id: req.id,
        op: "craft_mdp",
        ok: true,
        result: solved.value,
      });
      return;
    }

    const solved = relicSolver.solve({ gridWidth: 6, gridHeight: 4, relics: [] });
    if (!solved.ok) {
      port.postMessage({
        type: "result",
        id: req.id,
        ok: false,
        code: solved.error.code,
        error: solved.error.message,
      });
      return;
    }
    port.postMessage({
      type: "result",
      id: req.id,
      op: "relic_2d",
      ok: true,
      result: solved.value,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    port.postMessage({
      type: "result",
      id: req.id,
      ok: false,
      code: "POE2-WORKER-ERROR",
      error: msg,
    });
  }
});
