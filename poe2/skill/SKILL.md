---
name: pob-poe2
description: PoE2 (流放之路2/降临) headless PoB2 (`pob2`): diagnose, what-if, craft, securable trade, tablet/relic, WeGame, Spirit/instill/rune. 精魂 护符 涂灌 符文 PoE2做装 PoE2市集 碑牌 石板 圣物 预兆 Waystone Charm Omen.
---

# PoE2 Headless PoB2 Skill (`pob4agents2`, `pob2`)

> **首屏红线**
> 1. **禁复写长导出码**：禁把长导出码复写进文件或裸传/回显（`>4,096` 字符触发拒收/`WinError 206`）；优先 `--clipboard`、`@file`、`-` stdin，禁回显原文/Cookie。
> 2. **沙箱权限逃生**：遇 `%LOCALAPPDATA%` 写权限错（`WinError 5`/`EACCES`/`POE2-RUNTIME-DIR-PERMISSION`），立即设 `POB2_RUNTIME_DIR=<当前工作区>/.pob2-runtime`，禁翻源码或静态表硬猜。
> 3. **先答后证 / 一次命中即收口**：单条 `pob2 ground` 或 `--json` 已够用时直接落结论附证据，禁串跑冗余 `--help` 或无目的探查。

## 1. 实证执行红线（CLI 契约与止损）
1. **禁翻源码取契约**：查 `--json` 信封/错误码/字段名，跑 1 条正常 `--json` + 1 条故意失败 `--json` 读真实输出；**严禁遍历或读取 `node_modules`、`poe2/packages` 或引擎源码**。
2. **查两次无果即 `[PoB2未模拟]` 直说**：`pob2 ground` 与 `pob2 item inspect`/`db` 核查（至多 2 次）仍无机制建模（如碑牌剩余充能、3 合 1 合成），**立即标 `[PoB2未模拟]` 直说并仅列已确认基底事实，严禁换词盲探 CLI 撞步顶**。
3. **CoW `restoreFallback` 诚实转述 + 缺文件单次止损**：
   - `what-if` 默认 `applied=false` 内存试算不落盘；**若返回非空 `restoreFallback`（重导构筑恢复漂移兜底），必须原样向用户转述，严禁漏报**。
   - 本地文件不存在（`not found`）只试 1 次即停，直报缺失并请用户提供正确路径，禁重试与编造。
4. **`--json` 信封与核心错误码速查**：
   - 成功（`rc=0`）：`{"ok": true, "game": "poe2", ...}`（跑 1 次真 `--json` 自省键名，用 `--fields a,b`/`--section` 投影）。
   - 失败（`rc=1`）：`{"ok": false, "game": "poe2", "errorKind", "code": "POE2-...", "error"}`（顶层报错，连同错误码与 `rc=1` 汇报）。
   - `POE2-REQUEST-ERROR`/`POE2-INVALID-ARGS`/`POE2-INVALID-FIELD`/`POE2-NO-BUILD`（`rc=1`）：参数、空槽或投影字段非法。
   - `POE2-UNKNOWN-BASE`/`POE2-CROSS-GAME-BLOCK`（`rc=1`）：基底缺口或 PoE1 基底拦截（给 PoE2 替代）。
   - `POE2-NO-OP`/`POE2-CLI-MIGRATION`（`rc=1`）：空试算或旧命令拦截；`rc=5` 为守护进程/引擎故障（`status`/`stop`/`bootstrap`）。
5. **红字闸门**：`redTextGate.required=true` 时优化/换装/市集/符文先停问，禁跑下游、自填 `--red-text-ack` 或塞 `--custom-mods`（见 `references/`）。

