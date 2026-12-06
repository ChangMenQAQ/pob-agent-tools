-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 slim-engine passive tree fallback shield:
--   Intercepts missing TreeData/<ver>/tree.lua in launch.main:LoadTree, falls back to the
--   newest available passive tree version, and evicts stale fallback aliases once files appear.
local M = {}

local function has_tree_data_file(ver)
	if type(ver) ~= "string" or ver == "" then return false end
	local f = io.open("TreeData/" .. ver .. "/tree.lua", "r")
	if f then f:close(); return true end
	local j = io.open("TreeData/" .. ver .. "/data.json", "r")
	if j then j:close(); return true end
	return false
end

local function is_known_tree_version(ver)
	if type(ver) ~= "string" or ver == "" or type(treeVersionList) ~= "table" then return false end
	for i = 1, #treeVersionList do
		if treeVersionList[i] == ver then return true end
	end
	return false
end

function M.create(resolve_tab_class)
	local st = {
		installed = false,
		fallbacks = {},
		fallbackVersions = {},
	}

	local function pick_fallback_tree_version(main_obj, requested)
		local cached = type(main_obj) == "table" and type(main_obj.tree) == "table" and main_obj.tree or nil
		local function usable(ver)
			if type(ver) ~= "string" or ver == "" or ver == requested then return false end
			if cached and type(cached[ver]) == "table" and st.fallbackVersions[ver] == nil then return true end
			return has_tree_data_file(ver)
		end
		if usable(latestTreeVersion) then return latestTreeVersion end
		if type(treeVersionList) == "table" then
			for i = #treeVersionList, 1, -1 do
				local ver = treeVersionList[i]
				if usable(ver) then return ver end
			end
		end
		return nil
	end

	local function record_missing_tree_fallback(requested, fallback)
		local req = tostring(requested or "")
		local fb = tostring(fallback or "")
		for i = 1, #st.fallbacks do
			if st.fallbacks[i].requestedTreeVersion == req then return end
		end
		st.fallbacks[#st.fallbacks + 1] = {
			issue = "#tree-data-missing",
			code = "missing_tree_version_fallback",
			severity = "warning",
			requestedTreeVersion = req,
			fallbackTreeVersion = fb,
			message = string.format(
				"TreeData/%s/tree.lua is missing in this slim PoB2 engine; fell back to tree version '%s'. Run `pob2 update` to install all passive tree versions.",
				req, fb
			),
		}
	end

	local function wrap_tree_tab_class()
		local cls = resolve_tab_class(TreeTabClass, "treeTab")
		if type(cls) ~= "table" or type(cls.Load) ~= "function" then return false end
		if cls._pob2_tree_fallback_reset then return true end
		local orig_load = cls.Load
		cls.Load = function(self, xml, dbFileName)
			st.fallbacks = {}
			return orig_load(self, xml, dbFileName)
		end
		cls._pob2_tree_fallback_reset = true
		return true
	end

	local function wrap_load_tree()
		local m = type(launch) == "table" and launch.main or nil
		if type(m) ~= "table" or type(m.LoadTree) ~= "function" then return false end
		if m._pob2_tree_fallback_shield then
			st.installed = true
			return true
		end
		local orig_load_tree = m.LoadTree
		local resolving_tree_versions = {}
		m.LoadTree = function(self, treeVersion)
			if type(treeVersion) ~= "string" or treeVersion == "" then
				return orig_load_tree(self, treeVersion)
			end
			local mapped = st.fallbackVersions[treeVersion]
			if mapped then
				if has_tree_data_file(treeVersion) then
					st.fallbackVersions[treeVersion] = nil
					if type(self.tree) == "table" then
						self.tree[treeVersion] = nil
					end
				elseif type(self.tree) == "table" and self.tree[treeVersion] ~= nil then
					record_missing_tree_fallback(treeVersion, mapped)
					if type(data) == "table" and type(data.setJewelRadiiGlobally) == "function" then
						data.setJewelRadiiGlobally(mapped)
					end
					return self.tree[treeVersion]
				end
			end
			if type(self.tree) == "table" and self.tree[treeVersion] ~= nil then
				return orig_load_tree(self, treeVersion)
			end
			if is_known_tree_version(treeVersion) and not has_tree_data_file(treeVersion) then
				local fallback_ver = pick_fallback_tree_version(self, treeVersion)
				if not fallback_ver or fallback_ver == treeVersion or resolving_tree_versions[fallback_ver] then
					error(
						"TreeData/" .. treeVersion .. "/tree.lua is missing and no fallback passive tree is available; run 'pob2 update' or 'pob2 bootstrap'",
						0
					)
				end
				resolving_tree_versions[treeVersion] = true
				local ok_fb, fallback_tree = pcall(self.LoadTree, self, fallback_ver)
				resolving_tree_versions[treeVersion] = nil
				if not ok_fb then
					error(fallback_tree, 0)
				end
				if type(self.tree) == "table" then
					self.tree[treeVersion] = fallback_tree
				end
				st.fallbackVersions[treeVersion] = fallback_ver
				if type(data) == "table" and type(data.setJewelRadiiGlobally) == "function" then
					data.setJewelRadiiGlobally(fallback_ver)
				end
				record_missing_tree_fallback(treeVersion, fallback_ver)
				return fallback_tree
			end
			return orig_load_tree(self, treeVersion)
		end
		m._pob2_tree_fallback_shield = true
		st.installed = true
		return true
	end

	return {
		ensure_hooks = function()
			wrap_tree_tab_class()
			wrap_load_tree()
		end,
		get_fallbacks = function()
			return st.fallbacks
		end,
		get_diagnostics = function()
			return {
				installed = st.installed,
				fallbackCount = #st.fallbacks,
				fallbacks = st.fallbacks,
			}
		end,
	}
end

return M
