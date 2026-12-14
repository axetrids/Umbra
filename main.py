"""Umbra: music search-and-play backend.

Search  -> ytmusicapi (songs filter); home / radio / album / playlist browsing
Resolve -> yt-dlp (audio stream URL only, cached in memory)
Play    -> /api/stream/{id} proxies bytes (with Range support) so the browser
           never talks to googlevideo directly.

Age-restricted tracks cannot be played anonymously. Two optional workarounds
(off by default, toggled from the Settings page):
  * cookies   - retry with a signed-in YouTube session (browser cookies or an
                uploaded cookies.txt). Reliable; uses your account.
  * fallback  - play a different, non-restricted upload of the same song
                (clean version, lyric video, official video...). No login, but
                the audio may differ from the original.

Run with:  uvicorn main:app --reload
Desktop:   python desktop.py  (or the packaged Umbra.exe)
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlparse

import httpx
import yt_dlp
from fastapi import Body, FastAPI, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from ytmusicapi import YTMusic

import lyrics as lyrics_src
from presence import CLIENT_ID as DISCORD_CLIENT_ID, build_activity, presence

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
)
log = logging.getLogger("music")
# httpx logs every request URL at INFO; signed googlevideo URLs are long and
# embed the client IP, so keep only its warnings.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("yt_dlp").setLevel(logging.WARNING)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
# Created on demand, only when the user changes a setting or uploads cookies.
# The desktop app points this at the user's app-data folder (UMBRA_DATA_DIR).
DATA_DIR = Path(os.environ.get("UMBRA_DATA_DIR") or BASE_DIR / "data")
SETTINGS_FILE = DATA_DIR / "settings.json"
COOKIES_FILE = DATA_DIR / "cookies.txt"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

SEARCH_LIMIT = 25
CACHE_TTL_SECONDS = 4 * 60 * 60
HOME_TTL_SECONDS = 30 * 60
FAIL_TTL_PERMANENT = 10 * 60   # unavailable / age-restricted: don't hammer YouTube
FAIL_TTL_TRANSIENT = 30
RESOLVE_CONCURRENCY = 4
RESOLVE_ATTEMPTS = 3  # first try + 2 retries
RESOLVE_BACKOFF_SECONDS = 1.0
CHUNK_SIZE = 64 * 1024
MAX_REDIRECTS = 3
# Largest body served for one ranged request. Media elements ask for "bytes=N-"
# and read only what they need; capping each response means we never pull a
# whole file from upstream for a track that gets skipped, and no response stays
# open for long. Short 206s are valid HTTP: browsers fetch the next range.
MAX_RANGE_BYTES = 1024 * 1024
RANGE_RE = re.compile(r"^bytes=(\d+)-(\d*)$")
MAX_COOKIES_BYTES = 1024 * 1024

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
BROWSE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,80}$")
ALLOWED_HOST_SUFFIXES = ("googlevideo.com", "ytimg.com")
FORWARDED_HEADERS = ("content-type", "content-length", "accept-ranges", "content-range")
SUPPORTED_BROWSERS = ("firefox", "chrome", "edge", "brave", "chromium", "opera", "vivaldi", "safari")

# The original spec asked for player_client ["android", "web"]. As of yt-dlp
# 2026.12.12 that combination yields no audio formats: the android client is
# SABR-only and the web client needs a JS challenge solver plus a PO token.
# yt-dlp's own default client set (no JS runtime needed) returns direct,
# Range-capable URLs.
PLAYER_CLIENTS = ["default"]

YDL_OPTS = {
    "format": "bestaudio/best",
    "quiet": True,
    "no_warnings": True,
    "noplaylist": True,
    "skip_download": True,
    "http_headers": {"User-Agent": USER_AGENT},
    # Route yt-dlp's own output through logging instead of bare stderr prints.
    "logger": logging.getLogger("yt_dlp"),
    # Fail fast instead of hanging a track on a stalled connection.
    "socket_timeout": 10,
    "extractor_args": {"youtube": {
        "player_client": PLAYER_CLIENTS,
        # We only use the direct audio URL. Skipping the HLS/DASH manifests saves
        # ~0.7s per resolve and avoids manifest.googlevideo.com, which was seen
        # timing out (20s x2) and stalling resolutions.
        "skip": ["hls", "dash"],
    }},
}

# --------------------------------------------------------------------------- #
# Settings (age-restriction workarounds)
# --------------------------------------------------------------------------- #

DEFAULT_SETTINGS = {
    "age_cookies": "off",      # off | browser | file
    "age_browser": "firefox",
    "age_fallback": False,
    "discord_presence": True,  # show the playing song on Discord
}


def _load_settings() -> dict:
    settings = dict(DEFAULT_SETTINGS)
    if SETTINGS_FILE.exists():
        try:
            saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            settings.update({k: saved[k] for k in DEFAULT_SETTINGS if k in saved})
        except (OSError, ValueError) as e:
            log.error("could not read %s, using defaults: %s", SETTINGS_FILE, e)
    return settings


def _save_settings() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    SETTINGS_FILE.write_text(json.dumps(settings, indent=2), encoding="utf-8")


settings = _load_settings()


def _js_runtimes() -> dict:
    """Signed-in clients need yt-dlp's JS challenge solver; use whatever is installed."""
    return {name: {} for name in ("deno", "node", "bun") if shutil.which(name)}


def _cookie_opts() -> dict | None:
    mode = settings["age_cookies"]
    if mode == "browser":
        opts = {"cookiesfrombrowser": (settings["age_browser"],)}
    elif mode == "file" and COOKIES_FILE.exists():
        opts = {"cookiefile": str(COOKIES_FILE)}
    else:
        return None
    runtimes = _js_runtimes()
    if runtimes:
        opts["js_runtimes"] = runtimes
    return opts


# --------------------------------------------------------------------------- #
# Resolution
# --------------------------------------------------------------------------- #


@dataclass
class Resolved:
    url: str
    headers: dict[str, str]
    expires_at: float
    # Set when the age-restriction fallback played a different upload.
    substitute: dict | None = None
    via: str = "direct"  # direct | cookies | fallback


@dataclass
class Failure:
    reason: str   # age_restricted | unavailable | error
    detail: str
    expires_at: float = field(default=0.0)


_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")
_YTDLP_PREFIX_RE = re.compile(r"^(ERROR:\s*)?(\[[\w:]+\]\s*)?([\w-]{11}:\s*)?")


