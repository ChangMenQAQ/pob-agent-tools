// SPDX-License-Identifier: GPL-3.0-only
import type { Result } from "./result.js";

export interface BridgeRequest {
  readonly id: string;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
}

export interface BridgeResponse {
  readonly id: string;
  readonly result: unknown;
  readonly durationMs: number;
}

export interface BridgeHealth {
  readonly ready: boolean;
  readonly backend: string;
  readonly engineVersion?: string;
}

export interface BridgeTransport {
  start(): Promise<Result<void>>;
  request(req: BridgeRequest): Promise<Result<BridgeResponse>>;
  health(): Promise<Result<BridgeHealth>>;
  close(): Promise<void>;
}
