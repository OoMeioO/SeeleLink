"""UDP discovery beacon.

The agent broadcasts a small JSON packet on the LAN every few seconds.  The
desktop SeeleLink listens on the same port and turns each packet into a
device entry, so users never have to type an IP address.
"""

import json
import logging
import socket
import struct
import threading
import time

try:  # Linux only; the agent itself is Linux-only but tests may import us.
    import fcntl
except ImportError:  # pragma: no cover - non-Linux import
    fcntl = None

LOG = logging.getLogger("seelelink_agent.discovery")

MAGIC = "SEELELINK"

SIOCGIFADDR = 0x8915
SIOCGIFNETMASK = 0x891B


def interface_broadcasts():
    """Return ``[(iface, broadcast_addr), ...]`` for every IPv4 interface.

    The beacon is also sent to 255.255.255.255, but that only leaves via the
    default route.  Sending to each interface's own subnet broadcast is what
    makes the agent discoverable on the USB (RNDIS) link as well.
    """
    if fcntl is None:
        return []
    result = []
    try:
        names = [name for _, name in socket.if_nameindex()]
    except OSError:
        return result
    for name in names:
        if name == "lo":
            continue
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            req = struct.pack("256s", name.encode("utf-8")[:15])
            addr = socket.inet_ntoa(fcntl.ioctl(sock.fileno(), SIOCGIFADDR, req)[20:24])
            mask = socket.inet_ntoa(fcntl.ioctl(sock.fileno(), SIOCGIFNETMASK, req)[20:24])
        except OSError:
            continue
        finally:
            sock.close()
        ip = struct.unpack("!I", socket.inet_aton(addr))[0]
        netmask = struct.unpack("!I", socket.inet_aton(mask))[0]
        broadcast = socket.inet_ntoa(struct.pack("!I", ip | (~netmask & 0xFFFFFFFF)))
        result.append((name, broadcast))
    return result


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

    def _targets(self):
        # (iface, address); the empty iface marks the global broadcast.
        return [("", "255.255.255.255")] + interface_broadcasts()

    def _run(self):
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        LOG.info("discovery beacon on udp/%d every %.1fs", self.port, self.interval)
        targets = self._targets()
        refreshed = time.monotonic()
        try:
            while not self._stop.is_set():
                if time.monotonic() - refreshed > 30:
                    targets = self._targets()
                    refreshed = time.monotonic()
                payload = self.payload()
                for iface, address in targets:
                    try:
                        message = dict(payload)
                        if iface:
                            message["iface"] = iface
                        data = json.dumps(message, ensure_ascii=False).encode("utf-8")
                        sock.sendto(data, (address, self.port))
                    except OSError as exc:
                        LOG.debug("discovery send to %s failed: %s", address, exc)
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