def clean_error(msg: str) -> str:
    """yt-dlp errors carry ANSI colors, an 'ERROR: [youtube] <id>:' prefix and a
    paragraph of CLI advice; keep the first sentence for display."""
    msg = _YTDLP_PREFIX_RE.sub("", _ANSI_RE.sub("", msg).strip())
    first = re.split(r"(?<=[.!?])\s", msg, maxsplit=1)[0]
    return first[:200]


class ResolveError(Exception):
    def __init__(self, reason: str, detail: str):
        detail = clean_error(detail)
        super().__init__(detail)
        self.reason = reason
        self.detail = detail


_cache: dict[str, Resolved] = {}
_failures: dict[str, Failure] = {}
_inflight: dict[str, asyncio.Task] = {}
_resolve_sem = asyncio.Semaphore(RESOLVE_CONCURRENCY)


def host_allowed(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return any(host == s or host.endswith("." + s) for s in ALLOWED_HOST_SUFFIXES)


def _url_expiry(url: str) -> float | None:
    """googlevideo URLs carry an `expire` unix timestamp; respect it if sooner."""
    expire = parse_qs(urlparse(url).query).get("expire", [""])[0]
    return float(expire) if expire.isdigit() else None


def classify(err: Exception) -> tuple[str, bool]:
    """Return (reason, permanent). Permanent errors are not worth retrying."""
    msg = str(err)
    low = msg.lower()
    if "confirm your age" in low or "age-restricted" in low or "inappropriate for some users" in low:
        return "age_restricted", True
    if any(s in low for s in ("video unavailable", "this video is unavailable", "private video",
                              "has been removed", "not available in your country", "account associated")):
        return "unavailable", True
    # Failures loading browser cookies (locked DB, Chrome's app-bound encryption,
    # browser not installed). Checked after the age gate because YouTube's own
    # sign-in messages also mention "--cookies".
    if "dpapi" in low or "cookies database" in low or "could not copy" in low or (
        "cookie" in low and ("could not find" in low or "failed to load" in low or "failed to decrypt" in low)
    ):
        return "cookies_error", True
    if "not a bot" in low:
        return "bot_check", False
    cause = getattr(err, "exc_info", None)
    if cause and isinstance(cause[1], yt_dlp.utils.ExtractorError) and cause[1].expected:
        return "unavailable", True
    return "error", False


def _extract(video_id: str, extra: dict | None = None) -> Resolved:
    """Blocking yt-dlp call; run in a worker thread."""
    opts = {**YDL_OPTS, **(extra or {})}
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    url = info.get("url")
    if not url:
        raise ResolveError("error", "yt-dlp returned no stream URL")
    if not host_allowed(url):
        raise ResolveError("error", f"resolved host not allowed: {urlparse(url).hostname}")
    headers = {k: v for k, v in (info.get("http_headers") or {}).items() if k.lower() != "accept-encoding"}
    headers.setdefault("User-Agent", USER_AGENT)
    expires = time.time() + CACHE_TTL_SECONDS
    url_exp = _url_expiry(url)
    if url_exp:
        expires = min(expires, url_exp - 60)
    log.info("resolved %s -> format %s (%s)", video_id, info.get("format_id"), info.get("ext"))
    return Resolved(url=url, headers=headers, expires_at=expires)


async def _extract_limited(video_id: str, extra: dict | None = None) -> Resolved:
    async with _resolve_sem:
        started = time.perf_counter()
        res = await asyncio.to_thread(_extract, video_id, extra)
        log.info("resolve %s took %.2fs", video_id, time.perf_counter() - started)
        return res


async def _resolve_with_retry(video_id: str, extra: dict | None = None) -> Resolved:
    """Up to RESOLVE_ATTEMPTS tries with a fixed backoff. Errors YouTube reports as
    permanent (unavailable, age-restricted) fail fast: retrying can't change them."""
    for attempt in range(1, RESOLVE_ATTEMPTS + 1):
        try:
            return await _extract_limited(video_id, extra)
        except ResolveError:
            raise
        except Exception as e:  # yt-dlp raises many types; classify, log, maybe retry
            reason, permanent = classify(e)
            log.warning("resolve %s attempt %d/%d failed (%s): %s",
                        video_id, attempt, RESOLVE_ATTEMPTS, reason, e)
            if permanent or attempt == RESOLVE_ATTEMPTS:
                raise ResolveError(reason, str(e)) from e
            await asyncio.sleep(RESOLVE_BACKOFF_SECONDS)
    raise AssertionError("unreachable")


# ---- age-restriction fallback: find another upload of the same song ------- #

_NOISE_WORDS = {
    "official", "video", "audio", "lyrics", "lyric", "music", "feat", "ft", "hd", "hq", "4k",
    "visualizer", "visualiser", "explicit", "clean", "version", "the", "and", "with", "topic",
}
_BAD_VARIANTS = (
    "cover", "remix", "slowed", "sped up", "speed up", "nightcore", "karaoke", "8d", "reverb",
    "instrumental", "live", "beat saber", "reaction", "tutorial", "piano", "guitar", "bass boosted",
)


def _words(s: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]+", s.lower()) if len(w) > 1 and w not in _NOISE_WORDS}


def _score_candidate(cand: dict, title: str, artist: str, length: int | None) -> float:
    ctitle = cand.get("title") or ""
    cartists = " ".join(a.get("name", "") for a in cand.get("artists") or [])
    want = _words(title)
    overlap = len(want & _words(ctitle)) / len(want) if want else 0.0
    artist_words = _words(artist)
    artist_hit = 1.0 if artist_words and artist_words & _words(f"{ctitle} {cartists}") else 0.0
    score = 0.55 * overlap + 0.25 * artist_hit
    clen = cand.get("duration_seconds")
    if length and clen:
        score += 0.25 * max(0.0, 1 - abs(clen - length) / 30)
    low, orig_low = ctitle.lower(), title.lower()
    if any(v in low and v not in orig_low for v in _BAD_VARIANTS):
        score -= 0.35
    if cand.get("resultType") == "song":
        score += 0.1  # another release on YT Music (often the clean version)
    elif "audio" in low or "lyric" in low:
        score += 0.05
    return score


async def _find_substitute(video_id: str) -> Resolved:
    song = await asyncio.to_thread(ytmusic.get_song, video_id)
    details = song.get("videoDetails") or {}
    title = details.get("title") or ""
    artist = details.get("author") or ""
    length = int(details["lengthSeconds"]) if str(details.get("lengthSeconds", "")).isdigit() else None
    if not title:
        raise ResolveError("age_restricted", "age-restricted, and no metadata to search for an alternative")

    query = f"{title} {artist}".strip()
    songs, videos = await asyncio.gather(
        asyncio.to_thread(ytmusic.search, query, filter="songs", limit=10),
        asyncio.to_thread(ytmusic.search, query, filter="videos", limit=10),
    )
    seen, ranked = {video_id}, []
    for cand in (songs or []) + (videos or []):
        cid = cand.get("videoId")
        if not cid or cid in seen:
            continue
        seen.add(cid)
        ranked.append((_score_candidate(cand, title, artist, length), cand))
    ranked.sort(key=lambda x: x[0], reverse=True)
    log.info("fallback for %s (%r by %r): top candidates %s", video_id, title, artist,
             [(round(s, 2), c.get("title")) for s, c in ranked[:4]])

    for score, cand in ranked[:4]:
        if score < 0.55:
            break
        cid = cand["videoId"]
        try:
            res = await _extract_limited(cid)
        except Exception as e:
            log.info("fallback candidate %s rejected: %s", cid, classify(e)[0])
            continue
        res.via = "fallback"
        res.substitute = {
            "id": cid,
            "title": cand.get("title") or "",
            "artist": ", ".join(a.get("name", "") for a in cand.get("artists") or []),
        }
        log.info("fallback for %s -> %s (%s)", video_id, cid, cand.get("title"))
        return res
    raise ResolveError("age_restricted", "age-restricted, and no playable alternative upload was found")


async def _resolve_full(video_id: str) -> Resolved:
    try:
        return await _resolve_with_retry(video_id)
    except ResolveError as e:
        if e.reason != "age_restricted":
            raise
        first_err = e

    cookie_opts = _cookie_opts()
    if cookie_opts:
        try:
            res = await _resolve_with_retry(video_id, cookie_opts)
            res.via = "cookies"
            log.info("age-restricted %s resolved with cookies (%s)", video_id, settings["age_cookies"])
            return res
        except ResolveError as e:
            log.warning("age-restricted %s: cookie retry failed (%s): %s", video_id, e.reason, e.detail)
            first_err = e if e.reason == "cookies_error" else first_err

    if settings["age_fallback"]:
        return await _find_substitute(video_id)
    raise first_err


async def resolve(video_id: str, force: bool = False) -> tuple[Resolved, bool]:
    """Return (resolved, cache_hit). Concurrent callers for one id share a single resolution."""
    now = time.time()
    if not force:
        hit = _cache.get(video_id)
        if hit and hit.expires_at > now:
            return hit, True
        fail = _failures.get(video_id)
        if fail and fail.expires_at > now:
            raise ResolveError(fail.reason, fail.detail)
    else:
        _cache.pop(video_id, None)

    task = _inflight.get(video_id)
    if task is None:
        # Run as its own task so a disconnecting client can't cancel a resolution
        # that other requests (e.g. parallel Range requests) are waiting on.
        task = asyncio.create_task(_resolve_and_store(video_id))
        _inflight[video_id] = task
        task.add_done_callback(lambda t: _on_resolve_done(video_id, t))
    return await asyncio.shield(task), False


async def _resolve_and_store(video_id: str) -> Resolved:
    try:
        res = await _resolve_full(video_id)
    except ResolveError as e:
        permanent = e.reason in ("age_restricted", "unavailable", "cookies_error")
        ttl = FAIL_TTL_PERMANENT if permanent else FAIL_TTL_TRANSIENT
        _failures[video_id] = Failure(e.reason, e.detail, time.time() + ttl)
        raise
    except Exception as e:
        log.exception("unexpected resolution failure for %s", video_id)
        raise ResolveError("error", str(e)) from e
    _failures.pop(video_id, None)
    _cache[video_id] = res
    return res


def _on_resolve_done(video_id: str, task: asyncio.Task) -> None:
    _inflight.pop(video_id, None)
    if not task.cancelled():
        # Failures are logged above and re-raised to every waiter; touching
        # exception() just stops asyncio's "never retrieved" warning when all
        # waiters have already disconnected.
        task.exception()


# --------------------------------------------------------------------------- #
# App
# --------------------------------------------------------------------------- #

http_client: httpx.AsyncClient | None = None
ytmusic: YTMusic | None = None
# Browse/discovery content pinned to the US English catalog, so recommendations
# are mainstream pop/hip-hop/indie instead of whatever the server's IP region gets.
ytmusic_us: YTMusic | None = None
_home_cache: tuple[float, list] | None = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    global http_client, ytmusic, ytmusic_us
    http_client = httpx.AsyncClient(
        timeout=httpx.Timeout(15.0, read=30.0),
        follow_redirects=False,  # redirects are followed manually so each hop is host-checked
        limits=httpx.Limits(max_connections=50, max_keepalive_connections=20),
    )
    ytmusic = YTMusic()
    ytmusic_us = YTMusic(location="US", language="en")
    _push_presence()  # connect to Discord now, so Settings can show whether it worked
    yield
    await http_client.aclose()


app = FastAPI(title="Umbra", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Range", "Accept-Ranges", "Content-Length", "X-Cache"],
)


# ---- normalization -------------------------------------------------------- #


def _best_thumb(thumbs: list[dict] | None, size: int = 226) -> str:
    if not thumbs:
        return ""
    best = max(thumbs, key=lambda t: (t.get("width") or 0) * (t.get("height") or 0))
    url = best.get("url", "")
    # YT Music art URLs carry a size suffix (=w120-h120-...); ask for a crisper one.
    return re.sub(r"=w\d+-h\d+", f"=w{size}-h{size}", url, count=1)


def _parse_duration(text: str | None) -> int | None:
    if not text or not re.fullmatch(r"\d+(:\d{1,2}){0,2}", text):
        return None
    secs = 0
    for part in text.split(":"):
        secs = secs * 60 + int(part)
    return secs


ARTIST_ID_RE = re.compile(r"^UC[\w-]{22}$")


def _normalize(item: dict, fallback_thumb: str = "", fallback_album: str = "") -> dict | None:
    vid = item.get("videoId")
    if not vid:
        return None
    artist_refs = [
        {"name": a["name"], "id": a.get("id") if ARTIST_ID_RE.match(a.get("id") or "") else None}
        for a in (item.get("artists") or []) if a.get("name")
    ]
    artists = ", ".join(a["name"] for a in artist_refs)
    album = item.get("album")
    album_name = (album.get("name") if isinstance(album, dict) else album) or fallback_album
    album_id = album.get("id") if isinstance(album, dict) and (album.get("id") or "").startswith("MPRE") else None
    duration = item.get("duration") or item.get("length") or ""
    seconds = item.get("duration_seconds") or _parse_duration(duration)
    thumbs = item.get("thumbnails") or item.get("thumbnail")
    return {
        "id": vid,
        "title": item.get("title") or "",
        "artist": artists,
        "artists": artist_refs,
        "album": album_name or "",
        "album_id": album_id,
        "duration": duration,
        "duration_seconds": seconds,
        "thumb": _best_thumb(thumbs) or fallback_thumb,
        "explicit": bool(item.get("isExplicit")),
    }


def _tracks(items: list[dict] | None, **fallbacks) -> list[dict]:
    return [t for t in (_normalize(i, **fallbacks) for i in items or []) if t]


def _home_item(item: dict) -> dict | None:
    subtitle = ", ".join(a.get("name", "") for a in item.get("artists") or [] if a.get("name"))
    subtitle = subtitle or item.get("description") or item.get("year") or ""
    base = {"title": item.get("title") or "", "subtitle": subtitle,
            "thumb": _best_thumb(item.get("thumbnails"), 300)}
    if item.get("videoId"):
        track = _normalize(item)
        return {**base, "type": "song", "id": item["videoId"], "track": track}
    browse = item.get("browseId") or ""
    if browse.startswith("MPRE"):
        return {**base, "type": "album", "id": browse}
    if item.get("playlistId"):
        return {**base, "type": "playlist", "id": item["playlistId"]}
    if browse.startswith("VL"):
        return {**base, "type": "playlist", "id": browse[2:]}
    return None  # artists, podcasts, etc. have no page here


# ---- browse endpoints ------------------------------------------------------ #


@app.get("/api/search")
async def search(q: str = Query("", max_length=200)) -> list[dict]:
    q = q.strip()
    if not q:
        return []
    try:
        raw = await asyncio.to_thread(ytmusic.search, q, filter="songs", limit=SEARCH_LIMIT)
    except Exception:
        log.exception("search failed for %r", q)
        return []
    # ytmusicapi treats limit as a minimum page size and can return more.
    results = _tracks(raw)[:SEARCH_LIMIT]
    log.info("search %r -> %d results", q, len(results))
    return results


@app.get("/api/home")
async def home() -> list[dict]:
    """YT Music's anonymous home feed (US catalog), as playable shelves."""
    global _home_cache
    if _home_cache and _home_cache[0] > time.time():
        return _home_cache[1]
    try:
        raw = await asyncio.to_thread(ytmusic_us.get_home, limit=10)
    except Exception:
        log.exception("home feed failed")
        return []
    shelves = []
    dropped = 0
    for shelf in raw or []:
        title = shelf.get("title") or ""
        if REGIONAL_RE.search(title):
            dropped += 1
            continue
        items = [i for i in (_home_item(x) for x in shelf.get("contents") or []) if i and not _is_regional(i)]
        if len(items) >= 3:
            shelves.append({"title": title, "items": items[:12]})
        else:
            dropped += 1
    log.info("home feed: %d shelves (%d regional/empty dropped)", len(shelves), dropped)
    _home_cache = (time.time() + HOME_TTL_SECONDS, shelves)
    return shelves


DISCOVER_TTL_SECONDS = 6 * 60 * 60
# (key, label, YT Music searches for its editorial playlists). Search is global,
# so regional/niche lists are filtered out below.
DISCOVER_GENRES = [
    ("pop", "Pop", ["pop hits {year}", "pop hits", "pop"]),
    ("hiphop", "Hip-hop", ["hip hop hits", "rap hits", "hip hop"]),
    ("rnb", "R&B", ["r&b hits", "r&b"]),
    ("indie", "Indie", ["indie hits", "alternative hits"]),
    ("rock", "Rock", ["rock hits", "alternative rock"]),
    ("electronic", "Electronic", ["dance hits", "edm hits"]),
]
REGIONAL_RE = re.compile(
    r"\b(turk\w*|japan\w*|j-\w+|k-\w+|korea\w*|german\w*|french|brazil\w*|indonesia\w*|india\w*|"
    r"bollywood|tamil|telugu|punjabi|egypt\w*|arab\w*|mexa\w*|latin\w*|ukrain\w*|russia\w*|christian|"
    r"gospel|anime|vocaloid|forr[oó]|i-pop|opm|éxitos|exitos|chinese|c-pop|thai|vietnam\w*|filipino|"
    r"afro\w*|nigeria\w*|italian|spanish|polish|dutch|swedish|kpop|jpop|desi|hindi|deutsch\w*|"
    r"pakistan\w*|christmas|xmas|holiday|hiit|workout|country|kids|pg|instrumental|covers?|"
    r"iraq\w*|khaleeji|leban\w*|persian|iran\w*|azer\w*|kurd\w*|greek|oud|morocc\w*|algeria\w*|"
    r"syria\w*|saudi|gulf|shkad|maghreb\w*)\b",
    re.IGNORECASE,
)
# Scripts / letters that mark the feed's IP-localized picks (Arabic, Cyrillic,
# Hebrew, Devanagari, Azerbaijani/Turkish-specific letters).
NON_WESTERN_RE = re.compile(r"[\u0600-\u06ff\u0400-\u04ff\u0590-\u05ff\u0900-\u097f\u0259\u018f\u0131\u0130\u011f\u015f]")


def _is_regional(item: dict) -> bool:
    text = f"{item.get('title', '')} {item.get('subtitle', '')}"
    return bool(NON_WESTERN_RE.search(text) or REGIONAL_RE.search(text))


_discover_cache: tuple[float, dict] | None = None
_discover_lock = asyncio.Lock()


def _playlist_card(item: dict) -> dict | None:
    pid = item.get("playlistId") or ""
    if not pid and (item.get("browseId") or "").startswith("VL"):
        pid = item["browseId"][2:]
    if not pid:
        return None
    count = item.get("itemCount")
    return {
        "type": "playlist",
        "id": pid,
        "title": (item.get("title") or "").strip(),
        "subtitle": f"{count} songs" if count else "Playlist",
        "thumb": _best_thumb(item.get("thumbnails"), 300),
    }


async def _editorial_playlists(queries: list[str], limit: int = 10) -> list[dict]:
    year = time.localtime().tm_year
    found: list[dict] = []
    seen: set[str] = set()
    for q in queries:
        raw = await asyncio.to_thread(ytmusic_us.search, q.format(year=year), filter="featured_playlists", limit=20)
        for item in raw or []:
            card = _playlist_card(item)
            if not card or card["id"] in seen or card["title"].lower() in seen or REGIONAL_RE.search(card["title"]):
                continue
            # Skip stale yearly lists ("Pop Hits 2022"); keep this year's and last year's.
            years = [int(y) for y in re.findall(r"\b(20\d\d)\b", card["title"])]
            if years and max(years) < year - 1:
                continue
            seen.update((card["id"], card["title"].lower()))
            found.append(card)
        if len(found) >= limit:
            break
    return found[:limit]


async def _hits_playlist() -> dict | None:
    """This year's big pop hits playlist (falls back to last year's / all-time)."""
    year = time.localtime().tm_year
    wanted = [f"pop hits {year}", f"pop hits {year - 1}", "pop's biggest hits"]
    for q in wanted:
        raw = await asyncio.to_thread(ytmusic_us.search, q, filter="featured_playlists", limit=10)
        for item in raw or []:
            card = _playlist_card(item)  # search results carry the id as browseId "VL…"
            if card and card["title"].strip().lower() == q:
                pl = await asyncio.to_thread(ytmusic_us.get_playlist, card["id"], limit=60)
                tracks = _tracks(pl.get("tracks"))
                if tracks:
                    return {"id": card["id"], "title": pl.get("title") or card["title"], "tracks": tracks[:40]}
    log.warning("discover: no hits playlist found for %s", wanted)
    return None


@app.get("/api/discover")
async def discover() -> dict:
    """Mainstream recommendations for the home page: this year's hits plus
    editorial genre playlists. Each part fails independently and is logged."""
    global _discover_cache
    async with _discover_lock:  # one cold build at a time; later callers hit the cache
        if _discover_cache and _discover_cache[0] > time.time():
            return _discover_cache[1]
        started = time.monotonic()

        async def genre(key: str, label: str, queries: list[str]) -> dict | None:
            try:
                return {"key": key, "label": label, "playlists": await _editorial_playlists(queries)}
            except Exception:
                log.exception("discover: genre %r failed", key)
                return None

        async def hits() -> dict | None:
            try:
                return await _hits_playlist()
            except Exception:
                log.exception("discover: hits playlist failed")
                return None

        results = await asyncio.gather(hits(), *(genre(*g) for g in DISCOVER_GENRES))
        data = {"hits": results[0], "genres": [g for g in results[1:] if g and g["playlists"]]}
        log.info("discover built in %.1fs: hits=%s genres=%s", time.monotonic() - started,
                 data["hits"] and data["hits"]["title"], [g["key"] for g in data["genres"]])
        if data["hits"] or data["genres"]:
            _discover_cache = (time.time() + DISCOVER_TTL_SECONDS, data)
        return data


# ---- artists ------------------------------------------------------------- #

ARTIST_TTL_SECONDS = 60 * 60
_artist_cache: dict[str, tuple[float, dict]] = {}


def _banner(thumbs: list[dict] | None) -> str:
    """Artist header image at a large size (these are wide banners, not squares)."""
    if not thumbs:
        return ""
    url = max(thumbs, key=lambda t: (t.get("width") or 0))["url"]
    return re.sub(r"=w\d+-h\d+", "=w1440-h600", url, count=1)


def _artist_card(item: dict) -> dict | None:
    aid = item.get("browseId") or ""
    if not ARTIST_ID_RE.match(aid):
        return None
    return {"id": aid, "name": item.get("title") or item.get("artist") or "",
            "subscribers": item.get("subscribers") or "", "thumb": _best_thumb(item.get("thumbnails"), 300)}


def _release(item: dict, default_kind: str) -> dict | None:
    bid = item.get("browseId") or ""
    if not bid.startswith("MPRE"):
        return None
    return {"type": "album", "id": bid, "title": item.get("title") or "", "year": str(item.get("year") or ""),
            "kind": item.get("type") or default_kind, "explicit": bool(item.get("isExplicit")),
            "thumb": _best_thumb(item.get("thumbnails"), 300)}


async def _raw_artist(artist_id: str) -> dict:
    hit = _artist_cache.get(artist_id)
    if hit and hit[0] > time.time():
        return hit[1]
    raw = await asyncio.to_thread(ytmusic_us.get_artist, artist_id)
    # The profile only carries a wide banner; the square portrait comes from search.
    try:
        found = await asyncio.to_thread(ytmusic_us.search, raw.get("name") or "", filter="artists", limit=5)
        card = next((c for c in (_artist_card(x) for x in found or []) if c and c["id"] == artist_id), None)
        raw["_avatar"] = card["thumb"] if card else ""
    except Exception:
        log.exception("avatar lookup failed for %s", artist_id)
        raw["_avatar"] = ""
    if len(_artist_cache) > 300:  # keep memory bounded: drop the oldest entries
        for key in sorted(_artist_cache, key=lambda k: _artist_cache[k][0])[:100]:
            del _artist_cache[key]
    _artist_cache[artist_id] = (time.time() + ARTIST_TTL_SECONDS, raw)
    return raw


def _bad_artist_id(artist_id: str) -> JSONResponse | None:
    if ARTIST_ID_RE.match(artist_id):
        return None
    return JSONResponse({"reason": "bad_request", "detail": "invalid artist id"}, status_code=400)


@app.get("/api/artist/{artist_id}")
async def artist(artist_id: str):
    """Artist profile: top songs, albums, singles, related artists, bio."""
    if bad := _bad_artist_id(artist_id):
        return bad
    try:
        raw = await _raw_artist(artist_id)
    except Exception as e:
        log.exception("artist %s failed", artist_id)
        return JSONResponse({"reason": "error", "detail": f"Couldn't load this artist: {clean_error(str(e))}"}, status_code=502)
    songs = raw.get("songs") or {}
    songs_pl = songs.get("browseId") or ""
    albums = raw.get("albums") or {}
    singles = raw.get("singles") or {}
    return {
        "id": artist_id,
        "name": raw.get("name") or "",
        "description": raw.get("description") or "",
        "subscribers": raw.get("subscribers") or "",
        "monthly_listeners": raw.get("monthlyListeners") or "",
        "banner": _banner(raw.get("thumbnails")),
        "thumb": raw.get("_avatar") or _best_thumb(raw.get("thumbnails"), 300),
        "top_songs": _tracks(songs.get("results")),
        "songs_playlist": songs_pl[2:] if songs_pl.startswith("VL") else None,
        "albums": [r for r in (_release(x, "Album") for x in albums.get("results") or []) if r],
        "albums_more": bool(albums.get("params")),
        "singles": [r for r in (_release(x, "Single") for x in singles.get("results") or []) if r],
        "singles_more": bool(singles.get("params")),
        "related": [c for c in (_artist_card(x) for x in (raw.get("related") or {}).get("results") or []) if c],
    }


@app.get("/api/artist/{artist_id}/releases")
async def artist_releases(artist_id: str, kind: str = Query("albums", pattern="^(albums|singles)$")):
    """An artist's full list of albums or singles & EPs."""
    if bad := _bad_artist_id(artist_id):
        return bad
    try:
        raw = await _raw_artist(artist_id)
        section = raw.get(kind) or {}
        default_kind = "Album" if kind == "albums" else "Single"
        if section.get("params") and section.get("browseId"):
            items = await asyncio.to_thread(ytmusic_us.get_artist_albums, section["browseId"], section["params"])
        else:
            items = section.get("results") or []
    except Exception as e:
        log.exception("releases %s/%s failed", artist_id, kind)
        return JSONResponse({"reason": "error", "detail": f"Couldn't load releases: {clean_error(str(e))}"}, status_code=502)
    return {"artist": raw.get("name") or "", "kind": kind,
            "releases": [r for r in (_release(x, default_kind) for x in items) if r]}


@app.get("/api/search/artists")
async def search_artists(q: str = Query("", max_length=200)) -> list[dict]:
    q = q.strip()
    if not q:
        return []
    try:
        raw = await asyncio.to_thread(ytmusic_us.search, q, filter="artists", limit=8)
    except Exception:
        log.exception("artist search failed for %r", q)
        return []
    return [c for c in (_artist_card(x) for x in raw or []) if c][:8]


@app.get("/api/artist-id")
async def artist_id_by_name(name: str = Query(..., min_length=1, max_length=120)):
    """Find an artist's id from their name (for songs saved before ids were kept)."""
    cards = await search_artists(name)
    if not cards:
        return JSONResponse({"reason": "not_found", "detail": f"No artist called {name!r}"}, status_code=404)
    want = name.strip().lower()
    best = next((c for c in cards if c["name"].lower() == want), cards[0])
    return best


@app.get("/api/artists/latest")
async def latest_releases(ids: str = Query(..., max_length=2000)) -> list[dict]:
    """Newest album or single for each followed artist, newest first."""
    wanted = [i for i in ids.split(",") if ARTIST_ID_RE.match(i)][:12]

    async def newest(aid: str) -> dict | None:
        try:
            raw = await _raw_artist(aid)
        except Exception:
            log.exception("latest release lookup failed for %s", aid)
            return None
        releases = [r for x in (raw.get("singles") or {}).get("results") or [] if (r := _release(x, "Single"))]
        releases += [r for x in (raw.get("albums") or {}).get("results") or [] if (r := _release(x, "Album"))]
        dated = [r for r in releases if r["year"].isdigit()]
        if not dated:
            return None
        top = max(dated, key=lambda r: int(r["year"]))  # stable: first listed wins within a year
        return {**top, "artist": raw.get("name") or "", "artist_id": aid, "artist_thumb": raw.get("_avatar") or ""}

    found = [r for r in await asyncio.gather(*(newest(a) for a in wanted)) if r]
    return sorted(found, key=lambda r: int(r["year"]), reverse=True)


# ---- lyrics -------------------------------------------------------------- #

LYRICS_TTL_SECONDS = 6 * 60 * 60
_lyrics_cache: dict[str, tuple[float, dict | None]] = {}


@app.get("/api/lyrics/{video_id}")
async def lyrics(video_id: str, title: str = Query("", max_length=300), artist: str = Query("", max_length=300),
                 album: str = Query("", max_length=300), duration: float = Query(0, ge=0, le=36000)):
    """Lyrics for a song, time-synced when a source has timing."""
    if not VIDEO_ID_RE.match(video_id):
        return JSONResponse({"reason": "bad_request", "detail": "invalid video id"}, status_code=400)
    hit = _lyrics_cache.get(video_id)
    if hit and hit[0] > time.time():
        found = hit[1]
    else:
        main_artist = re.split(r",| & | feat\.? | ft\.? | x ", artist, maxsplit=1)[0].strip()
        found = await lyrics_src.from_lrclib(http_client, title, main_artist, album, duration)
        if not found or not found["synced"]:
            try:
                ytm = await asyncio.to_thread(lyrics_src.from_ytmusic, ytmusic_us, video_id)
            except Exception:
                log.exception("YouTube Music lyrics failed for %s", video_id)
                ytm = None
            if ytm and (not found or ytm["synced"]):
                found = ytm
        if len(_lyrics_cache) > 500:
            _lyrics_cache.clear()
        _lyrics_cache[video_id] = (time.time() + LYRICS_TTL_SECONDS, found)
        log.info("lyrics %s: %s", video_id,
                 f"{found['source']} synced={found['synced']} words={found['word_sync']}" if found else "none")
    if not found:
        return JSONResponse({"reason": "not_found", "detail": "No lyrics for this song"}, status_code=404)
    return found


@app.get("/api/radio/{video_id}")
async def radio(video_id: str) -> list[dict]:
    """Songs similar to a track (YT Music's automix for it)."""
    if not VIDEO_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)
    try:
        raw = await asyncio.to_thread(ytmusic.get_watch_playlist, videoId=video_id, limit=30)
    except Exception:
        log.exception("radio failed for %s", video_id)
        return []
    return _tracks(raw.get("tracks"))


