# SPDX-License-Identifier: GPL-3.0-or-later
"""Allow `python -m pob_cli.daemon` execution."""

from __future__ import annotations

from .client import main

if __name__ == "__main__":
    main()
