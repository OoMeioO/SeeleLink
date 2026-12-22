"""WiFi provisioning through NetworkManager.

The desktop app uses this to set up WiFi on a headless board: it lists the
nearby SSIDs, the user types the password, and the agent writes/activates the
NetworkManager profile.  The actual association runs in a worker thread so the
HTTP request returns immediately (a wrong password can block for ~45 s).
"""

import logging
import shutil
import subprocess
import threading
import time

from ...core.registry import Backend

LOG = logging.getLogger("seelelink_agent.net")


def _run(args, timeout=30):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout)


def _nmcli(args, timeout=90):
    return _run(["nmcli"] + list(args), timeout=timeout)


def _split_terse(line):
    """Split an ``nmcli -t`` line on unescaped colons."""
    parts = []
    current = []
    escaped = False
    for char in line:
        if escaped:
            current.append(char)
            escaped = False
        elif char == "\\":
            escaped = True
        elif char == ":":
            parts.append("".join(current))
            current = []
        else:
            current.append(char)
    parts.append("".join(current))
    return parts


def _wifi_iface():
    try:
        result = _run(["nmcli", "-t", "-f", "DEVICE,TYPE", "dev", "status"])
    except (OSError, subprocess.SubprocessError):
        return None
    for line in (result.stdout or "").splitlines():
        parts = _split_terse(line)
        if len(parts) >= 2 and parts[1] == "wifi":
            return parts[0]
    return None


