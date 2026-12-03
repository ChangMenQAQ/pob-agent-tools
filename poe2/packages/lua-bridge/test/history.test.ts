// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_UNDO_STEPS,
  peekHistory,
  pushUndoEntry,
  stepHistory,
  type UndoRedoStacks,
} from "@pob4agents/lua-bridge";

function freshStacks(): UndoRedoStacks<string> {
  return { undoStack: [], redoStack: [] };
}

describe("@pob4agents/lua-bridge slot history rules", () => {
  it("steps back and forth, and a commit clears redo", () => {
    const h = freshStacks();
    pushUndoEntry(h, "a");
    pushUndoEntry(h, "b");
    // Current build is "c".
    assert.equal(peekHistory(h, "undo"), "b");
    assert.equal(stepHistory(h, "undo", "c"), "b");
    assert.deepEqual(h, { undoStack: ["a"], redoStack: ["c"] });
    assert.equal(stepHistory(h, "redo", "b"), "c");
    assert.deepEqual(h, { undoStack: ["a", "b"], redoStack: [] });

    stepHistory(h, "undo", "c");
    pushUndoEntry(h, "b");
    assert.deepEqual(h.redoStack, []);
  });

  it("leaves the stacks alone when there is nothing to step to", () => {
    const h = freshStacks();
    assert.equal(peekHistory(h, "redo"), undefined);
    assert.equal(stepHistory(h, "redo", "current"), undefined);
    assert.deepEqual(h, { undoStack: [], redoStack: [] });
  });

  it("keeps at most MAX_UNDO_STEPS on either stack, dropping the oldest", () => {
    const h = freshStacks();
    for (let i = 0; i < MAX_UNDO_STEPS + 5; i += 1) {
      pushUndoEntry(h, `u${i}`);
    }
    assert.equal(h.undoStack.length, MAX_UNDO_STEPS);
    assert.equal(h.undoStack[0], "u5");

    h.redoStack.push(...Array.from({ length: MAX_UNDO_STEPS }, (_, i) => `r${i}`));
    stepHistory(h, "undo", "current");
    assert.equal(h.redoStack.length, MAX_UNDO_STEPS);
    assert.equal(h.redoStack.at(-1), "current");
    assert.equal(h.redoStack[0], "r1");
  });

  it("keeps nothing on the other stack when there is no current build", () => {
    const h = freshStacks();
    pushUndoEntry(h, "a");
    assert.equal(stepHistory(h, "undo", null), "a");
    assert.deepEqual(h, { undoStack: [], redoStack: [] });
  });
});
