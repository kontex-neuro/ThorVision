#!/usr/bin/env python3
"""Root build entry point. Run from anywhere: python build-package.py [--help].

Implementation: tools/setup-kit/scripts/build_package.py, which reuses the
maintained exporter build_setup.py. See README.md, "Build a setup ZIP".
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / 'tools' / 'setup-kit' / 'scripts'))

from build_package import main  # noqa: E402

if __name__ == '__main__':
    sys.exit(main())
