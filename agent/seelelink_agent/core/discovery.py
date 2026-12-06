"""UDP discovery beacon.

The agent broadcasts a small JSON packet on the LAN every few seconds.  The
desktop SeeleLink listens on the same port and turns each packet into a
device entry, so users never have to type an IP address.
"""

import json
import logging
import socket
import threading
import time

LOG = logging.getLogger("seelelink_agent.discovery")

MAGIC = "SEELELINK"


class DiscoveryBeacon:
    def __init__(self, config, status_provider):
        self.config = config
        self.status_provider = status_provider
        self.port = int(config.get("discovery_port", 9399))
        self.interval = float(config.get("discovery_interval", 3.0))
        self._stop = threading.Event()
        self._thread = None

    def payload(self):
        status = self.status_provider() or {}
        return {
            "magic": MAGIC,
            "proto": 1,
            "name": self.config.get("name"),
            "port": int(self.config.get("port", 9400)),
            "caps": sorted((status.get("caps") or {}).keys()),
            "version": status.get("version"),
            "auth": bool(self.config.get("token")),
            "ts": int(time.time()),
        }

    def _run(self):
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        LOG.info("discovery beacon on udp/%d every %.1fs", self.port, self.interval)
        try:
            while not self._stop.is_set():
                try:
                    data = json.dumps(self.payload(), ensure_ascii=False).encode("utf-8")
                    sock.sendto(data, ("255.255.255.255", self.port))
                except OSError as exc:
                    LOG.debug("discovery send failed: %s", exc)
                self._stop.wait(self.interval)
        finally:
            sock.close()

    def start(self):
        self._thread = threading.Thread(target=self._run, name="discovery", daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=2)