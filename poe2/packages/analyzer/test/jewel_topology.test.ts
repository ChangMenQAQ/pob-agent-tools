// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeShortestPathHops,
  parseTreeTopologyFromLua,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";

// The shape of a real TreeData/0_5/tree.lua: keys in alphabetical order, no
// node x/y (positions come from group + orbit + orbitIndex), and most edges
// listed on one end only.
const TREE_LUA = `return {
  constants={
    orbitRadii={ [1]=0, [2]=82, [3]=162 },
    skillsPerOrbit={ [1]=1, [2]=12, [3]=24 }
  },
  groups={
    [1]={ nodes={ [1]=10, [2]=11, [3]=12 }, orbits={ [1]=0, [2]=2 }, x=1000, y=2000 }
  },
  nodes={
    [10]={ connections={ [1]={ id=11, orbit=0 } }, group=1, name="Start", orbit=2, orbitIndex=3, stats={} },
    [11]={ connections={ [1]={ id=12, orbit=-4 } }, group=1, name="Middle", orbit=0, orbitIndex=0,
      options={ ["Other"]={ ascendancyName="Other", isNotable=true } }, stats={} },
    [12]={ connections={}, group=1, isJewelSocket=true, name="Jewel Socket", orbit=1, orbitIndex=6, stats={} },
    [20]={ connections={ [1]={ id=21, orbit=0 }, [2]={ id=99, orbit=0 }, [3]={ id=20, orbit=0 } }, group=1, name="Left", orbit=0, orbitIndex=0, stats={} },
    [21]={ connections={}, group=1, isOnlyImage=true, name="Mastery", orbit=0, orbitIndex=0 },
    [22]={ connections={ [1]={ id=21, orbit=0 } }, group=1, name="Right", orbit=0, orbitIndex=0, stats={} },
    [30]={ ascendancyName="Other", connections={}, group=2, isAscendancyStart=true, name="Other", orbit=0, orbitIndex=0, stats={} }
  }
}`;

describe("@pob4agents/analyzer tree.lua topology", () => {
  it("places a node by its own orbit, not the orbit of its first connection", () => {
    const start = parseTreeTopologyFromLua(TREE_LUA, "0_5").nodes.get(10);
    assert.ok(start !== undefined);
    const angle = (2 * Math.PI * 3) / 24;
    assert.ok(Math.abs(start.x - (1000 + 162 * Math.sin(angle))) < 1e-6);
    assert.ok(Math.abs(start.y - (2000 - 162 * Math.cos(angle))) < 1e-6);
  });

  it("ignores keys inside a node's nested tables", () => {
    const middle = parseTreeTopologyFromLua(TREE_LUA, "0_5").nodes.get(11);
    assert.equal(middle?.isAscendancy, false);
    assert.equal(middle?.isNotable, false);
  });

  it("links every edge in both directions", () => {
    const topo = parseTreeTopologyFromLua(TREE_LUA, "0_5");
    assert.deepEqual(topo.nodes.get(10)?.neighbors, [11]);
    assert.deepEqual(topo.nodes.get(11)?.neighbors, [10, 12]);
    assert.deepEqual(topo.nodes.get(12)?.neighbors, [11]);
    assert.equal(computeShortestPathHops(topo, [12], 10), 2);
  });

  it("never links through mastery art, missing nodes or a node itself", () => {
    const topo = parseTreeTopologyFromLua(TREE_LUA, "0_5");
    assert.equal(topo.nodes.has(21), false);
    assert.deepEqual(topo.nodes.get(20)?.neighbors, []);
    assert.deepEqual(topo.nodes.get(22)?.neighbors, []);
    assert.equal(computeShortestPathHops(topo, [20], 22), null);
  });

  it("keeps each node's tree group and ascendancy start for the tree solvers", () => {
    const topo = parseTreeTopologyFromLua(TREE_LUA, "0_5");
    assert.equal(topo.nodes.get(10)?.groupId, 1);
    assert.equal(topo.nodes.get(30)?.groupId, 2);
    assert.equal(topo.nodes.get(30)?.isAscendancyStart, true);
    assert.equal(topo.nodes.get(30)?.isSmall, false);

    const { graph } = topologyToTreeGraph(topo, [7]);
    assert.deepEqual([...graph.ascendancyStartIds], [30]);
    assert.equal(graph.nodes.get(30)?.kind, "ascendancyStart");
    assert.equal(graph.nodes.get(12)?.kind, "jewel");
    assert.equal(graph.nodes.get(11)?.groupId, 1);
    assert.deepEqual(graph.goldRespecPrices, [7]);
  });
});
