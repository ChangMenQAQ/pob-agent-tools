// SPDX-License-Identifier: GPL-3.0-only
/**
 * The undo/redo rules every build slot follows, in one place: a new commit
 * pushes the replaced build onto the undo stack and clears redo; undo and redo
 * move one entry between the stacks; both stacks keep at most MAX_UNDO_STEPS.
 */
import { MAX_UNDO_STEPS } from "../guards.js";

export type HistoryDirection = "undo" | "redo";

export interface UndoRedoStacks<T> {
  readonly undoStack: T[];
  readonly redoStack: T[];
}

function pushCapped<T>(stack: T[], entry: T): void {
  stack.push(entry);
  if (stack.length > MAX_UNDO_STEPS) {
    stack.splice(0, stack.length - MAX_UNDO_STEPS);
  }
}

/** Record a commit that replaced `replaced`. */
export function pushUndoEntry<T>(stacks: UndoRedoStacks<T>, replaced: T): void {
  pushCapped(stacks.undoStack, replaced);
  stacks.redoStack.length = 0;
}

/** The entry an undo or redo would restore, without moving anything. */
export function peekHistory<T>(
  stacks: UndoRedoStacks<T>,
  direction: HistoryDirection,
): T | undefined {
  return (direction === "undo" ? stacks.undoStack : stacks.redoStack).at(-1);
}

/**
 * Move one step: take the entry to restore, and keep `current` (when there is
 * one) on the other stack so the step can be reversed. Call it only once the
 * restore has succeeded, so a failed restore leaves the history intact.
 */
export function stepHistory<T>(
  stacks: UndoRedoStacks<T>,
  direction: HistoryDirection,
  current: T | null,
): T | undefined {
  const from = direction === "undo" ? stacks.undoStack : stacks.redoStack;
  const to = direction === "undo" ? stacks.redoStack : stacks.undoStack;
  const entry = from.pop();
  if (entry !== undefined && current !== null) {
    pushCapped(to, current);
  }
  return entry;
}
