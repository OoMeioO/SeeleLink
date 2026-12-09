"""Configuration loading and logging setup.

Config resolution order (later wins):
  1. built-in defaults
  2. JSON config file  (--config / $SEELELINK_AGENT_CONFIG / /etc/seelelink-agent/config.json)
  3. environment        (SEELELINK_AGENT_<KEY>)
  4. command line args  (see main.py)
"""

import json
import logging
import os
import sys

LOG = logging.getLogger("seelelink_agent")

DEFAULT_CONFIG = {
    "name": None,                 # advertised device name (default: hostname)
    "bind": "0.0.0.0",            # HTTP bind address
    "port": 9400,                 # HTTP / WebSocket port
    "discovery": True,            # enable UDP discovery broadcast
    "discovery_port": 9399,
    "discovery_interval": 3.0,    # seconds
    "token": "",                  # optional shared secret
    "log_level": "INFO",
    "state_dir": "/var/lib/seelelink-agent",
    # display
    "display_max_width": 1920,    # IAR / panel limit on X3 SDB
    "display_max_height": 1080,
    # usb gadget
    "gadget_name": "seelelink",
    "udisk_backing": None,        # e.g. /dev/mmcblk2p1 or /var/lib/.../udisk.img
    # usb network (RNDIS/ECM): gives the host a wired link even without WiFi
    "usb_net": True,
    "usb_net_function": "rndis",  # rndis (Windows friendly) or ecm
    "usb_net_iface": "usb0",
    "usb_net_ip": "192.168.7.2",
    "usb_net_prefix": 24,
    "usb_net_dhcp_start": "192.168.7.10",
    "usb_net_dhcp_end": "192.168.7.100",
    # serial
    "serial_allow": ["/dev/ttyUSB*", "/dev/ttyACM*", "/dev/ttyS*"],
    # ftp
    "ftp_enabled": True,
    "ftp_root": "/",
    "ftp_port": 2121,
}

_INT_KEYS = {"port", "discovery_port", "display_max_width", "display_max_height", "ftp_port",
             "usb_net_prefix"}
_FLOAT_KEYS = {"discovery_interval"}
_BOOL_KEYS = {"discovery", "ftp_enabled", "usb_net"}


def _coerce(key, value):
    if key in _INT_KEYS:
        return int(value)
    if key in _FLOAT_KEYS:
        return float(value)
    if key in _BOOL_KEYS:
        if isinstance(value, bool):
            return value
        return str(value).lower() in ("1", "true", "yes", "on")
    return value


def load_config(path=None, overrides=None):
    cfg = dict(DEFAULT_CONFIG)

    path = path or os.environ.get("SEELELINK_AGENT_CONFIG") or "/etc/seelelink-agent/config.json"
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                cfg.update(json.load(f))
        except Exception as exc:  # pragma: no cover - defensive
            LOG.warning("failed to read config %s: %s", path, exc)

    for key in list(cfg.keys()):
        env = "SEELELINK_AGENT_" + key.upper()
        if env in os.environ:
            cfg[key] = _coerce(key, os.environ[env])

    for key, value in (overrides or {}).items():
        if value is not None:
            cfg[key] = _coerce(key, value)

    if not cfg.get("name"):
        cfg["name"] = os.uname().nodename

    return cfg


def setup_logging(level="INFO"):
    logging.basicConfig(
        level=getattr(logging, str(level).upper(), logging.INFO),
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        stream=sys.stdout,
    )