_mix_cache: dict[str, tuple[float, dict]] = {}
MIX_TTL_SECONDS = 60 * 60


@app.get("/api/mix")
async def artist_mix(artist: str = Query(..., min_length=1, max_length=80)):
    """A mix seeded by an artist: their top song plus YT Music's automix of
    similar tracks. Powers the taste-based recommendations on the home page."""
    key = artist.strip().lower()
    hit = _mix_cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]
    try:
        results = await asyncio.to_thread(ytmusic.search, artist, filter="songs", limit=10)
        songs = [r for r in results or [] if r.get("videoId")]
        if not songs:
            return JSONResponse({"error": f"no songs found for {artist!r}"}, status_code=404)
        # Prefer a song actually credited to the artist over a namesake hit.
        seed = next(
            (r for r in songs if any((a.get("name") or "").lower() == key for a in r.get("artists") or [])),
            songs[0],
        )
        watch = await asyncio.to_thread(ytmusic.get_watch_playlist, videoId=seed["videoId"], limit=40)
    except Exception as e:
        log.exception("mix for %r failed", artist)
        return JSONResponse({"error": "mix unavailable", "detail": str(e)}, status_code=502)
    tracks = _tracks(watch.get("tracks"))
    seed_track = _normalize(seed)
    name = next((a["name"] for a in seed.get("artists") or [] if (a.get("name") or "").lower() == key), artist.strip())
    data = {"artist": name, "seed": seed_track, "tracks": tracks[:30]}
    _mix_cache[key] = (time.time() + MIX_TTL_SECONDS, data)
    log.info("mix %r -> %d tracks (seed %s)", artist, len(data["tracks"]), seed["videoId"])
    return data


