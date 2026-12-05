// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeBridgeError } from "@pob4agents/lua-bridge";

describe("@pob4agents/lua-bridge linear error sanitization", () => {
  it("strips Lua file:line prefixes while preserving remediation hints", () => {
    const msg =
      "C:\\engine\\Modules\\Calc.lua:128: no slot 'Weapon 3'\nstack traceback:\n\tModules/Calc.lua:128: in function 'f'";
    const cleaned = sanitizeBridgeError(msg, { debug: false });
    assert.ok(cleaned.startsWith("no slot 'Weapon 3'"));
    assert.ok(cleaned.includes("Weapon 1"));
    assert.equal(cleaned.includes("Calc.lua"), false);
  });

  it("handles adversarial repeated punctuation without polynomial backtracking", () => {
    const bangs = "!".repeat(30_000);
    assert.equal(sanitizeBridgeError(bangs, { debug: false }), bangs);

    const fakeLua = ".lua:".repeat(5_000);
    assert.equal(sanitizeBridgeError(fakeLua, { debug: false }), fakeLua);
  });
});
