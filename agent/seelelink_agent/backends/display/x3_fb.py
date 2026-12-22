"""Display backend for Horizon X3 SDB (hobot framebuffer + LT8618SXB HDMI).

Two hardware quirks drive this implementation:

* The IAR display controller cannot scan out wider than 1920 px.  A 4K TV
  advertises 3840x2160 through EDID, the kernel happily creates a 4K
  framebuffer and the IAR then refuses it ("channel width exceed the max
  limit") which shows up as a black screen.  We therefore clamp to 1920 and
  pick the best available mode that fits.
* "Unplugging" the HDMI cable is emulated by disabling the LT8618 TMDS
  transmitter (bank 0x81 register 0x30).  The i2c client is owned by the
  x2_lt8618sxb driver, so the driver is unbound once at start-up; it must
  NOT be re-bound while toggling, re-probing resets the chip configuration.
"""

import logging
import os
import re
import subprocess

from .base import DisplayBackend, rgb_to_bgr

LOG = logging.getLogger("seelelink_agent.display.x3")

FB_DEVICE = "/dev/fb0"
FB_SYS = "/sys/class/graphics/fb0"
FB_MODE = os.path.join(FB_SYS, "mode")
FB_STRIDE = os.path.join(FB_SYS, "stride")
LT8618_I2C_DEV = "1-003b"
LT8618_ADDR = "0x3b"
LT8618_BUS = "1"
LT8618_DRIVER = "/sys/bus/i2c/drivers/x2_lt8618sxb"

# bank 0x81, register 0x30: 0xea = TMDS on, 0x00 = TMDS off
TX_BANK = "0x81"
TX_REG = "0x30"
TX_ON = "0xea"
TX_OFF = "0x00"

MODE_RE = re.compile(r"^[A-Z]:(?P<w>\d+)x(?P<h>\d+)p")


