"""Discord Rich Presence: show the song you're playing on your Discord profile.

Talks to the Discord desktop app over its local IPC pipe (no network, no
token). Discord shows statuses through a registered "application", whose name
is what people see ("Listening to Umbra"); CLIENT_ID is Umbra's.

All pipe I/O happens on one background thread. Callers only hand over the
latest state, so a burst of play/pause/seek events collapses into one update,
and a missing or closed Discord never blocks playback.
"""

from __future__ import annotations

import json
import logging
import os
import struct
import sys
import threading
import time
import uuid

log = logging.getLogger("umbra.discord")

CLIENT_ID = "1581845135694630914"  # Umbra's Discord application (not a secret)
OP_HANDSHAKE, OP_FRAME, OP_CLOSE = 0, 1, 2
ACTIVITY_LISTENING = 2
SHOW_DETAILS = 2  # status_display_type: the short status line shows the song, not "Umbra"
RETRY_SECONDS = 20


class _Pipe:
    def __init__(self, client_id: str):
        self.f = None
        last_error: Exception | None = None
        for i in range(10):
            path = rf"\\?\pipe\discord-ipc-{i}" if sys.platform == "win32" else self._unix_path(i)
            try:
                self.f = open(path, "r+b", buffering=0)
                break
            except OSError as e:
                last_error = e
        if self.f is None:
            raise ConnectionError(f"Discord isn't running ({last_error})")
        self.send(OP_HANDSHAKE, {"v": 1, "client_id": client_id})
        op, data = self.recv()
        if op == OP_CLOSE or data.get("evt") == "ERROR":
            raise ConnectionError(f"Discord refused the connection: {data.get('message') or data}")

    @staticmethod
    def _unix_path(i: int) -> str:
        base = os.environ.get("XDG_RUNTIME_DIR") or os.environ.get("TMPDIR") or "/tmp"
        return os.path.join(base, f"discord-ipc-{i}")

    def send(self, op: int, payload: dict) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode()
        self.f.write(struct.pack("<II", op, len(body)) + body)

    def recv(self) -> tuple[int, dict]:
        header = self._read(8)
        op, length = struct.unpack("<II", header)
        return op, json.loads(self._read(length) or b"{}")

    def _read(self, n: int) -> bytes:
        buf = b""
        while len(buf) < n:
            chunk = self.f.read(n - len(buf))
            if not chunk:
                raise ConnectionError("Discord closed the connection")
            buf += chunk
        return buf

    def close(self) -> None:
        try:
            self.f.close()
        except OSError:
            pass


def _clip(text: str, limit: int = 128) -> str:
    text = (text or "").strip()
    if len(text) < 2:
        text = (text + "  ")[:2]  # Discord rejects strings shorter than 2 characters
    return text if len(text) <= limit else text[: limit - 1] + "…"


def build_activity(track: dict, position: float, playing: bool) -> dict | None:
    """Discord activity for a track, or None to clear the status (paused / stopped)."""
    if not track or not playing:
        return None
    activity: dict = {
        "type": ACTIVITY_LISTENING,
        "status_display_type": SHOW_DETAILS,
        "details": _clip(track.get("title", "")),
        "state": _clip(track.get("artist", "")),
        "assets": {},
        "buttons": [{"label": "Play on YouTube Music", "url": f"https://music.youtube.com/watch?v={track['id']}"}],
    }
    if track.get("thumb", "").startswith("https://"):
        activity["assets"]["large_image"] = track["thumb"]
        activity["assets"]["large_text"] = _clip(track.get("album") or track.get("title", ""))
    duration = track.get("duration_seconds") or 0
    now_ms = int(time.time() * 1000)
    start = now_ms - int(max(position, 0) * 1000)
    activity["timestamps"] = {"start": start, **({"end": start + int(duration * 1000)} if duration else {})}
    return activity


class DiscordPresence:
    def __init__(self) -> None:
        self._pending: tuple | None = None  # (client_id, activity) waiting to be sent
        self._cond = threading.Condition()
        self._thread: threading.Thread | None = None
        self.status = "off"  # off | connecting | connected | no_discord | error
        self.error = ""
        self.showing = ""  # "Song — Artist" Discord last accepted, "" when cleared

    def update(self, client_id: str, activity: dict | None) -> None:
        with self._cond:
            self._pending = (client_id, activity)
            self._cond.notify()
            if not self._thread or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._run, name="discord-presence", daemon=True)
                self._thread.start()

    def _run(self) -> None:
        pipe: _Pipe | None = None
        connected_id = ""
        retry_at = 0.0
        last: tuple | None = None  # last state Discord accepted

        def waiting_to_retry() -> bool:
            return pipe is None and time.monotonic() < retry_at

        def has_work() -> bool:
            want = self._pending
            if want is None or want == last:
                return False
            client_id, activity = want
            if client_id and waiting_to_retry():
                return False
            return True

        while True:
            with self._cond:
                while not has_work():
                    self._cond.wait(max(retry_at - time.monotonic(), 0.5) if waiting_to_retry() else None)
                want = self._pending
            client_id, activity = want

            if not client_id:  # turned off
                if pipe:
                    try:
                        pipe.send(OP_FRAME, {"cmd": "SET_ACTIVITY", "nonce": str(uuid.uuid4()),
                                             "args": {"pid": os.getpid(), "activity": None}})
                    except OSError as e:
                        log.info("couldn't clear the Discord status: %s", e)
                    pipe.close()
                    pipe, connected_id = None, ""
                self.status, self.error, self.showing = "off", "", ""
                last = want
                continue
            try:
                if pipe is None or connected_id != client_id:
                    if pipe:
                        pipe.close()
                    self.status = "connecting"
                    pipe, connected_id = _Pipe(client_id), client_id
                    self.status, self.error = "connected", ""
                    log.info("connected to Discord")
                pipe.send(OP_FRAME, {"cmd": "SET_ACTIVITY", "nonce": str(uuid.uuid4()),
                                     "args": {"pid": os.getpid(), "activity": activity}})
                _, reply = pipe.recv()
                if reply.get("evt") == "ERROR":
                    self.status, self.error = "error", str((reply.get("data") or {}).get("message") or reply)
                    log.error("Discord rejected the status: %s", self.error)
                else:
                    self.showing = f"{activity['details']} — {activity['state']}" if activity else ""
                    log.info("Discord status: %s", self.showing or "(cleared)")
                last = want
            except (OSError, ConnectionError, ValueError) as e:
                if pipe:
                    pipe.close()
                pipe, connected_id = None, ""
                self.status = "no_discord" if "isn't running" in str(e) else "error"
                self.error = str(e)
                log.info("Discord presence unavailable: %s (retrying in %ss)", e, RETRY_SECONDS)
                retry_at = time.monotonic() + RETRY_SECONDS


presence = DiscordPresence()
