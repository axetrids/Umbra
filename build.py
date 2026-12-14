"""Build the Umbra desktop app: python build.py  ->  dist/Umbra/Umbra.exe

Also draws static/img/umbra.ico from the same geometry as static/img/umbra.svg
(pure Python, so the build needs nothing beyond PyInstaller).
"""

from __future__ import annotations

import math
import struct
import subprocess
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ICO = ROOT / "static" / "img" / "umbra.ico"

# (cx, cy, r, stroke width) in the SVG's 64x64 space, outermost first.
RINGS = [(32.0, 32.0, r, w) for r, w in (
    (27.0, 2.7), (22.3, 2.2), (18.5, 1.8), (15.5, 1.4), (13.2, 1.05), (11.5, 0.75), (10.3, 0.5))]
CORNER = 14.0


def in_rounded_square(x: float, y: float) -> bool:
    if not (0 <= x <= 64 and 0 <= y <= 64):
        return False
    dx = max(CORNER - x, 0, x - (64 - CORNER))
    dy = max(CORNER - y, 0, y - (64 - CORNER))
    return dx * dx + dy * dy <= CORNER * CORNER


def ring_shade(x: float, y: float) -> float | None:
    """Grey level (0-1) of the ring stroke at this point, or None if off-stroke."""
    for cx, cy, r, w in RINGS:
        d = math.hypot(x - cx, y - cy)
        if abs(d - r) <= w / 2:
            # radial gradient: brighter towards the outside
            t = math.hypot(x - cx, y - cy) / (1.2 * r)
            t = min(max((t - 0.3) / 0.7, 0.0), 1.0)
            return (0xBD + (0xFF - 0xBD) * t) / 255
    return None


def render(size: int, ss: int = 4) -> bytes:
    """RGBA pixels, supersampled ss x ss for smooth edges."""
    rows = bytearray()
    scale = 64 / size
    n = ss * ss
    for py in range(size):
        rows.append(0)  # PNG filter byte
        for px in range(size):
            cover = shade = 0.0
            for sy in range(ss):
                for sx in range(ss):
                    x = (px + (sx + 0.5) / ss) * scale
                    y = (py + (sy + 0.5) / ss) * scale
                    if in_rounded_square(x, y):
                        cover += 1
                        g = ring_shade(x, y)
                        if g is not None:
                            shade += g
            a = cover / n
            v = (shade / cover) if cover else 0.0
            rows += bytes((round(v * 255), round(v * 255), round(v * 255), round(a * 255)))
    return bytes(rows)


def png(size: int) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(render(size), 9)) + chunk(b"IEND", b"")


def make_ico() -> None:
    sizes = [256, 64, 48, 32, 24, 16]
    images = [png(s) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = b""
    for s, data in zip(sizes, images):
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    ICO.write_bytes(header + entries + b"".join(images))
    print(f"wrote {ICO.relative_to(ROOT)}")


def build() -> None:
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
    make_ico()
    if "--icon-only" not in sys.argv:
        build()
