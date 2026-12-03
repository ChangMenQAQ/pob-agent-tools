// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { boundLongTokens, echoArg, echoPath, echoText, echoUrl } from "@pob4agents/core";

describe("@pob4agents/core echo bounds (#TG-TS1)", () => {
  it("repeats a value up to its limit and names a longer one by size", () => {
    assert.equal(echoArg(""), "");
    assert.equal(echoArg("x".repeat(40)), "x".repeat(40));
    assert.equal(echoArg("x".repeat(41)), "<41-char argument>");
    assert.deepEqual(["Ring", "Belt"].map(echoArg), ["Ring", "Belt"]);
    assert.equal(echoUrl("u".repeat(240)), "u".repeat(240));
    assert.equal(echoUrl("u".repeat(241)), "<241-char URL>");
    assert.equal(echoUrl("https://poe.ninja/poe2\nbad"), "<26-char URL>");
    const url = `https://mirror.example.com/${"a".repeat(80)}`;
    assert.equal(echoText(url), url);
    assert.equal(echoText("x".repeat(121)), "<121-char argument>");
    assert.equal(echoPath("p".repeat(260)), "p".repeat(260));
    assert.equal(echoPath("p".repeat(261)), "<261-char path>");
  });

  it("counts code points, as the inline-input guard does", () => {
    const emoji = "\u{1F525}".repeat(40);
    assert.equal(echoArg(emoji), emoji);
    assert.equal(echoArg(`${emoji}x`), "<41-char argument>");
  });

  it("never repeats a multi-line value, however short", () => {
    assert.equal(echoArg("a\nb"), "<3-char argument>");
    assert.equal(echoText("a\u2028b"), "<3-char argument>");
    assert.equal(echoText("a\nb"), "<3-char argument>");
    assert.equal(echoPath("a\r\nb"), "<4-char path>");
  });

  it("bounds each overlong unbroken run in a message, and only those", () => {
    const url = `https://mirror.example.com/${"a".repeat(80)}`;
    assert.equal(boundLongTokens(`failed for ${url}: timeout`), `failed for ${url}: timeout`);
    assert.equal(
      boundLongTokens(`ENOTFOUND ${"h".repeat(261)} (dns)`),
      "ENOTFOUND <261-char argument> (dns)",
    );
  });
});
