"""Custom window frame for the desktop app on Windows.

The native title bar is removed and Umbra's own top bar takes its place. The
window keeps a normal resizable frame underneath, so Windows still gives it
rounded corners, a shadow, snapping, the minimise/maximise animations and
resizing from the left, right and bottom edges. Only the caption is folded
into the page: WM_NCCALCSIZE is intercepted so the client area starts at the
very top of the window.

Dragging uses WebView2's own support for CSS `app-region: drag` (enabled in
desktop.py): the top bar behaves like a real title bar, so Snap, double-click
to maximise and the right-click system menu all work. Points the web view
hands back to this window are answered here: the top few pixels resize, the
rest is caption. The window buttons call WindowApi through pywebview's bridge.
"""

from __future__ import annotations

import ctypes
import logging
from ctypes import wintypes

log = logging.getLogger("umbra.window")

user32 = ctypes.windll.user32
dwmapi = ctypes.windll.dwmapi

WM_NCCALCSIZE = 0x0083
WM_NCHITTEST = 0x0084
HTCLIENT, HTTOP, HTTOPLEFT, HTTOPRIGHT = 1, 12, 13, 14
TOP_GRIP_DIP = 5      # resize strip along the top edge, in 96-dpi pixels
CORNER_GRIP_DIP = 12
WM_SYSCOMMAND = 0x0112
SC_SIZE, SC_MOVE, SC_MINIMIZE, SC_MAXIMIZE, SC_CLOSE, SC_RESTORE = 0xF000, 0xF010, 0xF020, 0xF030, 0xF060, 0xF120
HTCAPTION = 2
GWLP_WNDPROC = -4
SWP_FRAMECHANGED = 0x0020
SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_NOACTIVATE = 0x0002, 0x0001, 0x0004, 0x0010
SM_CYFRAME, SM_CXPADDEDBORDER = 33, 92
DWMWA_USE_IMMERSIVE_DARK_MODE = 20
DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWA_BORDER_COLOR = 34
DWMWCP_ROUND = 2

LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)

user32.SetWindowLongPtrW.restype = ctypes.c_void_p
user32.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_void_p]
user32.CallWindowProcW.restype = LRESULT
user32.CallWindowProcW.argtypes = [ctypes.c_void_p, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.IsZoomed.argtypes = [wintypes.HWND]
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.GetDpiForWindow.argtypes = [wintypes.HWND]
user32.GetSystemMetricsForDpi.argtypes = [ctypes.c_int, wintypes.UINT]
user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
dwmapi.DwmSetWindowAttribute.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]


class NCCALCSIZE_PARAMS(ctypes.Structure):
    _fields_ = [("rgrc", wintypes.RECT * 3), ("lppos", ctypes.c_void_p)]


_procs: dict[int, tuple[WNDPROC, int]] = {}  # hwnd -> (our callback, previous proc); keeps callbacks alive


def _frame_thickness(hwnd: int) -> int:
    dpi = user32.GetDpiForWindow(hwnd) or 96
    return user32.GetSystemMetricsForDpi(SM_CYFRAME, dpi) + user32.GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi)


def _dwm_int(hwnd: int, attr: int, value: int) -> None:
    v = ctypes.c_int(value)
    hr = dwmapi.DwmSetWindowAttribute(hwnd, attr, ctypes.byref(v), ctypes.sizeof(v))
    if hr != 0:  # older Windows versions don't know every attribute; harmless
        log.info("DwmSetWindowAttribute(%s) not supported here (0x%08x)", attr, hr & 0xFFFFFFFF)


def install(hwnd: int) -> None:
    """Fold the caption into the client area and style the frame."""

    def proc(h, msg, wparam, lparam):
        old = _procs[hwnd][1]
        if msg == WM_NCCALCSIZE and wparam:
            params = NCCALCSIZE_PARAMS.from_address(lparam)
            top = params.rgrc[0].top
            result = user32.CallWindowProcW(old, h, msg, wparam, lparam)
            # Default handling sized every edge; give the top back to the page.
            # A maximised window hangs off-screen by its frame, so keep that much.
            params.rgrc[0].top = top + (_frame_thickness(h) if user32.IsZoomed(h) else 0)
            return result
        if msg == WM_NCHITTEST:
            hit = user32.CallWindowProcW(old, h, msg, wparam, lparam)
            if hit != HTCLIENT:
                return hit  # left / right / bottom borders keep their native resize
            # The web view passes its drag regions (the top bar) through to us.
            x, y = ctypes.c_int16(lparam & 0xFFFF).value, ctypes.c_int16((lparam >> 16) & 0xFFFF).value
            rect = wintypes.RECT()
            user32.GetWindowRect(h, ctypes.byref(rect))
            scale = (user32.GetDpiForWindow(h) or 96) / 96
            if not user32.IsZoomed(h) and y - rect.top < TOP_GRIP_DIP * scale:
                if x - rect.left < CORNER_GRIP_DIP * scale:
                    return HTTOPLEFT
                if rect.right - x < CORNER_GRIP_DIP * scale:
                    return HTTOPRIGHT
                return HTTOP
            return HTCAPTION
        return user32.CallWindowProcW(old, h, msg, wparam, lparam)

    callback = WNDPROC(proc)
    _procs[hwnd] = (callback, 0)
    old = user32.SetWindowLongPtrW(hwnd, GWLP_WNDPROC, ctypes.cast(callback, ctypes.c_void_p))
    if not old:
        raise ctypes.WinError()
    _procs[hwnd] = (callback, old)

    _dwm_int(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, 1)
    _dwm_int(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND)
    _dwm_int(hwnd, DWMWA_BORDER_COLOR, 0x002A2A2A)  # COLORREF is 0x00BBGGRR
    user32.SetWindowPos(hwnd, None, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE)
    log.info("custom window frame installed")


user32.IsIconic.argtypes = [wintypes.HWND]
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.AllowSetForegroundWindow.argtypes = [wintypes.DWORD]
SW_RESTORE = 9
SW_SHOW = 5
ASFW_ANY = 0xFFFFFFFF


def allow_any_foreground() -> None:
    """Called by a second launch (which has the user's click) so the window
    that's already open may come to the front."""
    user32.AllowSetForegroundWindow(ASFW_ANY)


def bring_to_front(hwnd: int | None) -> None:
    if not hwnd:
        return
    user32.ShowWindow(hwnd, SW_RESTORE if user32.IsIconic(hwnd) else SW_SHOW)
    if not user32.SetForegroundWindow(hwnd):
        log.info("Windows didn't let Umbra take focus; it will flash in the taskbar instead")


class WindowApi:
    """Exposed to the page as window.pywebview.api.*"""

    def __init__(self) -> None:
        self.hwnd = 0

    def _cmd(self, command: int) -> None:
        if self.hwnd:
            user32.PostMessageW(self.hwnd, WM_SYSCOMMAND, command, 0)

    def minimize(self) -> None:
        self._cmd(SC_MINIMIZE)

    def toggle_maximize(self) -> bool:
        maximized = self.is_maximized()
        self._cmd(SC_RESTORE if maximized else SC_MAXIMIZE)
        return not maximized

    def close(self) -> None:
        self._cmd(SC_CLOSE)

    def is_maximized(self) -> bool:
        return bool(self.hwnd and user32.IsZoomed(self.hwnd))
