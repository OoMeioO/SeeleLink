#!/usr/bin/env python3
"""Cross-runtime test fixture: real SeeleLink Device Agent + PTY + alias symlink.

Starts the real Python Agent (loopback, ephemeral port, token auth) with its
serial backend allowlisting an absolute symlink alias (like
/dev/serial/by-id/... on Linux) that points at a PTY slave. The PTY master
simulates the remote UART device.

Protocol: one JSON line on stdout when ready, then newline-delimited JSON
commands on stdin (write-master / read-master / close-master / replug /
serial-open / status / exit). All agent logs go to stderr.
"""
import base64
import copy
import json
import os
import pty
import select
import shutil
import sys
import tempfile
import time

def main():
    repo_root = sys.argv[1]
    sys.path.insert(0, os.path.join(repo_root, "agent"))

    from seelelink_agent.core.config import DEFAULT_CONFIG, setup_logging
    from seelelink_agent.backends.serial import tty_bridge
    from seelelink_agent.main import Agent

    token = os.environ.get("SEELELINK_TEST_TOKEN", "real-agent-test-token")
    idle_timeout = float(os.environ.get("SEELELINK_TEST_IDLE_TIMEOUT", "300"))
    session_ttl = float(os.environ.get("SEELELINK_TEST_SESSION_TTL", "3600"))

    master, slave = pty.openpty()
    slave_path = os.ttyname(slave)
    real = os.path.realpath(slave_path)
    # Simulate a Linux /dev/serial/by-id/... symlink: /dev is read-only on
    # macOS, so resolve the alias path to the PTY realpath in this test
    # process only (production code is untouched and still calls realpath).
    alias = "/dev/serial/by-id/seelelink-test-usb"
    alias_target = {"path": real}
    orig_realpath = os.path.realpath

    def fake_realpath(path, *args, **kwargs):
        if isinstance(path, str) and path == alias:
            return alias_target["path"]
        return orig_realpath(path, *args, **kwargs)

    os.path.realpath = fake_realpath

    cfg = copy.deepcopy(DEFAULT_CONFIG)
    cfg.update({
        "name": "real-agent-pty",
        "bind": "127.0.0.1",
        "port": 0,
        "discovery": False,
        "token": token,
        "allow_remote_without_token": False,
        "allow_insecure_plaintext": False,
        "tls_enabled": False,
        "log_level": "ERROR",
        "serial_allow": [alias],
        "serial_idle_timeout": idle_timeout,
        "serial_session_ttl": session_ttl,
        "ws_idle_timeout": 30.0,
        "ws_max_duration": 3600.0,
        "rate_limit_per_second": 1000.0,
        "rate_limit_burst": 1000.0,
        "ws_rate_limit_per_second": 1000.0,
        "ws_rate_limit_burst": 1000.0,
    })

    setup_logging("ERROR", secrets=[token], stream=sys.stderr)
    agent = Agent(cfg)
    agent.start()
    port = agent.server.bound_port

    def respond(payload):
        sys.stdout.write(json.dumps(payload) + "\n")
        sys.stdout.flush()

    respond({
        "ok": True,
        "port": port,
        "alias": alias,
        "real": real,
        "slave": slave_path,
    })

    try:
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                respond({"ok": False, "error": "bad json"})
                continue
            cmd = msg.get("cmd")
            try:
                if cmd == "write-master":
                    data = base64.b64decode(msg.get("data") or "")
                    if master < 0:
                        respond({"ok": False, "error": "master closed"})
                        continue
                    os.write(master, data)
                    respond({"ok": True, "bytes": len(data)})
                elif cmd == "read-master":
                    timeout = max(0.01, float(msg.get("timeoutMs", 500)) / 1000.0)
                    want = int(msg.get("minBytes", 1))
                    buf = b""
                    deadline = time.monotonic() + timeout
                    while len(buf) < want:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0 or master < 0:
                            break
                        ready, _, _ = select.select([master], [], [], min(0.05, remaining))
                        if ready:
                            try:
                                buf += os.read(master, 4096)
                            except OSError:
                                break
                    respond({"ok": True, "data": base64.b64encode(buf).decode()})
                elif cmd == "close-master":
                    for fd_name in ("master", "slave"):
                        fd = master if fd_name == "master" else slave
                        if fd >= 0:
                            try:
                                os.close(fd)
                            except OSError:
                                pass
                    master = -1
                    slave = -1
                    respond({"ok": True})
                elif cmd == "replug":
                    for fd in (master, slave):
                        if fd >= 0:
                            try:
                                os.close(fd)
                            except OSError:
                                pass
                    master, slave = pty.openpty()
                    new_slave = os.ttyname(slave)
                    new_real = orig_realpath(new_slave)
                    alias_target["path"] = new_real
                    respond({"ok": True, "real": new_real, "alias": alias})
                elif cmd == "serial-open":
                    backend = agent.registry.backends.get("serial")
                    info = backend.status().get("open") if backend else None
                    respond({"ok": True, "open": info})
                elif cmd == "status":
                    respond({"ok": True, "status": agent.status()})
                elif cmd == "exit":
                    respond({"ok": True})
                    break
                else:
                    respond({"ok": False, "error": "unknown command: %s" % cmd})
            except Exception as exc:
                respond({"ok": False, "error": str(exc)})
    finally:
        try:
            agent.stop()
        except Exception:
            pass
        for fd in (master, slave):
            if fd >= 0:
                try:
                    os.close(fd)
                except OSError:
                    pass
        pass


if __name__ == "__main__":
    main()