@app.get("/api/album/{browse_id}")
async def album(browse_id: str):
    if not BROWSE_ID_RE.match(browse_id):
        return JSONResponse({"error": "invalid id"}, status_code=400)
    try:
        raw = await asyncio.to_thread(ytmusic.get_album, browse_id)
    except Exception as e:
        log.exception("album %s failed", browse_id)
        return JSONResponse({"error": "album unavailable", "detail": str(e)}, status_code=502)
    thumb = _best_thumb(raw.get("thumbnails"), 544)
    artist_refs = [{"name": a["name"], "id": a.get("id") if ARTIST_ID_RE.match(a.get("id") or "") else None}
                   for a in raw.get("artists") or [] if a.get("name")]
    artists = ", ".join(a["name"] for a in artist_refs)
    tracks = _tracks(raw.get("tracks"), fallback_thumb=_best_thumb(raw.get("thumbnails")),
                     fallback_album=raw.get("title") or "")
    for t in tracks:
        t["album_id"] = t["album_id"] or browse_id
        if artist_refs and not any(a["id"] for a in t["artists"]):
            t["artists"] = artist_refs  # album track rows often omit artist ids
    return {
        "type": "album",
        "title": raw.get("title") or "",
        "kind": raw.get("type") or "Album",
        "year": str(raw.get("year") or ""),
        "artists": artist_refs,
        "subtitle": " • ".join(x for x in (artists, str(raw.get("year") or "")) if x),
        "thumb": thumb,
        "tracks": tracks,
    }


