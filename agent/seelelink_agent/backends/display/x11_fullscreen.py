"""Display backend for a generic Ubuntu / Linux desktop.

On a normal PC the "HDMI output" is simply the desktop's own display.  The
backend shows a borderless fullscreen image on the X server and emulates a
cable unplug with DPMS power off (the monitor sleeps, the TV sees no
signal).
"""

import base64
import logging
import os
import shutil
import subprocess
import tempfile
import threading

from .base import DisplayBackend

LOG = logging.getLogger("seelelink_agent.display.x11")

VIEWERS = [
    ("feh", ["feh", "--fullscreen", "--auto-zoom", "--borderless", "--no-menus"]),
    ("eog", ["eog", "--fullscreen"]),
    ("display", ["display", "-window", "root"]),
    ("xdg-open", ["xdg-open"]),
]


class X11FullscreenDisplay(DisplayBackend):
    backend_name = "x11_fullscreen"

    @classmethod
    def detect(cls, config):
        display = config.get("display") or os.environ.get("DISPLAY")
        if not display:
            return False
        if not shutil.which("xset"):
            return False
        return os.path.exists("/tmp/.X11-unix/X%s" % display.lstrip(":").split(".")[0])

    def __init__(self, config):
        self.display = config.get("display") or os.environ.get("DISPLAY")
        os.environ["DISPLAY"] = self.display
        self.max_width = int(config.get("display_max_width") or 1920)
        self.max_height = int(config.get("display_max_height") or 1080)
        self._tmpdir = tempfile.mkdtemp(prefix="seelelink-display-")
        self._viewer = None
        self._lock = threading.Lock()
        super().__init__(config)

    # -- helpers -----------------------------------------------------------
    @staticmethod
    def _run(args, timeout=5):
        try:
            return subprocess.run(args, check=False, timeout=timeout,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception as exc:  # pragma: no cover - defensive
            LOG.debug("command %s failed: %s", args, exc)
            return None

    def _show_file(self, path):
        with self._lock:
            self._kill_viewer()
            for tool, cmd in VIEWERS:
                if shutil.which(tool):
                    try:
                        self._viewer = subprocess.Popen(
                            cmd + [path],
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                        )
                        LOG.info("showing %s with %s", path, tool)
                        return
                    except Exception as exc:
                        LOG.warning("viewer %s failed: %s", tool, exc)
        LOG.warning("no image viewer available (install feh or eog)")

    def _kill_viewer(self):
        if self._viewer and self._viewer.poll() is None:
            try:
                self._viewer.terminate()
                self._viewer.wait(timeout=3)
            except Exception:
                try:
                    self._viewer.kill()
                except Exception:
                    pass
        self._viewer = None

    # -- platform hooks ----------------------------------------------------
    def _read_size(self):
        result = self._run(["xrandr", "--current"], timeout=3)
        if result and result.returncode == 0:
            # handled by the caller through _xrandr_size below
            pass
        size = self._xrandr_size()
        return size or (self.max_width, self.max_height)

    def _xrandr_size(self):
        try:
            out = subprocess.run(["xrandr", "--current"], capture_output=True,
                                 text=True, timeout=3).stdout
        except Exception:
            return None
        for line in out.splitlines():
            if "current" in line and " x " in line:
                try:
                    part = line.split("current", 1)[1]
                    width = int(part.split("x")[0].strip())
                    height = int(part.split("x")[1].split(",")[0].strip())
                    return width, height
                except Exception:
                    continue
        return None

    def _apply_mode(self, width, height):
        # the desktop owns the screen mode; nothing sensible to do here
        LOG.info("mode change ignored on X11 backend (requested %dx%d)", width, height)

    def _write_frame(self, rgb, width, height):
        # used only if someone calls the generic path; write a PPM and show it
        path = os.path.join(self._tmpdir, "frame.ppm")
        with open(path, "wb") as handle:
            handle.write(b"P6\n%d %d\n255\n" % (width, height))
            handle.write(rgb)
        self._show_file(path)

    def _set_plug(self, on):
        self._run(["xset", "dpms", "force", "on" if on else "off"])

    def _set_blank(self, on):
        self._run(["xset", "dpms", "force", "off" if on else "on"])

    # -- image -------------------------------------------------------------
    def show_image(self, args):
        fmt = (args.get("format") or "png").lower()
        payload = args.get("data")
        if not payload:
            raise ValueError("missing image data")
        raw = base64.b64decode(payload)
        if fmt == "png":
            path = os.path.join(self._tmpdir, "frame.png")
            with open(path, "wb") as handle:
                handle.write(raw)
        elif fmt == "raw":
            width = int(args.get("width") or 0)
            height = int(args.get("height") or 0)
            path = os.path.join(self._tmpdir, "frame.ppm")
            with open(path, "wb") as handle:
                handle.write(b"P6\n%d %d\n255\n" % (width, height))
                handle.write(raw)
        else:
            raise ValueError("unsupported format: %s" % fmt)
        self._show_file(path)
        return {"ok": True, "size": [self.width, self.height]}

    def stop(self):
        self._kill_viewer()
        super().stop()