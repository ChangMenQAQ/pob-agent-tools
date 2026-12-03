# Security Policy

## Supported versions

Each product fixes security issues in its latest release only:

| Product | Supported | Upgrade |
| :--- | :--- | :--- |
| `pob4agents` (`pob`, Path of Exile 1) | the latest `v*` release | `pob self-update`, the `install.ps1` / `install.sh` one-liner, or `scoop update pob` |
| `pob4agents2` (`pob2`, Path of Exile 2) | the latest `poe2-v*` release, or `main` until the first one | rerun the `install-poe2.ps1` / `install-poe2.sh` one-liner |

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report privately through GitHub: open the repository's **Security** tab and choose
**Report a vulnerability** (GitHub private vulnerability reporting). Include:

- the affected product and version (`pob --version` or `pob2 --version`) and platform
- steps or a minimal input that reproduces the issue
- the impact you expect (for example token leak, loopback daemon exposure, unsafe file write)

We aim to acknowledge reports within 7 days and to ship a fix or mitigation in the next release.

## Scope

In scope: the `pob` CLI and daemon in `poe1/cli/`, the `pob2` CLI, daemon, and packages in
`poe2/` (`poe2/apps/cli/`, `poe2/packages/`, `poe2/assets/`), the install scripts
(`install.ps1`, `install.sh`, `install-poe2.ps1`, `install-poe2.sh`), the Scoop manifests
in `bucket/`, the bundled skills, and the release workflows.

Out of scope: Path of Building itself, PobTools, poe.ninja, poedb, the official trade site, and other
third-party services the CLI talks to. Report those to their maintainers.
