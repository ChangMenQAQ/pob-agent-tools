---
name: pob-poe2
description: PoE2 (流放之路2/降临) headless PoB2 (`pob2`): diagnose, audit, what-if, craft, securable trade2, WeGame, Spirit/instill/rune/tablet. 精魂 护符 涂灌 符文 石板 做装 市集 预兆 渎灵 神圣化 Waystone Charm Omen.
---

# PoE2 0.5.5+ Headless PoB2 (`pob2`)

> **首屏硬红线**:
> 1. **禁复写长导出码**：**严禁将聊天框贴入的长导出码原样复写进文件**、回显原文/Cookie，或拼超长参数（防 `WinError 206`）；改用链接（`pobb.in`/`poe2db.tw`/`poe.ninja/poe2`/`maxroll`/WeGame）或本地路径（`pob2 load build.xml`），单件用 `--file -`（stdin）。
> 2. **沙箱权限逃生**：遇 `%LOCALAPPDATA%` 无写权限（`WinError 5`/`EACCES`/`PermissionError`），先设 `POB2_RUNTIME_DIR=<当前工作区>/.pob2-runtime`，严禁翻源码或静态表硬猜。
> 3. **先答后证 / 一次命中即收口**：单条 `pob2 ground` 或 `--json` 已能回答时直接先给结论再附证据，严禁串跑冗余 `--help` 或无目的连续探查。

## 1. Empirical Guardrails & PoE2 `0.5.5+` Rules
1. **禁翻源码取契约**：查 `--json` 信封、错误码、字段名等 CLI 契约时，**跑 1 条正常 `--json` + 1 条故意报错 `--json` 读真实输出，绝对禁止遍历或读取 `site-packages`、`pob2_cli` 或 Lua 引擎源码**。
2. **查两次无果即 `[PoB2未模拟]`**：`pob2 ground` 与 `pob2 item inspect`/`db` 核查（至多 2 次）仍拿不到目标机制或字段（如碑牌剩余充能、3 合 1 规则）时，**立即标 `[PoB2未模拟]` 直说并仅列已确认的基底/词缀事实，严禁换词反复探 CLI**。
3. **CoW `restoreFallback` 诚实转述 & 缺文件单次止损**：
   - `pob2 what-if` 默认内存 CoW 不落盘（`applied=false`，原构筑/等级不变）；**返回非空 `restoreFallback`（通过 `re-importing the build` 恢复基线）时必须原样转述，严禁漏报**。
   - 本地 XML/输入文件路径不存在（`not found`）**只试 1 次即停**，直报文件不存在并请用户提供正确路径，严禁重试或编造数值。
4. **Measured Only & PoE2 `0.5.5+` Core** (never guess or apply PoE1 rules):
   - **Defenses/Conv/Skills**: Armour BEFORE Ele Res; 50% Block cap; Deflection; Chaos **2x** vs ES; Bleed/Poison bypass ES; 2-step conversion; Quality = **1% MORE**; `gemFamily`/Lineage/global-res 1-copy; Meta Energy.
   - **Spirit/Swap & WeGame**: 未保留精魂 `< 0` 直判**不可上线进图**并审计 WS1/WS2（`allocMode 0|1|2`）精魂与生存；国服 WeGame 导入须如实转述 `warnings`（丢失天赋、主技能校准、符文门槛、API 缺项），禁称完美无损。
   - **Crafting Floor**: `0.2.1+` **`T1` 最强**；地板 **Greater/Perfect 蜕变·增幅 = `55/70`，富豪·崇高·混沌 = `35/50`**；**点金石（Alchemy）仅吃普通白装**直变 4 词稀有。
   - **Crafting Limits**: 限 **1 `Crafted`**（破裂占槽，`Desecrated` 限 1）；无 Scouring/Alteration/Homogenising/Recombinator；`Sanctified` `0.78x-1.22x`。
   - **Resists & Trade2**: 抗性仅 Cap + Overcap（`--overcap 20`，`--chaos-floor`/`--chaos-target`），**禁止三抗配平**。`pob2 trade` 锁 `securable`（Instant Buyout），无 `--status` 覆盖。

