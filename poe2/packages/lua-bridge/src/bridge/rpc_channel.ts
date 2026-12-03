// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import { sanitizeBridgeError } from "../guards.js";
import { type BatchCallItem, formatRpcErrorMessage, type PendingRpc } from "./protocol.js";

export interface RpcChannelHooks {
  /** A `{ "event": ... }` line from the engine. */
  onEvent(eventName: string, data: Record<string, unknown>): void;
  /** A successful reply, before its caller sees it. */
  onResult(method: string, result: Record<string, unknown>): void;
  /** A call ran past its timeout: the engine is presumed wedged. */
  onTimeout(error: AppError): void;
  /** Env used to redact engine error text. */
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

export interface EnqueuedBatch {
  /** NDJSON to write to the engine's stdin, one line per call. */
  readonly payload: string;
  readonly results: Promise<Array<Record<string, unknown>>>;
}

/**
 * The JSON-lines RPC half of the bridge: request ids, the pending table, reply routing and
 * per-call timeouts. It never touches the child process; the client writes the payload and
 * owns the lifecycle.
 */
export class RpcChannel {
  private readonly pending = new Map<number, PendingRpc>();
  private nextId = 1;
  private requestCount = 0;

  constructor(private readonly hooks: RpcChannelHooks) {}

  getRequestCount(): number {
    return this.requestCount;
  }

  enqueue(calls: readonly BatchCallItem[], timeoutMs: number): EnqueuedBatch {
    const lines: string[] = [];
    const promises: Array<Promise<Record<string, unknown>>> = [];
    for (const item of calls) {
      const id = this.nextId;
      this.nextId += 1;
      this.requestCount += 1;
      lines.push(JSON.stringify({ id, method: item.method, params: item.params ?? {} }));
      promises.push(
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pending.delete(id);
            const timeoutErr = new AppError(
              "POE2-BRIDGE-ERROR",
              "BridgeError",
              `PoB2 Lua RPC '${item.method}' timed out after ${timeoutMs}ms`,
              {
                exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
                details: { method: item.method, timeoutMs, timedOut: true },
              },
            );
            this.hooks.onTimeout(timeoutErr);
            reject(timeoutErr);
          }, timeoutMs);
          this.pending.set(id, { method: item.method, resolve, reject, timer });
        }),
      );
    }
    return { payload: `${lines.join("\n")}\n`, results: Promise.all(promises) };
  }

  /** Route one stdout line: an event, a reply to a pending call, or noise (ignored). */
  handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(parsed)) {
      return;
    }
    const eventName = readOptionalString(parsed, "event");
    if (eventName !== undefined) {
      this.hooks.onEvent(eventName, isRecord(parsed.data) ? parsed.data : {});
      return;
    }
    const msgId = readOptionalNumber(parsed, "id");
    if (msgId === undefined) {
      return;
    }
    const pending = this.pending.get(msgId);
    if (pending === undefined) {
      return;
    }
    this.pending.delete(msgId);
    clearTimeout(pending.timer);

    if (parsed.ok === false || (parsed.error !== undefined && parsed.error !== null)) {
      const cleanMsg = sanitizeBridgeError(formatRpcErrorMessage(parsed.error), {
        env: this.hooks.env,
      });
      pending.reject(
        new AppError(
          "POE2-LUA-RUNTIME-ERROR",
          "LuaError",
          `RPC '${pending.method}' failed: ${cleanMsg}`,
          {
            exitCode: EXIT_CODES.INVALID_ARGS,
            details: { method: pending.method, rawError: parsed.error },
          },
        ),
      );
      return;
    }
    const resObj: Record<string, unknown> = isRecord(parsed.result)
      ? parsed.result
      : { value: parsed.result };
    this.hooks.onResult(pending.method, resObj);
    pending.resolve(resObj);
  }

  /** Reject every call in flight (the engine died or was recycled). */
  failAll(error: AppError): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }
}