class X3FbDisplay(DisplayBackend):
    backend_name = "x3_fb"

    @classmethod
    def detect(cls, config):
        if not os.path.exists(FB_DEVICE):
            return False
        return os.path.exists("/sys/bus/i2c/devices/%s" % LT8618_I2C_DEV)

    @classmethod
    def probe(cls, config):
        caps = super().probe(config)
        caps["panel"] = "LT8618SXB"
        return caps

    def __init__(self, config):
        self.max_width = int(config.get("display_max_width") or 1920)
        self.max_height = int(config.get("display_max_height") or 1080)
        self._i2c_ok = self._have_i2c_tools()
        super().__init__(config)

        # A 4K EDID gives us a 3840x2160 framebuffer, but the IAR controller
        # cannot scan out wider than 1920.  The mode must be switched *before*
        # the LT8618 driver is unbound: on this kernel switching while the
        # driver is unbound hangs the board.  Only do it on a fresh boot
        # (driver still bound); on an agent restart the mode is already set.
        if self.width > self.max_width or self.height > self.max_height:
            driver_link = "/sys/bus/i2c/devices/%s/driver" % LT8618_I2C_DEV
            if os.path.islink(driver_link):
                LOG.info("clamping display %dx%d to <= %dx%d", self.width, self.height,
                         self.max_width, self.max_height)
                self._apply_mode(min(self.width, self.max_width), min(self.height, self.max_height))
                self.width, self.height = self._read_visible_size()
            else:
                LOG.warning("display is %dx%d but LT8618 driver is already unbound; "
                            "skipping runtime mode switch", self.width, self.height)

        self._release_lt8618_driver()
        self._tx(True)

    # -- helpers -----------------------------------------------------------
    @staticmethod
    def _have_i2c_tools():
        return subprocess.call(
            ["sh", "-c", "command -v i2cset >/dev/null 2>&1"]
        ) == 0

    @staticmethod
    def _run(args, timeout=5):
        try:
            subprocess.run(args, check=False, timeout=timeout,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception as exc:  # pragma: no cover - defensive
            LOG.debug("command %s failed: %s", args, exc)

    def _release_lt8618_driver(self):
        driver_link = "/sys/bus/i2c/devices/%s/driver" % LT8618_I2C_DEV
        if os.path.islink(driver_link):
            LOG.info("unbinding x2_lt8618sxb so TMDS can be toggled")
            self._run(["sh", "-c", "echo %s > %s/unbind" % (LT8618_I2C_DEV, LT8618_DRIVER)])

    def _tx(self, on):
        if not self._i2c_ok:
            LOG.warning("i2cset not available, plug simulation disabled")
            return
        self._run(["i2cset", "-y", LT8618_BUS, LT8618_ADDR, "0xff", TX_BANK])
        self._run(["i2cset", "-y", LT8618_BUS, LT8618_ADDR, TX_REG, TX_ON if on else TX_OFF])
        LOG.info("HDMI TMDS %s", "on" if on else "off")

    # -- platform hooks ----------------------------------------------------
    def _read_size(self):
        with open(os.path.join(FB_SYS, "virtual_size")) as handle:
            width, height = handle.read().strip().split(",")
        return int(width), int(height)

    def _read_visible_size(self):
        """Visible mode (fb 'mode' file), falling back to virtual_size."""
        try:
            with open(FB_MODE) as handle:
                line = handle.read().strip()
            match = MODE_RE.match(line)
            if match:
                return int(match.group("w")), int(match.group("h"))
        except OSError:
            pass
        return self._read_size()

    def _available_modes(self):
        modes = []
        try:
            with open(os.path.join(FB_SYS, "modes")) as handle:
                for line in handle:
                    line = line.strip()
                    match = MODE_RE.match(line)
                    if match:
                        modes.append((int(match.group("w")), int(match.group("h")), line))
        except OSError:
            pass
        return modes

    def _apply_mode(self, width, height):
        modes = [m for m in self._available_modes() if m[0] <= self.max_width and m[1] <= self.max_height]
        if not modes:
            LOG.warning("no usable framebuffer mode at or below %dx%d", self.max_width, self.max_height)
            return
        fitting = [m for m in modes if m[0] <= width and m[1] <= height]
        candidates = fitting or modes
        target_ratio = (width / height) if height else (16 / 9)

        def score(mode):
            # Prefer the closest aspect ratio (16:9 over 5:4), then the largest.
            ratio = mode[0] / mode[1]
            return (abs(ratio - target_ratio) > 0.08, -mode[0] * mode[1])

        chosen = min(candidates, key=score)
        LOG.info("switching framebuffer mode to %s", chosen[2])
        try:
            with open(os.path.join(FB_SYS, "mode"), "w") as handle:
                handle.write(chosen[2] + "\n")
        except OSError as exc:
            LOG.warning("failed to set mode %s: %s", chosen[2], exc)

    def _write_frame(self, rgb, width, height):
        frame = rgb_to_bgr(rgb)
        row = width * 3
        try:
            with open(FB_STRIDE) as handle:
                stride = int(handle.read().strip())
        except (OSError, ValueError):
            stride = row

        with open(FB_DEVICE, "r+b", buffering=0) as handle:
            if stride == row:
                handle.seek(0)
                handle.write(frame)
                return
            # 4K virtual buffer with a smaller visible mode: write row by row.
            for y in range(height):
                handle.seek(y * stride)
                handle.write(frame[y * row:(y + 1) * row])

    def _set_plug(self, on):
        self._tx(on)

    def _set_blank(self, on):
        try:
            with open(os.path.join(FB_SYS, "blank"), "w") as handle:
                handle.write("1" if on else "0")
        except OSError as exc:
            LOG.warning("failed to set blank: %s", exc)

    # -- capabilities ------------------------------------------------------
    def capabilities(self):
        caps = super().capabilities()
        caps["panel"] = "LT8618SXB"
        caps["plug"] = self._i2c_ok
        return caps

    def status(self):
        status = super().status()
        status["panel"] = "LT8618SXB"
        status["modes"] = [m[2] for m in self._available_modes()]
        return status