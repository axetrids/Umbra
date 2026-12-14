"""Build the Umbra desktop app: python build.py  ->  dist/Umbra/Umbra.exe

The exe icon is static/img/umbra.ico, made from the logo (static/img/umbra.svg).
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ICO = ROOT / "static" / "img" / "umbra.ico"


def build() -> None:
    if not ICO.exists():
        raise SystemExit(f"missing {ICO.relative_to(ROOT)}")
    sep = ";" if sys.platform == "win32" else ":"
    cmd = [
        sys.executable, "-m", "PyInstaller", "desktop.py",
        "--name", "Umbra",
        "--windowed",                    # no console window
        "--noconfirm", "--clean",
        "--icon", str(ICO),
        "--add-data", f"static{sep}static",
        "--collect-data", "ytmusicapi",  # locale files
        "--collect-submodules", "uvicorn",
        "--collect-submodules", "yt_dlp",
    ]
    print(" ".join(cmd))
    subprocess.run(cmd, cwd=ROOT, check=True)
    print(f"\nbuilt {ROOT / 'dist' / 'Umbra' / 'Umbra.exe'}")


if __name__ == "__main__":
    build()