class WifiBackend(Backend):
    namespace = "net"

    @classmethod
    def detect(cls, config):
        if not shutil.which("nmcli"):
            return False
        return _wifi_iface() is not None

    @classmethod
    def probe(cls, config):
        return {
            "backend": "networkmanager",
            "iface": _wifi_iface(),
            "actions": ["status", "wifi:scan", "wifi:connect", "wifi:forget", "wifi:profiles"],
            "probe": True,
        }

    def __init__(self, config):
        super().__init__(config)
        self.iface = _wifi_iface()
        self._lock = threading.Lock()
        self._connect = None
        self._connect_thread = None

    # -- helpers -----------------------------------------------------------
    def _interfaces(self):
        result = _run(["nmcli", "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "dev", "status"])
        interfaces = []
        for line in (result.stdout or "").splitlines():
            parts = _split_terse(line)
            if len(parts) < 4:
                continue
            interfaces.append({
                "device": parts[0],
                "type": parts[1],
                "state": parts[2],
                "connection": parts[3],
            })
        return interfaces

    def _wifi_status(self):
        info = {"iface": self.iface, "state": "unknown", "ssid": "", "signal": None,
                "ip": "", "gateway": "", "bitrate": ""}
        if not self.iface:
            return info
        result = _run(["nmcli", "-t", "-f", "GENERAL.STATE,IP4.ADDRESS,IP4.GATEWAY",
                       "dev", "show", self.iface])
        for line in (result.stdout or "").splitlines():
            key, _, value = line.partition(":")
            value = value.strip()
            if key == "GENERAL.STATE":
                # "100 (connected)" -> "connected"
                info["state"] = value.split("(", 1)[1].rstrip(")") if "(" in value else value
            elif key.startswith("IP4.ADDRESS") and not info["ip"]:
                info["ip"] = value.split("/")[0]
            elif key.startswith("IP4.GATEWAY") and not info["gateway"]:
                info["gateway"] = value

        link = _run(["iw", "dev", self.iface, "link"])
        text = link.stdout or ""
        if "Connected to" in text:
            for line in text.splitlines():
                line = line.strip()
                if line.startswith("SSID:"):
                    info["ssid"] = line.split(":", 1)[1].strip()
                elif line.startswith("signal:"):
                    try:
                        info["signal"] = int(line.split(":", 1)[1].strip().split()[0])
                    except (ValueError, IndexError):
                        pass
                elif line.startswith("tx bitrate:"):
                    info["bitrate"] = line.split(":", 1)[1].strip()
        return info

    def _profile_by_ssid(self, ssid):
        result = _nmcli(["-t", "-f", "NAME,TYPE", "con", "show"])
        for line in (result.stdout or "").splitlines():
            parts = _split_terse(line)
            if len(parts) < 2 or parts[1] != "802-11-wireless":
                continue
            name = parts[0]
            check = _nmcli(["-g", "802-11-wireless.ssid", "con", "show", name])
            if (check.stdout or "").strip() == ssid:
                return name
        return None

    def _profiles(self):
        result = _nmcli(["-t", "-f", "NAME,TYPE", "con", "show"])
        profiles = []
        for line in (result.stdout or "").splitlines():
            parts = _split_terse(line)
            if len(parts) < 2 or parts[1] != "802-11-wireless":
                continue
            name = parts[0]
            ssid = (_nmcli(["-g", "802-11-wireless.ssid", "con", "show", name]).stdout or "").strip()
            autoconnect = (_nmcli(["-g", "connection.autoconnect", "con", "show", name]).stdout or "").strip()
            profiles.append({"name": name, "ssid": ssid, "autoconnect": autoconnect})
        return profiles

    # -- actions -----------------------------------------------------------
    def status(self):
        with self._lock:
            connect = dict(self._connect) if self._connect else None
        return {
            "backend": "networkmanager",
            "iface": self.iface,
            "interfaces": self._interfaces(),
            "wifi": self._wifi_status(),
            "connect": connect,
        }

    def wifi_scan(self):
        result = _nmcli(["-t", "-f", "SSID,SIGNAL,SECURITY,IN-USE", "dev", "wifi", "list",
                         "--rescan", "yes"], timeout=30)
        if result.returncode != 0:
            raise RuntimeError((result.stderr or result.stdout or "scan failed").strip())
        networks = {}
        for line in (result.stdout or "").splitlines():
            parts = _split_terse(line)
            if len(parts) < 4:
                continue
            ssid, signal, security, in_use = parts[0], parts[1], parts[2], parts[3]
            if not ssid:
                continue
            try:
                strength = int(signal)
            except ValueError:
                strength = 0
            item = {
                "ssid": ssid,
                "signal": strength,
                "security": security.strip(),
                "in_use": in_use.strip() == "*",
            }
            if ssid not in networks or strength > networks[ssid]["signal"]:
                networks[ssid] = item
        return {"networks": sorted(networks.values(), key=lambda item: -item["signal"])}

    def wifi_connect(self, args):
        ssid = (args.get("ssid") or "").strip()
        password = args.get("password") or ""
        security = (args.get("security") or "").strip()
        if not ssid:
            raise ValueError("missing ssid")
        if not password and security:
            raise ValueError("password required for %s" % security)
        with self._lock:
            if self._connect and self._connect.get("state") == "connecting":
                raise ValueError("another connection attempt is in progress")
            self._connect = {"ssid": ssid, "state": "connecting", "error": None,
                             "started": time.time(), "finished": None}
        self._connect_thread = threading.Thread(
            target=self._connect_worker, args=(ssid, password), daemon=True)
        self._connect_thread.start()
        return {"pending": True, "ssid": ssid}

    def _connect_worker(self, ssid, password):
        try:
            name = self._profile_by_ssid(ssid) or ssid
            exists = bool(self._profile_by_ssid(ssid))
            if not exists:
                command = ["con", "add", "type", "wifi", "con-name", name,
                           "ifname", self.iface, "ssid", ssid]
                if password:
                    command += ["wifi-sec.key-mgmt", "wpa-psk", "wifi-sec.psk", password]
                result = _nmcli(command)
                if result.returncode != 0:
                    raise RuntimeError((result.stderr or result.stdout).strip())
            else:
                _nmcli(["con", "mod", name, "802-11-wireless.ssid", ssid])
                if password:
                    result = _nmcli(["con", "mod", name, "wifi-sec.key-mgmt", "wpa-psk",
                                     "wifi-sec.psk", password])
                    if result.returncode != 0:
                        raise RuntimeError((result.stderr or result.stdout).strip())
            _nmcli(["con", "mod", name, "connection.autoconnect", "yes"])
            result = _nmcli(["con", "up", name], timeout=120)
            if result.returncode != 0:
                raise RuntimeError((result.stderr or result.stdout).strip())
            state, error = "ok", None
        except Exception as exc:  # noqa: BLE001 - reported to the desktop
            LOG.warning("WiFi connect to %s failed: %s", ssid, exc)
            state, error = "failed", str(exc)
        with self._lock:
            self._connect = {"ssid": ssid, "state": state, "error": error,
                             "started": self._connect["started"] if self._connect else None,
                             "finished": time.time()}

    def wifi_forget(self, args):
        ssid = (args.get("ssid") or "").strip()
        if not ssid:
            raise ValueError("missing ssid")
        name = self._profile_by_ssid(ssid) or ssid
        result = _nmcli(["con", "delete", name])
        if result.returncode != 0:
            raise RuntimeError((result.stderr or result.stdout).strip())
        return {"deleted": name}

    def wifi_profiles(self):
        return {"profiles": self._profiles()}

    # -- dispatch ----------------------------------------------------------
    def capabilities(self):
        return {
            "backend": "networkmanager",
            "iface": self.iface,
            "actions": ["status", "wifi:scan", "wifi:connect", "wifi:forget", "wifi:profiles"],
        }

    def handle(self, action, args, client_id=None):
        if action == "status":
            return self.status()
        if action == "wifi:scan":
            return self.wifi_scan()
        if action == "wifi:connect":
            return self.wifi_connect(args)
        if action == "wifi:forget":
            return self.wifi_forget(args)
        if action == "wifi:profiles":
            return self.wifi_profiles()
        raise ValueError("unknown net action: %s" % action)