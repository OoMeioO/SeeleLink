"""Shared display backend behaviour.

Sub-classes only implement the platform specifics:
  * current size / mode selection      (_read_size, _apply_mode)
  * pushing an RGB frame to the panel  (_write_frame)
  * simulating cable plug / unplug     (_set_plug)
"""

import base64
import logging

from ...core.registry import Backend
from .png import decode_png, PngError

try:  # optional fast path — Pillow is present on most distros, but not required
    from PIL import Image as _PilImage
except Exception:  # pragma: no cover - depends on host image
    _PilImage = None

LOG = logging.getLogger("seelelink_agent.display")


class DisplayBackend(Backend):
    namespace = "display"
    backend_name = "generic"
    max_width = 1920
    max_height = 1080

    def __init__(self, config):
        super().__init__(config)
        self.width, self.height = self._read_size()
        self.plugged = True
        self.blanked = False

    # -- platform hooks ----------------------------------------------------
    def _read_size(self):
        raise NotImplementedError

    def _apply_mode(self, width, height):
        raise NotImplementedError

    def _write_frame(self, rgb, width, height):
        raise NotImplementedError

    def _set_plug(self, on):
        raise NotImplementedError

    def _set_blank(self, on):
        raise NotImplementedError

    @classmethod
    def probe(cls, config):
        return {
            "backend": cls.backend_name,
            "max": [
                int(config.get("display_max_width") or cls.max_width),
                int(config.get("display_max_height") or cls.max_height),
            ],
            "actions": ["status", "image", "mode", "plug", "blank"],
            "plug": True,
            "formats": ["png", "raw"],
            "probe": True,
        }

    # -- capabilities ------------------------------------------------------
    def capabilities(self):
        return {
            "backend": self.backend_name,
            "max": [self.max_width, self.max_height],
            "current": [self.width, self.height],
            "actions": ["status", "image", "mode", "plug", "blank"],
            "plug": True,
            "formats": ["png", "raw"],
        }

    def status(self):
        return {
            "backend": self.backend_name,
            "size": [self.width, self.height],
            "max": [self.max_width, self.max_height],
            "plugged": self.plugged,
            "blanked": self.blanked,
        }

    # -- dispatch ----------------------------------------------------------
    def handle(self, action, args, client_id=None):
        if action == "status":
            return self.status()
        if action == "image":
            return self.show_image(args)
        if action == "mode":
            return self.set_mode(args.get("width"), args.get("height"))
        if action == "plug":
            return self.set_plug(bool(args.get("on", True)))
        if action == "blank":
            return self.set_blank(bool(args.get("on", False)))
        raise ValueError("unknown display action: %s" % action)

    # -- actions -----------------------------------------------------------
    def set_mode(self, width, height):
        width = int(width or self.width)
        height = int(height or self.height)
        width = min(width, self.max_width)
        height = min(height, self.max_height)
        self._apply_mode(width, height)
        self.width, self.height = self._read_size()
        return {"ok": True, "size": [self.width, self.height]}

    def set_plug(self, on):
        self._set_plug(on)
        self.plugged = on
        return {"ok": True, "plugged": on}

    def set_blank(self, on):
        self._set_blank(on)
        self.blanked = on
        return {"ok": True, "blanked": on}

    def show_image(self, args):
        fmt = (args.get("format") or "png").lower()
        fit = (args.get("fit") or "contain").lower()
        background = args.get("background") or [0, 0, 0]
        payload = args.get("data")
        if not payload:
            raise ValueError("missing image data")

        raw = base64.b64decode(payload)
        if fmt == "png":
            try:
                src_w, src_h, rgb = decode_png(raw)
            except PngError as exc:
                raise ValueError("invalid png: %s" % exc)
        elif fmt == "raw":
            src_w = int(args.get("width") or 0)
            src_h = int(args.get("height") or 0)
            if src_w <= 0 or src_h <= 0:
                raise ValueError("raw image needs width/height")
            if len(raw) != src_w * src_h * 3:
                raise ValueError("raw image size mismatch")
            rgb = raw
        else:
            raise ValueError("unsupported format: %s" % fmt)

        frame = compose_frame(rgb, src_w, src_h, self.width, self.height, fit, background)
        self._write_frame(frame, self.width, self.height)
        return {"ok": True, "size": [self.width, self.height], "source": [src_w, src_h]}


