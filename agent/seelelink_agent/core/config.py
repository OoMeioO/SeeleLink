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

from .redact import RedactFilter
from .security import ConfigError, parse_bool

LOG = logging.getLogger("seelelink_agent")

DEFAULT_CONFIG = {
    "name": None,                 # advertised device name (default: hostname)
    "bind": "127.0.0.1",          # loopback by default; use a tailnet IP or TLS for remote
    "port": 9400,                 # HTTP / WebSocket port
    "discovery": False,           # UDP 9399 LAN broadcast is opt-in (default off)
    "discovery_port": 9399,
    "discovery_interval": 3.0,    # seconds
    "token": "",                  # shared secret (Authorization: Bearer header only)
    # Security policy (see core/security.py)
    "allow_remote_without_token": False,
    "allow_insecure_plaintext": False,  # explicit opt-in; tailnet bind only
    "tls_enabled": False,
    "tls_cert": None,
    "tls_key": None,
    "tls_client_ca": None,        # optional: require client certificates signed by this CA
    "tls_handshake_timeout": 5.0, # seconds per-connection TLS handshake
    "allow_root": False,
    # Resource limits
    "max_connections": 32,
    "max_ws_clients": 8,
    "http_read_timeout": 15.0,
    "ws_idle_timeout": 60.0,
    "ws_max_duration": 3600.0,
    "max_connection_seconds": 3600.0,
    "ws_max_frame_bytes": 1024 * 1024,
    "ws_send_queue_max": 256,
    "ws_send_queue_max_bytes": 1024 * 1024,
    "http_max_body": 32 * 1024 * 1024,
    "rate_limit_per_second": 20.0,
    "rate_limit_burst": 60.0,
    "ws_rate_limit_per_second": 50.0,
    "ws_rate_limit_burst": 100.0,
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
    "serial_max_refs": 16,
    "serial_session_ttl": 3600.0,  # max lifetime of a serial session (seconds)
    "serial_idle_timeout": 300.0,  # close after this long without serial activity
    # ftp (disabled by default; opt-in requires an explicit password and safe root)
    "ftp_enabled": False,
    "ftp_bind": "127.0.0.1",
    "ftp_root": "/var/lib/seelelink-agent/ftp",
    "ftp_port": 2121,
    "ftp_user": "seelelink",
    "ftp_password": None,
}

_INT_KEYS = {"port", "discovery_port", "display_max_width", "display_max_height", "ftp_port",
             "usb_net_prefix", "max_connections", "max_ws_clients", "ws_max_frame_bytes",
             "ws_send_queue_max", "ws_send_queue_max_bytes", "http_max_body", "serial_max_refs"}
_FLOAT_KEYS = {"discovery_interval", "http_read_timeout", "ws_idle_timeout", "ws_max_duration",
               "max_connection_seconds", "rate_limit_per_second", "rate_limit_burst",
               "ws_rate_limit_per_second", "ws_rate_limit_burst", "tls_handshake_timeout",
               "serial_session_ttl", "serial_idle_timeout"}
_BOOL_KEYS = {"discovery", "ftp_enabled", "usb_net", "allow_remote_without_token",
              "allow_insecure_plaintext", "tls_enabled", "allow_root"}


def _coerce(key, value):
    if key in _INT_KEYS:
        try:
            return int(value)
        except (TypeError, ValueError):
            raise ConfigError("invalid integer value for %s: %r" % (key, value))
    if key in _FLOAT_KEYS:
        try:
            return float(value)
        except (TypeError, ValueError):
            raise ConfigError("invalid number value for %s: %r" % (key, value))
    if key in _BOOL_KEYS:
        return parse_bool(key, value)
    return value


def load_config(path=None, overrides=None):
    cfg = dict(DEFAULT_CONFIG)

    path = path or os.environ.get("SEELELINK_AGENT_CONFIG") or "/etc/seelelink-agent/config.json"
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
        except Exception as exc:
            raise ConfigError("failed to read config %s: %s" % (path, exc))
        if not isinstance(raw, dict):
            raise ConfigError("config file must contain a JSON object: %s" % path)
        for key, value in raw.items():
            if key in _BOOL_KEYS:
                cfg[key] = parse_bool(key, value)
            else:
                cfg[key] = value

    for key in list(cfg.keys()):
        env = "SEELELINK_AGENT_" + key.upper()
        if env in os.environ:
            cfg[key] = _coerce(key, os.environ[env])

    for key, value in (overrides or {}).items():
        if value is not None:
            cfg[key] = _coerce(key, value)

    for key in _BOOL_KEYS:
        if key in cfg:
            cfg[key] = parse_bool(key, cfg[key])

    if not cfg.get("name"):
        cfg["name"] = os.uname().nodename

    return cfg


def setup_logging(level="INFO", secrets=None, stream=None):
    logging.basicConfig(
        level=getattr(logging, str(level).upper(), logging.INFO),
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        stream=sys.stdout if stream is None else stream,
        force=True,
    )
    redact_filter = RedactFilter(secrets or ())
    root = logging.getLogger()
    for handler in root.handlers:
        handler.filters = [f for f in handler.filters if not isinstance(f, RedactFilter)]
        handler.addFilter(redact_filter)
    agent_logger = logging.getLogger("seelelink_agent")
    agent_logger.filters = [f for f in agent_logger.filters if not isinstance(f, RedactFilter)]
    agent_logger.addFilter(redact_filter)