#!/usr/bin/env python3
"""Packs the program into one executable file, cli/dist/nutrition."""

import zipapp
from pathlib import Path

folder = Path(__file__).resolve().parent
target = folder / "dist" / "nutrition"
target.parent.mkdir(exist_ok=True)
# Compiled files hold local paths.
zipapp.create_archive(folder / "src", target, interpreter="/usr/bin/env python3", main="nutrition.cli:main",
                      filter=lambda path: "__pycache__" not in path.parts)
print(target.relative_to(Path.cwd()) if target.is_relative_to(Path.cwd()) else target)