## 2. PoE2 `0.5.5+` / `1.0` 核心铁律
- **实测数字唯一真源**：DPS、EHP、抗性、精魂、做装概率必须来自 `pob2` 输出，禁记忆估算或套 PoE1 规则。
- **防御/转化/技能**：护甲先于元素抗；基础格挡上限 50%；Deflection；混沌对 ES 2x；流血/中毒穿透 ES；两步终态转化；品质 = **1% MORE**；`gemFamily` 单技能限 1 份，普通辅助可叠加，Lineage 与全局保留限 1 份。
- **抗性铁律（`cap_plus_overcap_buffer`）**：满抗 + 溢抗冗余（`--overcap 20`、`--chaos-floor`/`--chaos-target`），**严禁三抗配平**。
- **精魂与双武器组**：未保留精魂 `< 0` 直判不可上线进图并做 WS1/WS2 切套审计（`allocMode 0|1|2`, `set1`/`set2`, `Charm 1..3`）。
- **做装铁律**：`0.2.1+` `T1` 最强；Greater/Perfect 词级地板（蜕变·增幅 `55/70`，富豪·崇高·混沌 `35/50`）；点金石仅吃白装直变 4 词稀有；单件 1 条 `Crafted`（破裂占槽，`Desecrated` 限 1）；无重铸/改造/同化预兆/合成器；`Sanctified` `0.78x-1.22x`。
- **WeGame 与 Trade2**：国服 WeGame 导入如实转述 `warnings`（断连节点、主技能校准、非萨满 Bonded 符文、API 缺项），禁称无损导入。`trade`/`tablet` 硬锁 `securable` 一口价，禁密语与 `--status`；Cookie 仅走 `POB2_POESESSID`/`POB2_CN_POESESSID`。

## 3. 核心命令与 `0.4 -> 0.5` 迁移速查（`--target` 构筑槽，`--slot` 装备槽）
- **`0.4 -> 0.5` 迁移**：`uniques -> item db`｜`rank-instill -> instill rank`｜`what-if <equip|tree|skill|config|apply>`（顶层不再传 `--slot`）｜`craft --want`（非 `--target`）。
```powershell
pob2 load <src> [--target main|ref] | pob2 import <src> [--load] [--xml-out f] # --clipboard/@file/-/URL/WeGame
pob2 diagnose [--overcap 20] [--chaos-floor 0] [--node-power] [--section S] [--fields F]
pob2 summary [--section S] [--fields F] | pob2 audit [--overcap 20] [--chaos-floor 0]
pob2 compare [REF] [--ref-target ref] | pob2 diff <src> | pob2 ground "<kw>" [--limit 10]
pob2 items [--slot S] | pob2 skills | pob2 tree | pob2 config | pob2 notes | pob2 export [--xml]
pob2 what-if <equip|tree|skill|config|apply> ... [--apply] # CoW 默认回滚; undo/redo 撤销
pob2 item inspect [--slot S|--text T|--file f] [--base B] [--ilvl 82] | pob2 item db --slot S [--limit 15]
pob2 instill <rank|lookup|bridge> | pob2 rune <rank|inspect> --slot S
pob2 fix-gaps [--overcap 20] [--chaos-target 0] [--apply] | pob2 spirit [--budget 220] [--apply]
pob2 trade <link|recommend> --slot S [--league L] [--budget N] [--ehp-weight W]
pob2 tablet <plan|inspect|regex> [--realm intl|tw|cn] | pob2 regex waystone --list
pob2 craft <inspect|odds|plan|next> --base "<Base>" --ilvl 82 --want "<mod>" [--buy-price P]
pob2 bootstrap [--proxy URL] [--mirror URL] | pob2 status [--no-start] | pob2 lang [zh-CN|zh-TW|en] | pob2 stop
```

## 4. 按需深潜参考（不预读）
- I/O、CoW `what-if` 完整参数、`restoreFallback`、WeGame `warnings`、求解器与沙箱/GitCode 安装：`references/audit-and-whatif.md`
- `pob2 item`/`craft` 完整参数、`0.2.1+` 词级地板、`0.5.5+` 合法性与 `stale-base`：`references/craft-and-items.md`
- `pob2 trade`（`--ehp-weight`、`securable`、`POB2_*` 认证）与 `pob2 tablet`/圣物：`references/trade-and-tablets.md`
- 验证/消融/记忆：`references/knowledge-and-verify.md`