@app.get("/api/playlist/{playlist_id}")
async def playlist(playlist_id: str):
    if not BROWSE_ID_RE.match(playlist_id):
        return JSONResponse({"error": "invalid id"}, status_code=400)
    try:
        raw = await asyncio.to_thread(ytmusic.get_playlist, playlist_id, limit=100)
    except Exception as e:
        log.exception("playlist %s failed", playlist_id)
        return JSONResponse({"error": "playlist unavailable", "detail": str(e)}, status_code=502)
    author = raw.get("author")
    author_name = author.get("name") if isinstance(author, dict) else (author or "")
    return {
        "type": "playlist",
        "title": raw.get("title") or "",
        "subtitle": author_name or "YouTube Music",
        "thumb": _best_thumb(raw.get("thumbnails"), 544),
        "tracks": _tracks(raw.get("tracks")),
    }


# ---- desktop: open links in the running window ---------------------------- #

# Set by desktop.py: a function that focuses the window and opens a link in it.
desktop_open = None
UMBRA_LINK_RE = re.compile(r"^(umbra:[\w/-]{1,200}|https://[\w.-]+/[\w./?=&%-]{0,300})$")


@app.post("/api/open")
async def open_in_window(request: Request, body: dict = Body(default={})):
    """A second launch of the desktop app (or an umbra:// link from Windows)
    hands over to the window that is already open."""
    if not _same_origin(request) or (request.client and request.client.host not in ("127.0.0.1", "::1")):
        return JSONResponse({"reason": "forbidden", "detail": "not allowed"}, status_code=403)
    if desktop_open is None:
        return JSONResponse({"reason": "unavailable", "detail": "no desktop window"}, status_code=409)
    url = str(body.get("url") or "").strip()
    if url and not UMBRA_LINK_RE.match(url):
        return JSONResponse({"reason": "bad_request", "detail": "not a link Umbra opens"}, status_code=400)
    await asyncio.to_thread(desktop_open, url or None)
    return {"ok": True}


