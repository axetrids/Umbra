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

## Run from source

Needs Python 3.13.

```powershell
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python desktop.py     # the desktop app
```

Or as a web app: `.\.venv\Scripts\python -m uvicorn main:app --port 8000`, then open http://localhost:8000.

Build the exe yourself with `python build.py` (output in `dist\Umbra`).
