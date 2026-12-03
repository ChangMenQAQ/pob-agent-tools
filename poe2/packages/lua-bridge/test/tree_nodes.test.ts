// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readTreeLuaNodes } from "@pob4agents/lua-bridge";

const TREE_LUA = `return {
  nodes = {
    [100] = {
      name = " Warrior ",
      classesStart = { "Warrior", "Marauder" },
      group = 7,
      orbit = 0,
      orbitIndex = 0,
      connections = { [1] = { id = 200, orbit = 0 }, [2] = { id = 300, orbit = 2 } },
    },
    [200] = {
      ["name"] = "Jewel Socket",
      ["isJewelSocket"] = true,
      ["x"] = -12.5,
      ["y"] = 40,
      ["stats"] = { [1] = "isNotable = true" },
    },
    [300] = {
      name = "Ascendant",
      ascendancyName = "Titan",
      isAscendancyStart = true,
      classStartIndex = 3,
    },
    [400] = { isOnlyImage = true, isMastery = true },
  },
}`;

describe("@pob4agents/lua-bridge readTreeLuaNodes", () => {
  it("reads each node's own fields in file order, both field spellings", () => {
    const nodes = readTreeLuaNodes(TREE_LUA);
    assert.deepEqual(
      nodes.map((n) => n.id),
      [100, 200, 300, 400],
    );
    const [start, socket, asc, art] = nodes;
    assert.ok(start && socket && asc && art);

    assert.equal(start.name, "Warrior");
    assert.equal(start.hasClassesStart, true);
    assert.deepEqual(start.classesStart, ["Warrior", "Marauder"]);
    assert.deepEqual(start.connections, [200, 300]);
    assert.deepEqual([start.group, start.orbit, start.x], [7, 0, null]);

    assert.equal(socket.isJewelSocket, true);
    assert.deepEqual([socket.x, socket.y], [-12.5, 40]);
    // A flag inside a nested table is not the node's own.
    assert.equal(socket.isNotable, false);

    assert.equal(asc.ascendancyName, "Titan");
    assert.equal(asc.isAscendancyStart, true);
    assert.equal(asc.classStartIndex, 3);
    assert.equal(asc.hasClassesStart, false);

    assert.deepEqual([art.isOnlyImage, art.isMastery, art.name], [true, true, ""]);
  });

  it("returns no nodes for text without a nodes table", () => {
    assert.deepEqual(readTreeLuaNodes("return { groups = {} }"), []);
  });
});
