"""Serial port bridge: local UART <-> LAN WebSocket clients.

Uses termios directly so the agent stays dependency free.  Incoming bytes
are published to every connected client as base64 frames; outgoing bytes
arrive through ``device:serial:write``.
"""

import base64
import glob
import logging
import os
import select
import termios
import threading
import time
import tty

from ...core.registry import Backend

LOG = logging.getLogger("seelelink_agent.serial")

BAUD_MAP = {}
for _name in dir(termios):
    if _name.startswith("B") and _name[1:].isdigit():
        BAUD_MAP[int(_name[1:])] = getattr(termios, _name)


class SerialBridgeBackend(Backend):
    namespace = "serial"

    @classmethod
    def detect(cls, config):
        for pattern in config.get("serial_allow") or ["/dev/ttyUSB*", "/dev/ttyACM*"]:
            if glob.glob(pattern):
                return True
        return os.path.exists("/dev/ttyGS0")

    def __init__(self, config):
        super().__init__(config)
        self.patterns = config.get("serial_allow") or ["/dev/ttyUSB*", "/dev/ttyACM*"]
        self._lock = threading.Lock()
        self._fd = None
        self._dev = None
        self._baud = None
        self._stop = threading.Event()
        self._reader = None

    # -- discovery ---------------------------------------------------------
    def list_ports(self):
        ports = []
        seen = set()
        for pattern in self.patterns:
            for path in sorted(glob.glob(pattern)):
                if path in seen:
                    continue
                seen.add(path)
                ports.append({"path": path, "description": self._describe(path)})
        return ports

    @staticmethod
    def _describe(path):
        name = os.path.basename(path)
        try:
            uevent = "/sys/class/tty/%s/device/uevent" % name
            if os.path.exists(uevent):
                with open(uevent) as handle:
                    for line in handle:
                        if line.startswith("PRODUCT=") or line.startswith("DRIVER="):
                            return line.strip()
        except OSError:
            pass
        return ""

    # -- open / close ------------------------------------------------------
    def open_port(self, dev, baud=115200):
        if dev not in [p["path"] for p in self.list_ports()] and not os.path.exists(dev):
            raise ValueError("unknown serial device: %s" % dev)
        self.close_port()
        baud = int(baud or 115200)
        if baud not in BAUD_MAP:
            raise ValueError("unsupported baud rate: %s" % baud)

        fd = os.open(dev, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        attrs = termios.tcgetattr(fd)
        attrs[0] = 0                                    # iflag
        attrs[1] = 0                                    # oflag
        attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
        attrs[3] = 0                                    # lflag (raw)
        attrs[4] = attrs[5] = BAUD_MAP[baud]
        termios.tcsetattr(fd, termios.TCSANOW, attrs)

        with self._lock:
            self._fd = fd
            self._dev = dev
            self._baud = baud
            self._stop.clear()
            self._reader = threading.Thread(target=self._read_loop, name="serial-reader", daemon=True)
            self._reader.start()
        LOG.info("serial %s opened at %d", dev, baud)
        return {"ok": True, "device": dev, "baud": baud}

    def close_port(self):
        with self._lock:
            self._stop.set()
            fd, self._fd = self._fd, None
            dev, self._dev = self._dev, None
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
            LOG.info("serial %s closed", dev)
        return {"ok": True}

    # -- io ----------------------------------------------------------------
    def _read_loop(self):
        while not self._stop.is_set():
            with self._lock:
                fd = self._fd
            if fd is None:
                break
            try:
                ready, _, _ = select.select([fd], [], [], 0.2)
            except (OSError, ValueError):
                break
            if not ready:
                continue
            try:
                data = os.read(fd, 4096)
            except OSError:
                time.sleep(0.05)
                continue
            if not data:
                continue
            self.publish({
                "type": "serial:data",
                "dev": self._dev,
                "data": base64.b64encode(data).decode("ascii"),
            })

    def write_port(self, data_b64):
        with self._lock:
            fd = self._fd
        if fd is None:
            raise ValueError("serial port not open")
        payload = base64.b64decode(data_b64)
        os.write(fd, payload)
        return {"ok": True, "bytes": len(payload)}

    # -- capabilities / dispatch -------------------------------------------
    def capabilities(self):
        return {
            "ports": self.list_ports(),
            "open": {"device": self._dev, "baud": self._baud} if self._dev else None,
            "actions": ["status", "list", "open", "close", "write"],
        }

    def status(self):
        return {
            "ports": self.list_ports(),
            "open": {"device": self._dev, "baud": self._baud} if self._dev else None,
        }

    def handle(self, action, args):
        if action == "status":
            return self.status()
        if action == "list":
            return {"ports": self.list_ports()}
        if action == "open":
            return self.open_port(args.get("device") or args.get("dev"), args.get("baud", 115200))
        if action == "close":
            return self.close_port()
        if action == "write":
            return self.write_port(args.get("data") or "")
        raise ValueError("unknown serial action: %s" % action)

    def stop(self):
        self.close_port()
        super().stop()