"""Song lyrics, time-synced where possible.

Sources, best first:
  1. LRCLIB (lrclib.net, free and open): line timing for most songs, and
     per-word timing for many (its "lyricsfile").
  2. YouTube Music's own lyrics (LyricFind / Musixmatch): line timing for
     many songs, or plain text.

Result shape:
  {"synced": bool, "word_sync": bool, "source": str,
   "lines": [{"t": ms, "end": ms|None, "text": str, "words": [{"t": ms, "text": str}]|None}],
   "plain": str|None}
"""

from __future__ import annotations

import logging
import re

import httpx
import yaml

log = logging.getLogger("umbra.lyrics")

LRCLIB = "https://lrclib.net/api"
LRC_LINE_RE = re.compile(r"^\[(\d+):(\d+(?:\.\d+)?)\]\s?(.*)$")
# Bits of YouTube titles that aren't part of the song's real name.
NOISE_RE = re.compile(
    r"\s*[\(\[](?:feat\.?|ft\.?|with|official|lyric|audio|video|visuali[sz]er|explicit|clean|remaster|music video|hd|4k)[^\)\]]*[\)\]]"
    r"|\s+-\s+(?:remaster(?:ed)?|official|lyric|audio).*$",
    re.I,
)


def clean_title(title: str) -> str:
    return NOISE_RE.sub("", title or "").strip() or (title or "").strip()


def _parse_lrc(text: str) -> list[dict]:
    lines = []
    for raw in (text or "").splitlines():
        m = LRC_LINE_RE.match(raw.strip())
        if m:
            t = int((int(m.group(1)) * 60 + float(m.group(2))) * 1000)
            lines.append({"t": t, "end": None, "text": m.group(3).strip(), "words": None})
    return lines


def _parse_lyricsfile(text: str) -> list[dict]:
    """LRCLIB's YAML lyrics file: lines with start/end and per-word starts."""
    doc = yaml.safe_load(text) or {}
    lines = []
    for ln in doc.get("lines") or []:
        words = [{"t": int(w["start_ms"]), "text": str(w.get("text", ""))}
                 for w in ln.get("words") or [] if w.get("start_ms") is not None]
        lines.append({"t": int(ln.get("start_ms") or 0), "end": ln.get("end_ms"),
                      "text": str(ln.get("text") or "").strip(), "words": words or None})
    return lines


def _from_lrclib(rec: dict) -> dict | None:
    if rec.get("instrumental"):
        return {"synced": False, "word_sync": False, "source": "LRCLIB", "lines": [], "plain": None, "instrumental": True}
    lines: list[dict] = []
    if rec.get("lyricsfile") and rec.get("hasWordSync"):
        try:
            lines = _parse_lyricsfile(rec["lyricsfile"])
        except (yaml.YAMLError, KeyError, TypeError, ValueError) as e:
            log.warning("couldn't read LRCLIB word timing for %s: %s", rec.get("id"), e)
    if not lines and rec.get("syncedLyrics"):
        lines = _parse_lrc(rec["syncedLyrics"])
    if lines:
        return {"synced": True, "word_sync": any(ln["words"] for ln in lines), "source": "LRCLIB",
                "lines": lines, "plain": None}
    if rec.get("plainLyrics"):
        return {"synced": False, "word_sync": False, "source": "LRCLIB", "lines": [], "plain": rec["plainLyrics"]}
    return None


async def from_lrclib(client: httpx.AsyncClient, title: str, artist: str, album: str, duration: float) -> dict | None:
    headers = {"User-Agent": "Umbra (personal music player)"}
    params = {"track_name": clean_title(title), "artist_name": artist}
    if duration:
        params["duration"] = str(round(duration))
    try:
        r = await client.get(f"{LRCLIB}/get", params=params, headers=headers, timeout=8)
        if r.status_code == 200:
            found = _from_lrclib(r.json())
            if found:
                return found
        elif r.status_code != 404:
            log.warning("LRCLIB get returned %s", r.status_code)
        # No exact match: search and take the closest length that has lyrics.
        r = await client.get(f"{LRCLIB}/search", params={"track_name": params["track_name"], "artist_name": artist},
                             headers=headers, timeout=8)
        if r.status_code != 200:
            return None
        results = [x for x in r.json() if x.get("syncedLyrics") or x.get("plainLyrics")]
        if duration:
            results = [x for x in results if abs((x.get("duration") or 0) - duration) <= 4]
        results.sort(key=lambda x: (not x.get("syncedLyrics"), abs((x.get("duration") or 0) - (duration or 0))))
        return _from_lrclib(results[0]) if results else None
    except (httpx.HTTPError, ValueError) as e:
        log.warning("LRCLIB lookup failed for %r: %s", title, e)
        return None


def from_ytmusic(ytm, video_id: str) -> dict | None:
    """Blocking: call in a thread."""
    browse = (ytm.get_watch_playlist(video_id, limit=1) or {}).get("lyrics")
    if not browse:
        return None
    lyr = ytm.get_lyrics(browse, timestamps=True)
    if not lyr:
        return None
    source = (lyr.get("source") or "").replace("Source:", "").strip() or "YouTube Music"
    if lyr.get("hasTimestamps"):
        lines = [{"t": ln.start_time, "end": ln.end_time, "text": ln.text.strip(), "words": None}
                 for ln in lyr["lyrics"]]
        lines = [ln for ln in lines if ln["text"] and ln["text"] != "♪"] or lines
        return {"synced": True, "word_sync": False, "source": source, "lines": lines, "plain": None}
    text = lyr.get("lyrics")
    if isinstance(text, str) and text.strip():
        return {"synced": False, "word_sync": False, "source": source, "lines": [], "plain": text}
    return None
