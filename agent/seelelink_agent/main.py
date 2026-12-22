"""Agent entry point: wires the registry, HTTP server and discovery beacon."""

import argparse
import json
import logging
import os
import signal
import socket
import stat
import sys
import time

from . import __version__
from .core.auth import Auth
from .core.config import load_config, setup_logging
from .core.discovery import DiscoveryBeacon
from .core.registry import Registry
from .core.security import (
    ConfigError,
    ensure_not_root,
    is_loopback_host,
    parse_bool,
    validate_security,
)
from .core.server import AgentServer

from .backends.display.x3_fb import X3FbDisplay
from .backends.display.x11_fullscreen import X11FullscreenDisplay
from .backends.ftp.server import FtpServerBackend
from .backends.net.wifi import WifiBackend
from .backends.serial.tty_bridge import SerialBridgeBackend
from .backends.usb.configfs import UsbGadgetBackend

LOG = logging.getLogger("seelelink_agent")

BACKEND_CLASSES = [
    X3FbDisplay,
    X11FullscreenDisplay,
    UsbGadgetBackend,
    SerialBridgeBackend,
    FtpServerBackend,
    WifiBackend,
]


def should_start_discovery(config):
    """Discovery broadcast is opt-in and never enabled on a loopback bind."""
    if not parse_bool("discovery", config.get("discovery", False)):
        return False
    bind = str(config.get("bind") or "127.0.0.1")
    if is_loopback_host(bind):
        LOG.warning("discovery beacon disabled for loopback bind %s", bind)
        return False
    return True


class Agent:
    def __init__(self, config):
        self.config = config
        validate_security(config)
        self.started_at = time.time()
        self.auth = Auth(
            token=config.get("token"),
            allow_remote_without_token=parse_bool(
                "allow_remote_without_token", config.get("allow_remote_without_token", False)
            ),
        )
        self.registry = Registry(config, BACKEND_CLASSES, publisher=self.broadcast)
        self.server = AgentServer(self, config, self.auth)
        self.discovery = None
        if should_start_discovery(config):
            self.discovery = DiscoveryBeacon(config, self.status)

    # -- lifecycle ---------------------------------------------------------
    def start(self):
        self.server.start()
        if self.discovery:
            self.discovery.start()
        LOG.info("seelelink-agent %s ready as '%s'", __version__, self.config.get("name"))

    def stop(self):
        LOG.info("shutting down")
        if self.discovery:
            self.discovery.stop()
        self.server.stop()
        self.registry.stop()

    # -- api ---------------------------------------------------------------
    def local_ip(self):
        try:
            probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            probe.connect(("8.8.8.8", 53))
            ip = probe.getsockname()[0]
            probe.close()
            return ip
        except OSError:
            return "127.0.0.1"

    def status(self):
        return {
            "name": self.config.get("name"),
            "version": __version__,
            "host": socket.gethostname(),
            "ip": self.local_ip(),
            "port": int(self.config.get("port")),
            "uptime": int(time.time() - self.started_at),
            "caps": self.registry.capabilities(),
        }

    def capabilities(self):
        return self.registry.capabilities()

    def dispatch(self, cmd, args, client_id=None):
        if cmd in ("device:status", "status", ""):
            return {"ok": True, "result": self.status()}
        if cmd in ("device:caps", "caps"):
            return {"ok": True, "result": self.capabilities()}
        if cmd in ("ping",):
            return {"ok": True, "result": "pong"}
        if cmd.startswith("device:"):
            parts = cmd.split(":", 2)
            if len(parts) < 3:
                return {"ok": False, "error": "malformed command: %s" % cmd}
            _, namespace, action = parts
            return self.registry.handle(namespace, action, args, client_id=client_id)
        return {"ok": False, "error": "unknown command: %s" % cmd}

    def release_client(self, client_id):
        self.registry.release_client(client_id)

    def broadcast(self, message):
        self.server.broadcast(message)

    def on_binary(self, ws, payload):
        # reserved for future binary channels (video frames, file streams)
        LOG.debug("binary frame from %s: %d bytes", ws, len(payload))


def load_token_file(path):
    """Read a shared secret from a 0600/0400 file without echoing it."""
    try:
        st = os.stat(path)
    except OSError:
        raise ConfigError("token file not found: %s" % path)
    if not stat.S_ISREG(st.st_mode):
        raise ConfigError("token file is not a regular file: %s" % path)
    if stat.S_IMODE(st.st_mode) & 0o077:
        raise ConfigError("token file %s is accessible by group/others; chmod 600 it" % path)
    try:
        with open(path, "r", encoding="utf-8") as handle:
            token = handle.read().strip()
    except OSError:
        raise ConfigError("cannot read token file: %s" % path)
    if not token:
        raise ConfigError("token file is empty: %s" % path)
    return token


def parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="seelelink-agent", description="SeeleLink device agent", allow_abbrev=False
    )
    parser.add_argument("--config", help="path to config.json")
    parser.add_argument("--name", help="device name advertised on the LAN")
    parser.add_argument("--bind", help="HTTP bind address")
    parser.add_argument("--port", type=int, help="HTTP/WebSocket port")
    parser.add_argument("--token-file",
                        help="read the API token from a 0600 file (preferred over CLI/env)")
    parser.add_argument("--no-discovery", action="store_true", help="disable UDP beacon")
    parser.add_argument("--log-level", help="DEBUG / INFO / WARNING / ERROR")
    parser.add_argument("--allow-root", action="store_true",
                        help="explicitly allow running as root (not recommended)")
    parser.add_argument("--print-caps", action="store_true", help="print capabilities and exit")
    parser.add_argument("--version", action="version", version="seelelink-agent " + __version__)
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv or sys.argv[1:])
    try:
        token = load_token_file(args.token_file) if args.token_file else None
    except ConfigError as exc:
        print("seelelink-agent: %s" % exc, file=sys.stderr)
        return 2
    overrides = {
        "name": args.name,
        "bind": args.bind,
        "port": args.port,
        "token": token,
        "log_level": args.log_level,
    }
    if args.no_discovery:
        overrides["discovery"] = False
    if args.allow_root:
        overrides["allow_root"] = True

    try:
        config = load_config(args.config, overrides)
    except ConfigError as exc:
        print("seelelink-agent: %s" % exc, file=sys.stderr)
        return 2
    # Keep stdout machine-readable for --print-caps (JSON only); diagnostics
    # go to stderr in that mode.
    setup_logging(
        config.get("log_level", "INFO"),
        secrets=[config.get("token"), config.get("ftp_password")],
        stream=sys.stderr if args.print_caps else sys.stdout,
    )

    try:
        ensure_not_root(config)
        validate_security(config)
    except ConfigError as exc:
        LOG.error("startup refused: %s", exc)
        return 2

    if args.print_caps:
        # Probe capabilities without starting any network backends (FTP, etc.).
        registry = Registry(config, BACKEND_CLASSES, start_backends=False)
        print(json.dumps(registry.capabilities(), ensure_ascii=False, indent=2))
        registry.stop()
        return 0

    try:
        agent = Agent(config)
    except ConfigError as exc:
        LOG.error("startup refused: %s", exc)
        return 2

    def _shutdown(signum, _frame):
        LOG.info("signal %s received", signum)
        agent.stop()
        sys.exit(0)

    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGINT, _shutdown)

    agent.start()
    while True:
        time.sleep(3600)


if __name__ == "__main__":
    sys.exit(main())