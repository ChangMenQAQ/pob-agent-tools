# pob4agents2（`pob2`，流放之路 2）

**简体中文** | [English](README_EN.md)

专为 AI Agent 打造的无头 Path of Building 2，支持 PoE2 `0.5.5+`：国服 WeGame 免密分享链接导入、`pob2 craft` 做装概率与 MDP 路线、涂灌与符文/灵魂核心帕累托榜、抗性补满留余量（绝不三抗配平）、精魂背包以及锁定一口价（`securable`）的三服市集工具。

`pob2` 以纯 TypeScript 构建，面向 5 大平台（Windows x64、macOS arm64/x64、Linux x64/arm64）打包为独立单文件可执行程序（Node SEA），**用户机器无需安装 Python 或 Node.js**（旧版 Python 包与 PyPI `pob4agents2` 已停止维护，终端发行包绝不混装双运行时）。

流放之路 1 请用 `pob`，见[仓库首页](../README.md)。

## 1. 安装 `pob2`

所有官方安装通道都会自动校验 `SHA256SUMS.txt` 与 Ed25519 签名（`SHA256SUMS.txt.sig`）：

- **Windows x64（一键脚本）**：
  ```powershell
  irm https://raw.githubusercontent.com/exilemoulei/pob4agents/main/install-poe2.ps1 | iex
  ```
- **Windows x64（Scoop）**：
  ```powershell
  scoop bucket add pob https://github.com/exilemoulei/pob4agents
  scoop install pob2
  ```
- **macOS / Linux（arm64 & x64）**：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/exilemoulei/pob4agents/main/install-poe2.sh | bash
  ```

> [!TIP]
> **国内直连加速（官方 GitCode 镜像：`https://gitcode.com/exilemoulei/pob4agents`）**
> 访问 GitHub 不稳定时，无需配代理也能直接切到官方镜像（同样强校验 Ed25519 签名与 SHA256）：
> - Windows：`$env:POB2_SOURCE="gitcode"; irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex`
> - macOS / Linux：`POB2_SOURCE=gitcode curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | bash`
>
> 若使用本地代理或镜像前缀，运行前设置 `POB2_PROXY`（如 `http://127.0.0.1:7890`）或 `POB2_GITHUB_MIRROR`。

## 2. 初始化引擎并挂载 Agent Skill

安装完成后依次执行这 3 条命令：

```bash
pob2 bootstrap
pob2 setup --global
pob2 status
```

- `pob2 bootstrap` 自动下载精简版 PoB2 计算引擎（支持 `--proxy`、`POB2_SOURCE=gitcode`、`POB2_GITHUB_MIRROR` 或 `--from-dir "<本地目录>"` 离线导入）；如默认数据目录被杀软或沙箱拦截，设置 `POB2_RUNTIME_DIR` 指向当前工作区可写目录即可。
- `pob2 setup --global` 直接把内置的 [`skill/`](skill)（`SKILL.md` 及 `references/`）部署到各客户端技能目录（已修改过的旧文件会先备份为 `.bak`），然后**新开一个对话窗口**即可生效：

| 客户端 | 部署目录 |
| :--- | :--- |
| Claude Code | `~/.claude/skills/pob2` |
| Codex / Antigravity / OpenCode / 通用 | `~/.agents/skills/pob2` |
| DeepSeek Harness (DSH) | `~/.dsh/skills/pob2` |

只装到当前工作区运行 `pob2 setup`，工作区和主目录同时安装运行 `pob2 setup --all`。

## 3. 常用命令

```bash
pob2 load <pobb.in / poe.ninja / WeGame 链接，或 @文件 / --clipboard>
pob2 diagnose
pob2 summary
pob2 craft plan --base "Gemini Bow" --ilvl 82 --want "T1 Physical Damage"
pob2 lang zh-CN   # 可选 zh-CN / zh-TW / en
pob2 --help
```

三服市集检索硬锁即时一口价（`securable`），登录凭证仅从环境变量 `POB2_POESESSID`（国际/台服）或 `POB2_CN_POESESSID`（国服）读取，绝不写入命令行参数或日志。

## 文档与开源协议

- 文档总览（架构、全命令速查、Trade2 指南、未建模机制隔离表）：[`docs/README.md`](docs/README.md)
- 开发者与贡献指南：[`AGENTS.md`](AGENTS.md)、[`docs/ts-contributor-guide.md`](docs/ts-contributor-guide.md)
- 更新日志：[`CHANGELOG.md`](CHANGELOG.md)
- 开源协议：**`GPL-3.0-only`**，全文见 [`LICENSE`](LICENSE)，上游致谢与第三方声明见 [`ATTRIBUTION.md`](ATTRIBUTION.md)。
