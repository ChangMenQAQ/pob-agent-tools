# Changelog

## v0.11.4

### 中文

本次为小版本，修 bug 为主，另把自更新、技能部署和发行物三件事一并理顺了：
1. 自更新改读 `bucket/pob.json`，不再从仓库的 `/releases/latest` 认版本：PoE2 轨道接管 latest 之后，旧版 `pob self-update` 会把 `poe2-v0.1.7` 这种 tag 判成「已是最新」，从此静默拿不到任何更新。这一版起 PoE1 的更新通道只认自己的清单，两轨互不干扰，`pob self-update --check` 报的就是真实的 PoE1 最新版本。
2. `pob timeless` 在派发 worker 期间按 Ctrl-C 不再卡住：中断会立刻中止已经卡在引擎 RPC 上的 worker，而不是等满 30 秒超时（#191）。
3. 技能文件改为随安装包一起发：`pob setup` 直接把内置的 `skills/pob` 写到工作区（默认）、家目录（`--global`）或两处（`--all`）的 `.claude`/`.agents`/`.dsh` 下，不用再克隆仓库手工复制；你改过的副本会先留成 `*.bak`。
4. 发行物统一带上许可证正文与 NOTICES，源码文件补齐 SPDX 标识；`install.sh` 的 wheel 回退锚点修正为 `pob4agents`，PoE2 的拒绝提示也指向正确的 PoE2 安装页。

### English