# ---- settings -------------------------------------------------------------- #


def _same_origin(request: Request) -> bool:
    """CORS is permissive for the read-only API, but settings that make the server
    use your YouTube cookies may only be changed from this app's own pages."""
    origin = request.headers.get("origin")
    if not origin:
        return True
    return urlparse(origin).netloc == request.headers.get("host")


def _settings_view() -> dict:
    return {
        **settings,
        "cookies_file_present": COOKIES_FILE.exists(),
        "browsers": list(SUPPORTED_BROWSERS),
        "js_runtime": next(iter(_js_runtimes()), None),
        "discord_status": presence.status,
        "discord_error": presence.error,
        "discord_showing": presence.showing,
    }


def _settings_changed() -> None:
    _failures.clear()  # previously failed tracks may now resolve
    # Results obtained through a workaround must not outlive the setting that allowed them.
    for vid in [v for v, r in _cache.items() if r.via != "direct"]:
        del _cache[vid]


@app.get("/api/settings")
async def get_settings():
    return _settings_view()


@app.post("/api/settings")
async def update_settings(request: Request, body: dict = Body(...)):
    if not _same_origin(request):
        return JSONResponse({"error": "cross-origin settings changes are not allowed"}, status_code=403)
    new = dict(settings)
    if "age_cookies" in body:
        if body["age_cookies"] not in ("off", "browser", "file"):
            return JSONResponse({"error": "age_cookies must be off, browser or file"}, status_code=400)
        new["age_cookies"] = body["age_cookies"]
    if "age_browser" in body:
        if body["age_browser"] not in SUPPORTED_BROWSERS:
            return JSONResponse({"error": "unsupported browser"}, status_code=400)
        new["age_browser"] = body["age_browser"]
    if "age_fallback" in body:
        new["age_fallback"] = bool(body["age_fallback"])
    if "discord_presence" in body:
        new["discord_presence"] = bool(body["discord_presence"])
    settings.update(new)
    _save_settings()
    _settings_changed()
    _push_presence()
    log.info("settings updated: %s", settings)
    return _settings_view()