# ---------------------------------------------------------------------------
# pure helpers (unit-testable, no platform dependency)
# ---------------------------------------------------------------------------
def _compose_frame_pil(src, src_w, src_h, dst_w, dst_h, fit, background):
    """Fast compose path: Pillow resize/paste in C instead of per-pixel Python."""
    im = _PilImage.frombytes("RGB", (src_w, src_h), bytes(src))
    if fit == "stretch":
        return im.resize((dst_w, dst_h), _PilImage.BILINEAR).tobytes()

    scale = min(dst_w / src_w, dst_h / src_h) if fit == "contain" else max(dst_w / src_w, dst_h / src_h)
    draw_w = max(1, int(round(src_w * scale)))
    draw_h = max(1, int(round(src_h * scale)))
    resized = im.resize((draw_w, draw_h), _PilImage.BILINEAR)

    if draw_w > dst_w or draw_h > dst_h:
        left = (draw_w - dst_w) // 2
        top = (draw_h - dst_h) // 2
        return resized.crop((left, top, left + dst_w, top + dst_h)).tobytes()

    canvas = _PilImage.new("RGB", (dst_w, dst_h), tuple(background))
    canvas.paste(resized, ((dst_w - draw_w) // 2, (dst_h - draw_h) // 2))
    return canvas.tobytes()


def compose_frame(src, src_w, src_h, dst_w, dst_h, fit="contain", background=(0, 0, 0)):
    """Return a dst_w x dst_h RGB frame built from the source image."""
    if _PilImage is not None:
        try:
            return _compose_frame_pil(src, src_w, src_h, dst_w, dst_h, fit, background)
        except Exception:
            LOG.exception("Pillow compose failed, falling back to pure python")

    if fit == "stretch":
        return scale_rgb(src, src_w, src_h, dst_w, dst_h)

    scale = min(dst_w / src_w, dst_h / src_h) if fit == "contain" else max(dst_w / src_w, dst_h / src_h)
    draw_w = max(1, int(round(src_w * scale)))
    draw_h = max(1, int(round(src_h * scale)))
    scaled = scale_rgb(src, src_w, src_h, draw_w, draw_h)

    if draw_w > dst_w or draw_h > dst_h:
        # cover: centre crop
        off_x = (draw_w - dst_w) // 2
        off_y = (draw_h - dst_h) // 2
        out = bytearray()
        for y in range(dst_h):
            start = ((y + off_y) * draw_w + off_x) * 3
            out += scaled[start:start + dst_w * 3]
        return bytes(out)

    # contain: letterbox with background colour
    bg = bytes(background)
    row = bg * dst_w
    pad_x = (dst_w - draw_w) // 2
    out = bytearray()
    for y in range(dst_h):
        if y < (dst_h - draw_h) // 2 or y >= (dst_h - draw_h) // 2 + draw_h:
            out += row
            continue
        src_start = (y - (dst_h - draw_h) // 2) * draw_w * 3
        line = bytearray(row)
        line[pad_x * 3:pad_x * 3 + draw_w * 3] = scaled[src_start:src_start + draw_w * 3]
        out += line
    return bytes(out)


def scale_rgb(src, src_w, src_h, dst_w, dst_h):
    """Nearest-neighbour RGB scaling."""
    if src_w == dst_w and src_h == dst_h:
        return src
    col_map = [min(src_w - 1, x * src_w // dst_w) * 3 for x in range(dst_w)]
    out = bytearray(dst_w * dst_h * 3)
    for y in range(dst_h):
        src_y = min(src_h - 1, y * src_h // dst_h)
        row = src[src_y * src_w * 3:(src_y + 1) * src_w * 3]
        out[y * dst_w * 3:(y + 1) * dst_w * 3] = b"".join(row[i:i + 3] for i in col_map)
    return bytes(out)


def rgb_to_bgr(data):
    """Convert an RGB byte string to the BGR order used by the hobot fb."""
    out = bytearray(len(data))
    out[0::3] = data[2::3]
    out[1::3] = data[1::3]
    out[2::3] = data[0::3]
    return bytes(out)