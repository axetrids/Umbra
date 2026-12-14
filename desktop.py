"""Umbra desktop app: the web app in its own window, with the server built in.

Run with:  python desktop.py
Package:   python build.py   (makes dist/Umbra/Umbra.exe)

The server listens on 127.0.0.1 only. It uses a fixed port because the
library (liked songs, playlists, follows) lives in the window's localStorage,
which is tied to the page's address: a new port each launch would look like
an empty library.
"""

from __future__ import annotations

import logging
import os
import json
import socket
import sys
import threading
import time
import urllib.request
from logging.handlers import RotatingFileHandler
from pathlib import Path

APP_NAME = "Umbra"
PORT = 47321

# Settings, cookies, the log and the window's storage live with the user's
# app data, not next to the exe (which may be read-only).
DATA_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / APP_NAME
DATA_DIR.mkdir(parents=True, exist_ok=True)
os.environ["UMBRA_DATA_DIR"] = str(DATA_DIR)

# A windowed exe has no console: sys.stdout / sys.stderr are None and anything
# that prints would crash. Send everything to a log file instead. This runs
# before main is imported so its basicConfig() finds a handler and stays out.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    handlers=[RotatingFileHandler(DATA_DIR / "umbra.log", maxBytes=2_000_000, backupCount=2, encoding="utf-8")],
)
log = logging.getLogger("umbra.desktop")



def unblock_own_files() -> None:
    """Files unzipped from a download carry Windows' "from the internet" mark
    (a Zone.Identifier stream), and .NET refuses to load marked DLLs, so the
    window can't open. Clear the mark on the app's own files before pywebview
    loads .NET. Only runs for the packaged exe."""
    if sys.platform != "win32" or not getattr(sys, "frozen", False):
        return
    root = Path(sys.executable).resolve().parent
    cleared = 0
    for path in root.rglob("*"):
        if path.is_file() and path.suffix.lower() in (".dll", ".pyd", ".exe"):
            try:
                os.remove(f"{path}:Zone.Identifier")
                cleared += 1
            except FileNotFoundError:
                pass
            except OSError:
                log.exception("couldn't clear the download mark on %s", path)
    if cleared:
        log.info("cleared the download mark on %s files", cleared)


unblock_own_files()

import uvicorn  # noqa: E402
import webview  # noqa: E402

import main as server_module  # noqa: E402
from main import app  # noqa: E402

if sys.platform == "win32":
    import winchrome  # noqa: E402


def port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", port))
        except OSError:
            return False
        return True


def umbra_already_running(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/settings", timeout=2) as res:
            return res.status == 200
    except Exception:
        log.exception("port %s is taken by something that isn't Umbra", port)
        return False


def pick_port() -> tuple[int, bool]:
    """(port, reuse_existing_server)."""
    if port_free(PORT):
        return PORT, False
    if umbra_already_running(PORT):
        return PORT, True  # another window's server: just open a window on it
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    log.warning("port %s is busy; using %s (your saved library won't show this session)", PORT, port)
    return port, False


def start_server(port: int) -> uvicorn.Server:
    config = uvicorn.Config(
        app, host="127.0.0.1", port=port,
        log_config=None,        # use the file logging set up above
        loop="asyncio", http="h11", ws="none", lifespan="on",
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, name="umbra-server", daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started:
        if not thread.is_alive():
            raise RuntimeError("the built-in server stopped while starting; see umbra.log")
        if time.monotonic() > deadline:
            raise RuntimeError("the built-in server took too long to start; see umbra.log")
        time.sleep(0.05)
    log.info("server ready on http://127.0.0.1:%s", port)
    return server


def link_from_argv() -> str | None:
    """An umbra:// link Windows passed us (from the protocol handler)."""
    for arg in sys.argv[1:]:
        if arg.lower().startswith("umbra:"):
            return arg
    return None


def hand_over(port: int, link: str | None) -> bool:
    """Ask the Umbra that's already running to show itself (and open the link)."""
    if sys.platform == "win32":
        winchrome.allow_any_foreground()
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/api/open",
        data=json.dumps({"url": link}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as res:
            return res.status == 200
    except Exception:
        log.exception("couldn't hand over to the running Umbra")
        return False


def main() -> None:
    link = link_from_argv()
    port, reuse = pick_port()
    if reuse and hand_over(port, link):
        log.info("Umbra is already open; brought it to the front%s", f" with {link}" if link else "")
        return
    server = None if reuse else start_server(port)
    api = winchrome.WindowApi() if sys.platform == "win32" else None
    window = webview.create_window(
        APP_NAME,
        f"http://127.0.0.1:{port}/",
        width=1440, height=900, min_size=(900, 600),
        background_color="#000000",
        text_select=False,
        js_api=api,
        hidden=api is not None,  # shown once the custom frame is in place
    )

    def open_link(url: str | None) -> None:
        """Bring the window to the front and open an Umbra link in it."""
        if url:
            window.evaluate_js(f"window.umbraOpen && window.umbraOpen({json.dumps(url)})")
        if api:
            winchrome.bring_to_front(api.hwnd)
        else:
            window.restore()

    server_module.desktop_open = open_link

    def setup() -> None:
        """Runs in a background thread once the GUI loop is up."""
        if link:
            def open_first_link(*_):
                window.events.loaded -= open_first_link
                time.sleep(0.8)  # let the app's modules start
                window.evaluate_js(f"window.umbraOpen && window.umbraOpen({json.dumps(link)})")
            window.events.loaded += open_first_link
        if not api:
            return
        deadline = time.monotonic() + 15
        while not (window.native is not None and window.native.IsHandleCreated) and time.monotonic() < deadline:
            time.sleep(0.02)

        def on_ui_thread() -> None:
            try:
                api.hwnd = int(window.native.Handle.ToInt64())
                winchrome.install(api.hwnd)
            except Exception:
                log.exception("couldn't install the custom window frame; using the standard one")
            # Let CSS `app-region: drag` areas act as the title bar.
            webview2 = window.native.browser.webview

            def enable_drag_regions(*_) -> None:
                core = webview2.CoreWebView2
                core.Settings.IsNonClientRegionSupportEnabled = True
                log.info("drag regions enabled")
                if core.Source.startswith("http"):
                    core.Reload()  # the setting applies from the next navigation

            try:
                if webview2.CoreWebView2 is None:
                    webview2.CoreWebView2InitializationCompleted += enable_drag_regions
                else:
                    enable_drag_regions()
            except Exception:
                log.exception("couldn't enable drag regions")

        from System import Action  # pythonnet, already loaded by pywebview

        window.native.Invoke(Action(on_ui_thread))
        window.show()

    # private_mode=False + storage_path keeps localStorage (your library)
    # between launches.
    webview.start(setup, private_mode=False, storage_path=str(DATA_DIR / "webview"))
    if server:
        server.should_exit = True
    log.info("window closed, shutting down")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        log.exception("Umbra failed to start")
        raise