@app.put("/api/settings/cookies")
async def upload_cookies(request: Request):
    if not _same_origin(request):
        return JSONResponse({"error": "cross-origin settings changes are not allowed"}, status_code=403)
    raw = await request.body()
    if len(raw) > MAX_COOKIES_BYTES:
        return JSONResponse({"error": "cookies file too large"}, status_code=413)
    text = raw.decode("utf-8", errors="replace")
    lines = [ln for ln in text.splitlines() if ln.strip() and not ln.startswith("#")]
    if not lines or not all(len(ln.split("\t")) >= 7 for ln in lines):
        return JSONResponse(
            {"error": "not a Netscape cookies.txt file (expected tab-separated cookie lines)"},
            status_code=400,
        )
    if not any("youtube.com" in ln.split("\t")[0] for ln in lines):
        return JSONResponse({"error": "the file has no youtube.com cookies"}, status_code=400)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    COOKIES_FILE.write_text(text, encoding="utf-8")
    _settings_changed()
    log.info("cookies.txt uploaded (%d cookie lines)", len(lines))
    return _settings_view()


@app.delete("/api/settings/cookies")
async def delete_cookies(request: Request):
    if not _same_origin(request):
        return JSONResponse({"error": "cross-origin settings changes are not allowed"}, status_code=403)
    COOKIES_FILE.unlink(missing_ok=True)
    if settings["age_cookies"] == "file":
        settings["age_cookies"] = "off"
        _save_settings()
    _settings_changed()
    return _settings_view()


