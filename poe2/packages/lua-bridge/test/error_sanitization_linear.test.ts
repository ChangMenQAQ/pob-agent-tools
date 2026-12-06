// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeBridgeError } from "@pob4agents/lua-bridge";

describe("@pob4agents/lua-bridge linear error sanitization", () => {
  it("strips Lua file:line prefixes while preserving remediation hints", () => {
    const msg =
      "C:\\engine\\Modules\\Calc.lua:128: no slot 'Weapon 3'\nstack traceback:\n\tModules/Calc.lua:128: in function 'f'";
    const cleaned = sanitizeBridgeError(msg, { debug: false });
    assert.ok(cleaned.startsWith("no slot 'Weapon 3' (at Calc.lua:128 in f)"));
    assert.ok(cleaned.includes("Weapon 1"));
    assert.equal(cleaned.includes("engine"), false);
    assert.equal(cleaned.includes("traceback"), false);
  });

  it("keeps the engine-relative error site and the failing function on one line", () => {
    const msg =
      "Classes/PassiveSpec.lua:2654: attempt to index a nil value\nstack traceback:\n" +
      "\tClasses/PassiveSpec.lua:2654: in function 'NodeInKeystoneRadius'\n" +
      "\tClasses/PassiveSpec.lua:1888: in function 'BuildAllDependsAndPaths'";
    assert.equal(
      sanitizeBridgeError(msg, { debug: false }),
      "attempt to index a nil value (at Classes/PassiveSpec.lua:2654 in NodeInKeystoneRadius)",
    );
  });

  it("reduces absolute and truncated sources to the file name and skips unrelated frames", () => {
    const abs = "/opt/pob2/Modules/Build.lua:9: boom\nstack traceback:\n\t[C]: in ?";
    assert.equal(sanitizeBridgeError(abs, { debug: false }), "boom (at Build.lua:9)");
    const trunc =
      "...ne/poe2/assets/lua/headless_runner.lua:460: bad\nstack traceback:\n" +
      "\t...ne/poe2/assets/lua/headless_runner.lua:460: in function <...>";
    assert.equal(sanitizeBridgeError(trunc, { debug: false }), "bad (at headless_runner.lua:460)");
    assert.equal(sanitizeBridgeError("plain failure", { debug: false }), "plain failure");
  });

  it("handles adversarial repeated punctuation without polynomial backtracking", () => {
    const bangs = "!".repeat(30_000);
    assert.equal(sanitizeBridgeError(bangs, { debug: false }), bangs);

    const fakeLua = ".lua:".repeat(5_000);
    assert.equal(sanitizeBridgeError(fakeLua, { debug: false }), fakeLua);
  });
});
