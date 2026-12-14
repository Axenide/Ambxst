#!/usr/bin/env python3
"""Assemble index.html from src/index.html and the widget HTML components."""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WIDGET_PATTERN = re.compile(r"^(?P<indent>[ ]*)<!-- @widget:(?P<name>[a-z]+) -->\n", re.MULTILINE)


def build() -> str:
    template = (ROOT / "src" / "index.html").read_text()

    def replace(match: re.Match) -> str:
        fragment = (ROOT / "components" / "widgets" / f"{match.group('name')}.html").read_text()
        return fragment if fragment.endswith("\n") else fragment + "\n"

    return WIDGET_PATTERN.sub(replace, template)


def main() -> None:
    output = build()
    target = ROOT / "index.html"
    if "--check" in sys.argv:
        if target.read_text() != output:
            print("index.html is out of date; run python3 build.py", file=sys.stderr)
            raise SystemExit(1)
        return
    target.write_text(output)


if __name__ == "__main__":
    main()
