// SPDX-License-Identifier: GPL-3.0-only
import { runLuaHostCli } from "./win/lua_host.js";

const rawArgs = process.argv.slice(2);
const effectiveArgs = rawArgs[0] === "_lua-host" ? rawArgs.slice(1) : rawArgs;
process.exit(runLuaHostCli(effectiveArgs));
