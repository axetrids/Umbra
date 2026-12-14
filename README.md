<p align="center"><img src="static/img/umbra-1024.png" width="120" alt=""></p>

<h1 align="center">Umbra</h1>

<p align="center">A clean, ad-free music player for Windows, powered by YouTube Music.</p>

## What it does

- Search and play anything on YouTube Music, with no account and no ads
- Real-time synced lyrics over the blurred album art
- Playlists with your own covers, Liked Songs, history and followed artists
- Artist pages, albums, mixes and song radio
- Shows what you're playing on your Discord profile
- Share songs with `umbra://` links (paste one into the search box)

## Install

1. Download `Umbra-windows.zip` from the [latest release](../../releases/latest) and unzip it.
2. Run `install.ps1` (right-click → Run with PowerShell), or just open `Umbra.exe`.

Windows may show **"Windows protected your PC"**. That's because the app isn't
code-signed (a certificate costs money), not because anything was detected.
Click **More info → Run anyway**.

## Is it safe?

- **All the code is right here.** Nothing is hidden: it's plain Python and JavaScript.
- **The exe is built by GitHub, not on someone's PC.** Every release is made by the
  [Build workflow](.github/workflows/build.yml) on GitHub's own machines, straight from
  this code. You can see each build's log under [Actions](../../actions). A SHA256
  hash is published next to every download so you can check your file matches.
- **What it connects to:** YouTube Music (songs and info), lrclib.net (lyrics), and the
  Discord app on your own PC (only if you leave Discord status on). That's it.
- **Your data stays on your PC.** Playlists, likes and history are saved locally and
  never uploaded. No accounts, no tracking, no analytics.
- **No admin rights.** It installs into your own user folder (`%LOCALAPPDATA%\Programs\Umbra`).

Some antivirus tools flag apps packed with PyInstaller with generic names like
"Trojan.Generic" or "ML.Attribute". These are known false positives caused by how
PyInstaller bundles Python into an exe. If you'd rather not trust the exe at all, run it
from source instead (below).

## Run from source

Needs Python 3.13.

```powershell
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python desktop.py     # the desktop app
```

Or as a web app: `.\.venv\Scripts\python -m uvicorn main:app --port 8000`, then open http://localhost:8000.

Build the exe yourself with `python build.py` (output in `dist\Umbra`).
