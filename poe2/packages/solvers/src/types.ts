// SPDX-License-Identifier: GPL-3.0-only
import type { Result } from "@pob4agents/core";

export interface RelicItem {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly score: number;
}

export interface RelicPlacement {
  readonly relicId: string;
  readonly x: number;
  readonly y: number;
  readonly rotated: boolean;
}

export interface RelicPackRequest {
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly relics: readonly RelicItem[];
}

export interface RelicSolveResult {
  readonly totalScore: number;
  readonly placedCount: number;
  readonly placements: readonly RelicPlacement[];
}

export interface RelicSolver {
  solve(request: RelicPackRequest): Result<RelicSolveResult>;
}