## 2. `--json` 信封自省 & 错误码速查
- **成功信封**：`{"ok": true, "game": "poe2", ...}`（跑 1 次真 `--json` 自省键名，配合 `--fields a,b` / `--section` 投影）。
- **失败信封（`rc=1` 非零）**：`{"ok": false, "game": "poe2", "errorKind": "...", "code": "POE2-...", "error": "..."}`（`code`/`error` 顶层，无半截业务字段，stdout 纯 JSON、stderr 为空；汇报拦截须写明错误码与 `rc=1`）。
- **常用错误码（`rc=1`）**：`POE2-REQUEST-ERROR`（缺参/缺构筑）｜`POE2-INVALID-FIELD`（非法 `--fields`）｜`POE2-UNKNOWN-BASE`（基底未收录进目录/词库缺口，如部分中文官译石板，须判为**目录未收录缺口**而非物品不存在）。
- **跨代拦截（`rc=1`）**：`POE2-CROSS-GAME-BLOCK`（PoE1 专属基底如 `Viridian Jewel` 硬拦截，点名基底并给 PoE2 替代）。
- **退出码 & 输出**：`0` OK；`1` 请求/护栏/字段错误；`5` 守护进程/LuaJIT 故障（`pob2 status`，`pob2 stop`/`bootstrap`）。默认 Markdown；`--json`（`--compact`/`--out`）。

## 3. Command Index & Slot Contract
Workflow: `load`/`import` -> `diagnose`/`audit` -> `what-if`/solvers -> `--apply` (`undo`/`redo`) -> `export`.
```powershell
pob2 load <src> [--target main|ref] | pob2 import <src> [--load] [--xml-out f]
pob2 diagnose|summary|audit [--overcap 20] [--chaos-floor 0] [--section S] [--fields F]
pob2 compare [REF] | pob2 diff <src> | pob2 items|skills|tree|config|notes|export [--xml]
pob2 ground "<kw>" [--category C] [--limit 10]   # <15ms daemon-free
pob2 what-if equip|tree|skill|config|apply ... [--apply]   # CoW rollback by default
pob2 item inspect|db | pob2 instill rank|lookup|bridge | pob2 rune rank|inspect
pob2 fix-gaps [--overcap 20] [--apply] | pob2 spirit [--budget 220] [--apply]
pob2 craft inspect|odds|plan|next (--want "<mod>" | --outcomes) ...   # --want ONLY
pob2 trade link|recommend --slot S [--league L] [--budget N] [--ehp-weight W]
pob2 bootstrap | status | lang [zh-CN|zh-TW|en] | update | stop | help --brief
```
- **Build Slot**: `--target` = build (`main`/`ref`, default `POB2_SLOT`/`main`).
- **Gear Slot**: `--slot` = `Weapon 1..2`, `Weapon 1..2 Swap`, `Helmet`, `Body Armour`, `Gloves`, `Boots`, `Amulet`, `Ring 1..3`, `Belt`, `Flask 1..2`, `Charm 1..3`.
- **Env**: `POB2_POESESSID` (`POB2_POE_COOKIE`), `POB2_PROXY`, `POB2_RUNTIME_DIR`, `POB2_GITHUB_MIRROR`, `POB2_SOURCE`.

## 4. Reference Guides (Load On Demand)
- Build I/O, CoW `what-if` (`restoreFallback`), solvers, WeGame warnings, CN install & `POB2_RUNTIME_DIR`: `references/audit-and-whatif.md`
- `pob2 item` & `pob2 craft` full flags, currency floors (`55/70`, `35/50`), PoE2 `0.5.5+` legality: `references/craft-and-items.md`
- `pob2 trade` (`--ehp-weight`, `securable`, `POB2_POESESSID` auth & scope): `references/trade.md`
