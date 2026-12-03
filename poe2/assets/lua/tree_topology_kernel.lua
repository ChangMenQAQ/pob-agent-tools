-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Runtime Passive Tree Topology RPC (`get_tree_topology`).
-- Returns deterministic array of passive nodes aligned with `analyzer/src/jewel/topology.ts`,
-- avoiding on-disk `tree.lua` regex reparsing while remaining 100% dynamic across tree versions.
local H = require("pob_host")
local M = {}

local topology_cache = {}

local function resolve_tree_and_version(params)
	local b = H.get_build({ rebuild = false, optional = true })
	local spec = b and b.spec or nil
	local req_ver = type(params) == "table" and type(params.version) == "string" and params.version ~= "" and params.version or nil
	if not req_ver and type(spec) == "table" and type(spec.tree) == "table" and type(spec.tree.nodes) == "table" then
		return spec.tree, tostring(spec.treeVersion or latestTreeVersion or "runtime")
	end
	local ver = req_ver or (type(spec) == "table" and spec.treeVersion) or latestTreeVersion or "runtime"
	local m = type(launch) == "table" and launch.main or nil
	if type(m) == "table" and type(m.LoadTree) == "function" then
		local loaded = m:LoadTree(ver)
		if type(loaded) == "table" and type(loaded.nodes) == "table" then
			return loaded, tostring(ver)
		end
	end
	if not req_ver and type(spec) == "table" and type(spec.tree) == "table" and type(spec.tree.nodes) == "table" then
		return spec.tree, tostring(spec.treeVersion or ver)
	end
	error("PoB2 passive tree unavailable for version " .. tostring(ver), 0)
end

local function build_topology_payload(tree, tree_ver)
	local group_index = {}
	for gid, grp in pairs(tree.groups or {}) do
		if type(gid) == "number" and type(grp) == "table" then
			group_index[grp] = gid
		end
	end

	local valid_ids, sorted_ids = {}, {}
	for id, node in pairs(tree.nodes or {}) do
		if type(id) == "number" and id > 0 and type(node) == "table"
			and node.type ~= "OnlyImage" and node.isOnlyImage ~= true
			and type(node.x) == "number" and type(node.y) == "number" then
			valid_ids[id] = true
			sorted_ids[#sorted_ids + 1] = id
		end
	end
	table.sort(sorted_ids)

	local sockets = type(tree.sockets) == "table" and tree.sockets or {}
	local nodes = {}
	for idx = 1, #sorted_ids do
		local id = sorted_ids[idx]
		local node = tree.nodes[id]
		local name = tostring(node.dn or node.name or "")
		local low_name = name:lower()
		local ntype = tostring(node.type or "Normal")
		local is_asc = (type(node.ascendancyName) == "string" and node.ascendancyName ~= "") and true or false
		local is_jewel = (not is_asc) and (low_name ~= "charm socket") and (
			ntype == "Socket" or node.isJewelSocket == true or sockets[id] ~= nil or low_name == "jewel socket"
		) and true or false
		local is_keystone = (ntype == "Keystone" or node.isKeystone == true) and true or false
		local is_notable = (ntype == "Notable" or node.isNotable == true) and true or false
		local is_class_start = (ntype == "ClassStart" or node.classesStart ~= nil or node.classStartIndex ~= nil) and true or false
		local is_asc_start = (ntype == "AscendClassStart" or node.isAscendancyStart == true) and true or false
		local gid = (type(node.g) == "number" and math.floor(node.g))
			or (type(node.group) == "number" and math.floor(node.group))
			or (type(node.group) == "table" and group_index[node.group])
			or -1

		local stats = {}
		if type(node.sd) == "table" then
			for i = 1, #node.sd do
				if type(node.sd[i]) == "string" then stats[#stats + 1] = node.sd[i] end
			end
		end

		local neighbors, seen_nb = {}, {}
		if type(node.linkedId) == "table" then
			for i = 1, #node.linkedId do
				local nb = node.linkedId[i]
				if type(nb) == "number" and nb ~= id and valid_ids[nb] and not seen_nb[nb] then
					seen_nb[nb] = true
					neighbors[#neighbors + 1] = nb
				end
			end
			table.sort(neighbors)
		end

		local entry = {
			id = id,
			name = name,
			type = ntype,
			x = node.x,
			y = node.y,
			isJewelSocket = is_jewel,
			isKeystone = is_keystone,
			isNotable = is_notable,
			isClassStart = is_class_start,
			isAscendancyStart = is_asc_start,
			isAscendancy = is_asc,
			group = gid,
			stats = stats,
			neighbors = neighbors,
		}
		if type(node.hash) == "string" and node.hash ~= "" then
			entry.hash = node.hash
		end
		nodes[idx] = entry
	end

	return {
		game = "poe2",
		treeVersion = tree_ver,
		nodeCount = #nodes,
		nodes = nodes,
	}
end

local function rpc_get_tree_topology(params)
	local tree, tree_ver = resolve_tree_and_version(params)
	local cached = topology_cache[tree_ver]
	if cached ~= nil and cached._treeRef == tree then
		return cached.payload
	end
	local payload = build_topology_payload(tree, tree_ver)
	topology_cache[tree_ver] = { _treeRef = tree, payload = payload }
	return payload
end

M.rpc_handlers = {
	get_tree_topology = rpc_get_tree_topology,
}

return M
