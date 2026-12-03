# SPDX-License-Identifier: GPL-3.0-only
"""Build hooks that put the PoE2 runtime assets into ``pob2_cli``.

The assets live in ``poe2/assets/{lua,data}``, outside this project, so both PoE2 tracks read one
copy. A build from a checkout copies them into the build tree, never into ``src/``. An sdist carries
them at ``src/pob2_cli/{lua,data}``, where package-data finds them, so a wheel built from the sdist
needs no checkout. Everything else is configured in ``pyproject.toml``.
"""

from __future__ import annotations

import shutil
from pathlib import Path

from setuptools import setup
from setuptools.command.build_py import build_py
from setuptools.command.sdist import sdist
from setuptools.errors import SetupError

_CHECKOUT_ASSETS = Path(__file__).resolve().parents[2] / "assets"
# Keep equal to [tool.setuptools.package-data] in pyproject.toml.
_PATTERNS = {"lua": ("*.lua",), "data": ("*.json", "*.json.gz", "*.md")}
_MARKER = Path("lua", "headless_runner.lua")


def _stage_assets(package_dir: Path) -> None:
    """Fill ``package_dir/{lua,data}`` from the checkout; outside one they must already be there."""
    if (_CHECKOUT_ASSETS / _MARKER).is_file():
        for group, patterns in _PATTERNS.items():
            dest = package_dir / group
            # build/ outlives a build, so a file deleted from the checkout would ship again.
            shutil.rmtree(dest, ignore_errors=True)
            dest.mkdir(parents=True)
            for pattern in patterns:
                for src in sorted((_CHECKOUT_ASSETS / group).glob(pattern)):
                    shutil.copy2(src, dest / src.name)
    if not (package_dir / _MARKER).is_file():
        raise SetupError(
            f"PoE2 runtime assets not found: neither {_CHECKOUT_ASSETS} nor {package_dir} holds {_MARKER}. "
            "Build from a full checkout or from an sdist."
        )


class BuildPyWithAssets(build_py):
    def run(self) -> None:
        super().run()
        _stage_assets(Path(self.build_lib) / "pob2_cli")


class SdistWithAssets(sdist):
    def make_release_tree(self, base_dir: str, files: list[str]) -> None:
        super().make_release_tree(base_dir, files)
        _stage_assets(Path(base_dir) / "src" / "pob2_cli")


setup(cmdclass={"build_py": BuildPyWithAssets, "sdist": SdistWithAssets})
