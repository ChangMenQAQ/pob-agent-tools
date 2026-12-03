# SPDX-License-Identifier: GPL-3.0-only
"""Fail unless every wheel and sdist in a directory ships each ``poe2/assets/{lua,data}`` file.

The assets live outside the oracle project and reach the builds only through ``setup.py``, so a
broken hook builds a distribution without them and without an error. Usage::

    python poe2/oracle/packaging/check_dists.py --dir dist-python
"""

from __future__ import annotations

import argparse
import sys
import tarfile
import zipfile
from pathlib import Path

ASSETS_DIR = Path(__file__).resolve().parents[3] / "assets"


def _members(dist: Path) -> set[str]:
    """Paths inside ``pob2_cli/`` that a wheel or an sdist carries."""
    if dist.suffix == ".whl":
        with zipfile.ZipFile(dist) as zf:
            return {n.removeprefix("pob2_cli/") for n in zf.namelist()}
    with tarfile.open(dist) as tf:
        return {n.split("/src/pob2_cli/", 1)[1] for n in tf.getnames() if "/src/pob2_cli/" in n}


def dist_problems(dist_dir: Path, assets_dir: Path = ASSETS_DIR) -> list[str]:
    # Hidden files (.DS_Store and the like) are local clutter, never assets.
    want = sorted(
        f"{group}/{f.name}"
        for group in ("lua", "data")
        if (assets_dir / group).is_dir()
        for f in (assets_dir / group).iterdir()
        if f.is_file() and not f.name.startswith(".")
    )
    dists = sorted(dist_dir.glob("*.whl")) + sorted(dist_dir.glob("*.tar.gz"))
    if not want or not dists:
        return [f"no assets in {assets_dir} or no wheel/sdist in {dist_dir}"]
    probs: list[str] = []
    for dist in dists:
        have = _members(dist)
        probs += [f"{dist.name} lacks pob2_cli/{rel}" for rel in want if rel not in have]
    return probs


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dir", type=Path, required=True)
    args = parser.parse_args(argv)
    probs = dist_problems(args.dir)
    for pr in probs:
        print(f"FAIL {pr}", file=sys.stderr)
    if probs:
        return 1
    print(f"OK every wheel and sdist in {args.dir} carries the assets")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
