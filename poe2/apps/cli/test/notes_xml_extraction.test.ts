// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractNotesFromXmlFallback } from "../src/daemon/handlers/worker_bridge.js";

describe("@pob4agents/pob2-cli XML notes extraction", () => {
  it("extracts case-insensitive Notes tags with optional whitespace and strips PoB color codes", () => {
    const xml =
      "<PathOfBuilding2><  NOTES  >\n^7Line One\n^xFF0000Line Two\n</  Notes  ></PathOfBuilding2>";
    const res = extractNotesFromXmlFallback(xml);
    assert.equal(res.hasNotes, true);
    assert.equal(res.lineCount, 2);
    assert.equal(res.text, "Line One\nLine Two");
  });

  it("returns empty linearly on adversarial unclosed <notes> inputs", () => {
    const adversarial = `<notes>${"<notes>a".repeat(10_000)}`;
    const res = extractNotesFromXmlFallback(adversarial);
    assert.equal(res.hasNotes, false);
    assert.equal(res.text, "");
    assert.equal(res.lineCount, 0);
  });
});