# ---- Discord Rich Presence ------------------------------------------------ #

_presence_state: dict = {"track": None, "position": 0.0, "playing": False}


def _push_presence() -> None:
    on = settings["discord_presence"]
    st = _presence_state
    presence.update(DISCORD_CLIENT_ID if on else "",
                    build_activity(st["track"], st["position"], st["playing"]) if on else None)


@app.post("/api/presence")
async def update_presence(request: Request, body: dict = Body(...)):
    """The player reports what's playing; shown on Discord when enabled."""
    if not _same_origin(request):
        return JSONResponse({"error": "cross-origin"}, status_code=403)
    track = body.get("track")
    if track is not None and not (isinstance(track, dict) and VIDEO_ID_RE.match(str(track.get("id", "")))):
        return JSONResponse({"error": "invalid track"}, status_code=400)
    _presence_state.update(
        track={k: track.get(k) for k in ("id", "title", "artist", "album", "thumb", "duration_seconds")} if track else None,
        position=float(body.get("position") or 0),
        playing=bool(body.get("playing")),
    )
    _push_presence()
    return {"ok": True}


# ---- resolve + stream ------------------------------------------------------ #


def _error_response(video_id: str, e: ResolveError) -> JSONResponse:
    log.error("stream %s: resolution failed (%s): %s", video_id, e.reason, e.detail)
    return JSONResponse(
        {"ok": False, "error": "could not resolve audio stream", "reason": e.reason, "detail": e.detail},
        status_code=502,
    )


@app.get("/api/resolve/{video_id}")
async def resolve_only(video_id: str):
    """Resolve (and cache) without streaming: used to pre-warm tracks and to get
    a readable failure reason before handing the URL to the <audio> element."""
    if not VIDEO_ID_RE.match(video_id):
        return JSONResponse({"ok": False, "error": "invalid video id"}, status_code=400)
    try:
        res, hit = await resolve(video_id)
    except ResolveError as e:
        return _error_response(video_id, e)
    return {"ok": True, "cache": "HIT" if hit else "MISS", "via": res.via, "substitute": res.substitute}


def _cap_range(range_header: str) -> str:
    """Clamp an open-ended or oversized single range to MAX_RANGE_BYTES."""
    m = RANGE_RE.match(range_header.strip())
    if not m:
        return range_header  # suffix / multi-range: pass through untouched
    start = int(m.group(1))
    end = int(m.group(2)) if m.group(2) else None
    cap_end = start + MAX_RANGE_BYTES - 1
    if end is None or end > cap_end:
        end = cap_end
    return f"bytes={start}-{end}"


async def _open_upstream(res: Resolved, range_header: str | None) -> httpx.Response:
    headers = dict(res.headers)
    # googlevideo throttles un-ranged requests to roughly playback speed, so
    # always ask for a range; stream() maps it back to 200 for the client.
    headers["Range"] = _cap_range(range_header) if range_header else "bytes=0-"
    url = res.url
    for _ in range(MAX_REDIRECTS + 1):
        if not host_allowed(url):
            raise ResolveError("error", f"upstream host not allowed: {urlparse(url).hostname}")
        req = http_client.build_request("GET", url, headers=headers)
        resp = await http_client.send(req, stream=True)
        if resp.is_redirect and "location" in resp.headers:
            await resp.aclose()
            url = urljoin(url, resp.headers["location"])
            continue
        return resp
    raise ResolveError("error", "too many upstream redirects")


@app.get("/api/stream/{video_id}")
async def stream(video_id: str, request: Request):
    if not VIDEO_ID_RE.match(video_id):
        return JSONResponse({"error": "invalid video id"}, status_code=400)

    range_header = request.headers.get("range")
    try:
        res, cache_hit = await resolve(video_id)
        upstream = await _open_upstream(res, range_header)
        if upstream.status_code == 403:
            log.warning("upstream 403 for %s (cache_hit=%s); re-resolving", video_id, cache_hit)
            await upstream.aclose()
            res, cache_hit = await resolve(video_id, force=True)
            upstream = await _open_upstream(res, range_header)
    except ResolveError as e:
        return _error_response(video_id, e)
    except httpx.HTTPError as e:
        log.error("stream %s: upstream connection failed: %s", video_id, e)
        return JSONResponse({"error": "upstream connection failed", "detail": str(e)}, status_code=502)

    if upstream.status_code == 416:
        await upstream.aclose()
        out = {k: upstream.headers[k] for k in ("content-range",) if k in upstream.headers}
        return Response(status_code=416, headers=out)
    if upstream.status_code not in (200, 206):
        log.error("stream %s: upstream returned %d", video_id, upstream.status_code)
        await upstream.aclose()
        _cache.pop(video_id, None)
        return JSONResponse(
            {"error": "upstream error", "status": upstream.status_code}, status_code=502
        )

    status = upstream.status_code
    out_headers = {k: upstream.headers[k] for k in FORWARDED_HEADERS if k in upstream.headers}
    if not range_header and status == 206:
        # We asked upstream for bytes=0- (see _open_upstream); the client didn't
        # ask for a range, so present it as a plain full 200 response.
        status = 200
        out_headers.pop("content-range", None)
    out_headers.setdefault("accept-ranges", "bytes")
    out_headers["x-cache"] = "HIT" if cache_hit else "MISS"
    out_headers["cache-control"] = "no-store"
    log.info(
        "stream %s range=%s -> %d %s cache=%s",
        video_id, range_header or "-", status, out_headers.get("content-range", ""),
        out_headers["x-cache"],
    )

    async def body():
        try:
            async for chunk in upstream.aiter_bytes(CHUNK_SIZE):
                yield chunk
        except httpx.HTTPError as e:
            log.warning("stream %s: upstream read error: %s", video_id, e)
        finally:
            await upstream.aclose()

    return StreamingResponse(body(), status_code=status, headers=out_headers)


@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