This is a small release focused on bug fixes, plus a straightening out of self-update, skill deployment and the shipped artifacts:
1. Self-update now reads `bucket/pob.json` instead of the repository's `/releases/latest`: once the PoE2 track took over latest, an older `pob self-update` read a tag like `poe2-v0.1.7` as "up to date" and silently stopped updating forever. From this version on, the PoE1 update channel follows its own manifest, the two tracks no longer interfere, and `pob self-update --check` reports the real latest PoE1 version.
2. `pob timeless` no longer hangs when Ctrl-C lands while workers are being submitted: the interrupt aborts workers already blocked on an engine RPC instead of waiting out their 30-second timeout (#191).
3. The skill now ships inside the package: `pob setup` writes the bundled `skills/pob` into the workspace (default), the home directory (`--global`) or both (`--all`) under `.claude`/`.agents`/`.dsh`, so no more cloning the repository to copy it by hand; a copy you edited is kept as `*.bak` first.
4. Distributions now carry the license text and NOTICES, and source files carry SPDX identifiers; `install.sh`'s wheel fallback is anchored on `pob4agents`, and PoE2 refusals point at the correct PoE2 install page.

## v0.11.3

### 中文

本次为小版本，修 bug 为主，另加了一批防呆护栏和一个新参数：
1. `pob load` 与 `pob diagnose`（含 `--compare`）现在拒绝超过 4096 字符的内联构筑码，并提示改用文件、URL、剪贴板或标准输入：既避开 Windows 命令行 32767 字符截断（WinError 206），也不再让超长复制粘贴把对话拖成死循环。
2. 新增 `pob load --clipboard` 与 `pob diagnose --clipboard`：零依赖、跨平台读取剪贴板（Windows 走 Win32，macOS 走 `pbpaste`，Linux 走 `wl-paste`/`xclip`/`xsel`，也支持 WSL）。只接受合法的 PoB 导出码、`<PathOfBuilding` XML 或受支持的构筑链接，出错时绝不回显剪贴板原文。
3. `pob bootstrap` 增加 5 秒联网预检（离线的 `--from-dir` 跳过），失败时直接给出能照做的提示（`--proxy`/`POB_PROXY`、`POB_GITHUB_MIRROR`、`--from-dir`），不再干等下载超时。
4. 一批「静默什么都不做」的调用改成直接报错退出：空的 `batch` ops、空的 `sweep` variants（单个 variant 的空 `ops: []` 仍按原样兼容）、`item edit` 的空参数与纯空白、`--remove-mod`/`--replace-mod` 零命中（会顺带列出当前已有的词缀让你挑），以及 `config`/`set_class`/`set_group`/`switch_main`/`modify_skill` 的空操作。
5. 锁文件、暂存目录、写入权限失败时不再卡住或静默失败，直接给出下一步建议（例如设置 `POB_RUNTIME_DIR` 换个可写目录）；守护进程与自更新路径也改成快速失败。

### English

This is a small release focused on bug fixes, plus a few guardrails and one new flag:
1. `pob load` and `pob diagnose` (including `--compare`) now reject inline build codes longer than 4096 characters and point you at a file, URL, the clipboard or standard input: this avoids Windows' 32767-character command-line truncation (`WinError 206`) and stops oversized copy-paste from turning a chat into a runaway loop.
2. Added `pob load --clipboard` and `pob diagnose --clipboard`: zero-dependency, cross-platform clipboard reads (Win32 on Windows, `pbpaste` on macOS, `wl-paste`/`xclip`/`xsel` on Linux, WSL included). Only a valid PoB export code, `<PathOfBuilding` XML or a supported build URL is accepted, and raw clipboard contents are never echoed back on error.
3. `pob bootstrap` gains a 5-second connectivity precheck (skipped for offline `--from-dir`); on failure it prints guidance you can act on (`--proxy`/`POB_PROXY`, `POB_GITHUB_MIRROR`, `--from-dir`) instead of stalling on a download timeout.
4. Calls that used to silently do nothing now fail fast: empty `batch` ops, empty `sweep` variants (a single variant with `ops: []` keeps its old meaning), empty or whitespace-only `item edit` arguments, zero-match `--remove-mod`/`--replace-mod` (it lists the mods the item already has), and no-op `config`/`set_class`/`set_group`/`switch_main`/`modify_skill`.
5. Lockfile, staging and write-permission failures no longer hang or fail silently: you get the next step instead (for example setting `POB_RUNTIME_DIR` to a writable directory), and the daemon and self-update paths fail fast as well.

## v0.11.2

### 中文

本次为小版本，包含一个新特性和若干修复：
1. 新增「按需更新日志」：版本说明可以标记为需要告知用户，升级后第一次正常命令会一次性显示，且只显示一次；常规修 bug 的小版保持静默。`pob changelog` 新增 `--announced-only` 与 `--mark-seen`，`--json` 输出带 `announced` 字段；`pob self-update`、`install.ps1`、`install.sh` 升级时按同一规则处理，没标记就不弹任何东西。想彻底关掉提示可设 `POB_NO_CHANGELOG_NOTICE=1`。
2. `pob timeless`：并发上限提到 8 路并加了内存护栏（约 1.3 GB/引擎，超出自动降到安全值）；新增 `--notable` 纯查表即时筛选与 `--lut-only`，可先把候选种子按 Notable 权重秒筛，再交给无头 PoB 精算；`--mod` 的帮助文案纠偏，明确它只给珠宝自身加词缀、不做 Notable 过滤。
3. `pob trade` 全线的 `--mode` 锁定 Instant Buyout（`securable`），不再产出 In-Person 私聊模式的结果。
4. `pob map-regex` 改为用无头 PoB 对整套构筑做词缀模拟，按实际影响判定安全词缀，不再只看单条词缀。
5. 新增离线的最低兼容 PoB 版本校验（当前 `2.69.0`）：本地引擎版本过低时直接给出明确提示，而不是静默算出错误的数值。

### English

This is a small release focused on bug fixes, plus one new feature:
1. Added opt-in release notes: a version entry can be marked for announcement and is shown once, on the first normal command after an upgrade; routine bug-fix releases stay silent. `pob changelog` gains `--announced-only` and `--mark-seen`, and `--json` now reports `announced` per entry; `pob self-update`, `install.ps1` and `install.sh` follow the same rule on upgrades and print nothing when no entry is marked. Set `POB_NO_CHANGELOG_NOTICE=1` to disable the notice entirely.
2. `pob timeless`: the worker ceiling is raised to 8 with a memory guardrail (about 1.3 GB per engine; higher values are clamped), plus a new `--notable` instant lookup-table screening and `--lut-only` so candidate seeds are ranked by notable weight before headless PoB runs; the `--mod` help text now says plainly that it only adds mods to the jewel itself and is not a notable filter.
3. `pob trade` locks `--mode` to Instant Buyout (`securable`) across the board; in-person listings are no longer returned.
4. `pob map-regex` now judges affixes with headless PoB affix simulations against the whole build instead of looking at single mods.
5. Added an offline minimum compatible PoB version check (currently `2.69.0`): a too-old local engine gets an explicit hint instead of silently wrong numbers.

## v0.11.1

### 中文

本次为小版本，主要修 bug：
1. `pob tree prune` 不再把血魔法、苦行者这类「抽掉之后回蓝/回血转负」的关键天赋当成安全分支推荐（守护进程里的 CWS 循环也会被识别为不可动）。
2. `pob tree prune` 现在按最坏情况下的 DPS/EHP 损失排序，损失过大的分支直接标为不安全，不再给一个笼统的「安全」结论。
3. 修了守护进程在提前回 4xx 时没有排空小请求体的问题。
4. 新增 `pob changelog`：首装或升级后可以直接看更新说明（中英双语，随包内置，不联网）。

### English

This is a small release focused on bug fixes:
1. `pob tree prune` no longer recommends keystones such as Blood Magic or The Agnostic as SAFE when removing them turns net mana/life regen negative (a Cast when Stunned loop is now recognised as untouchable too).
2. `pob tree prune` now ranks branches by worst-case DPS/EHP loss and flags large losses as unsafe instead of returning a blanket "safe" verdict.
3. Fixed the daemon not draining small request bodies before an early 4xx response.
4. Added `pob changelog`: read the release notes right after a fresh install or an upgrade (bilingual, bundled in the package, no network).

## v0.11.0
<!-- announce -->

### 中文

0.11 新增功能
1.大幅优化了购物体验，现在生成全身装备的购买链接的速度大幅提升了！
2.现在自动脱去bd水分的功能更准确了
3.引入了造价估算功能，现在不用问主播主播这bd到底多少造价了
4.添加找星团功能，现在会直接找到你要的两个点都在外头的完美星团了！
5.大幅优化了装备查询体验，更精准了
6.pob的红字（不生效）词条现在也会被agent考虑进去了
7.现在更会考虑装备天赋之间的联动了
8.现在默认会按照dps排序来选取装备
9.国服账号导入之后会考虑星团和各种跳点珠宝的配置了（不是100%准确，请记得导出pob链接来确认）
10.纹身识别功能更好了，现在能精准的告诉你还有哪些小天赋点可以换成纹身
11.改进了召唤bd的计算支持
12.找到永恒珠宝的同时还能帮你立刻查价格了
修了啥
说实话，太多我看不过来，密密麻麻几十条
最重要的：
修好了快速模型会在原地兜圈子不调用pob，反而是自己重新实现了一遍本工具功能（而且写的烂完了）来应付用户需要，导致浪费天量token的问题
（我想破头都想不出来还能有这种bug）
以上就是本次更新的具体内容，本插件永久免费开源，由b站@流放降临-某雷 维护，喜欢的话来点个star吧！
项目地址：https://github.com/exilemoulei/pob4agents

### English

0.11 What's New
1. Massively improved the shopping experience — generating trade links for a full set of gear is way faster now!
2. Auto-dewatering (stripping inflated PoB configs) is now noticeably more accurate
3. Added build cost appraisal — no more asking streamers how much a build costs
4. Added Cluster Jewel finder — searches directly for perfect clusters with both target notables in the front!
5. Massively improved gear search — much sharper and more accurate
6. Red (unparsed/inactive) PoB mod lines are now considered by the agent too
7. Much better awareness of synergies between gear and the passive tree
8. Gear recommendations now default to sorting by DPS
9. CN profile imports now take Cluster Jewels and radius/jump jewels into account (not 100% exact — export a PoB link to double-check)
10. Better Tattoo recognition — accurately tells you which small passive nodes can still be swapped to Tattoos
11. Improved calculation support for Minion builds
12. Timeless Jewel search can now look up live prices right away
What Was Fixed
Honestly, way too many to list — dozens of fixes.
The biggest one:
Fixed a bug where fast models would loop in place instead of calling pob, instead trying to re-implement our tool's features themselves (and doing a terrible job of it) to answer the user, burning an astronomical number of tokens.
(I still can't wrap my head around how a bug like that could even exist.)
That's everything in this update! Permanently free and open-source, maintained by @moulei (https://www.youtube.com/@moulei) — if you like it, drop a Star on GitHub!
https://github.com/exilemoulei/pob4agents
