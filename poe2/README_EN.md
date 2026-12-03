# pob4agents2 (`pob2`, Path of Exile 2)

[简体中文](README.md) | **English**

Headless Path of Building 2 for AI agents, supporting PoE2 `0.5.5+`: passwordless CN WeGame share-link import, `pob2 craft` crafting odds & MDP routes, amulet instillation & rune/soul-core Pareto ranking, resistance cap+overcap fixing (never equalized), Spirit knapsack, and Instant Buyout (`securable`) Trade2 tooling.

`pob2` is built in pure TypeScript and ships as a standalone single-executable binary (Node SEA) across 5 platforms (Windows x64, macOS arm64/x64, Linux x64/arm64) — **no Python or Node.js installation is required** on the user machine (the legacy Python oracle and PyPI `pob4agents2` package are discontinued; end-user bundles never mix runtimes).

For Path of Exile 1, use `pob`: see the [repository home](../README_EN.md).

## 1. Install `pob2`

Every official install path verifies `SHA256SUMS.txt` and its Ed25519 signature (`SHA256SUMS.txt.sig`):

- **Windows x64 (install script)**:
  ```powershell
  irm https://raw.githubusercontent.com/exilemoulei/pob4agents/main/install-poe2.ps1 | iex
  ```
- **Windows x64 (Scoop)**:
  ```powershell
  scoop bucket add pob https://github.com/exilemoulei/pob4agents
  scoop install pob2
  ```
- **macOS / Linux (arm64 & x64)**:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/exilemoulei/pob4agents/main/install-poe2.sh | bash
  ```

> [!TIP]
> **Official GitCode Mirror (`https://gitcode.com/exilemoulei/pob4agents`)**
> If GitHub downloads are slow or blocked, switch to the official GitCode mirror (same Ed25519 + SHA-256 verification):
> - Windows: `$env:POB2_SOURCE="gitcode"; irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex`
> - macOS / Linux: `POB2_SOURCE=gitcode curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | bash`
>
> For proxies or mirror prefixes, set `POB2_PROXY` (e.g. `http://127.0.0.1:7890`) or `POB2_GITHUB_MIRROR` before running the installer.

## 2. Bootstrap the Engine & Install the Skill

Run these three commands once after installing:

```bash
pob2 bootstrap
pob2 setup --global
pob2 status
```

- `pob2 bootstrap` fetches the slim headless PoB2 calculation engine (honors `--proxy`, `POB2_SOURCE=gitcode`, `POB2_GITHUB_MIRROR`, and offline `--from-dir "<local-path>"`). If your default app-data folder is blocked by a sandbox or antivirus, point `POB2_RUNTIME_DIR` to a writable workspace directory.
- `pob2 setup --global` deploys the bundled [`skill/`](skill) (`SKILL.md` and `references/`) into your agent's global skills directories (existing edited copies are backed up as `.bak`). Open a **new chat window** afterward so the skill loads:

| Client | Target Directory |
| :--- | :--- |
| Claude Code | `~/.claude/skills/pob2` |
| Codex / Antigravity / OpenCode / Generic | `~/.agents/skills/pob2` |
| DeepSeek Harness (DSH) | `~/.dsh/skills/pob2` |

Run `pob2 setup` for the current workspace only, or `pob2 setup --all` for both workspace and home.

## 3. First Commands

```bash
pob2 load <pobb.in / poe.ninja / WeGame link, or @file / --clipboard>
pob2 diagnose
pob2 summary
pob2 lang en      # en / zh-CN / zh-TW
pob2 --help
```

Trade2 queries are read-only and hard-locked to Instant Buyout (`securable`). Session cookies come only from `POB2_POESESSID` (intl/tw) or `POB2_CN_POESESSID` (cn) — never pass them on the command line.

## Docs & License

- Documentation index (architecture, full command reference, Trade2 guide, unverified mechanics quarantine): [`docs/README.md`](docs/README.md)
- Contributor rules & TypeScript guide: [`AGENTS.md`](AGENTS.md), [`docs/ts-contributor-guide.md`](docs/ts-contributor-guide.md)
- Release history: [`CHANGELOG.md`](CHANGELOG.md)
- License: **`GPL-3.0-only`** — full text in [`LICENSE`](LICENSE), upstream credits and third-party notices in [`ATTRIBUTION.md`](ATTRIBUTION.md).
