#!/usr/bin/env python3
"""Test-only bridge: run the real SeeleLink Python Agent against a PTY.

Simulates a `/dev/serial/by-id/...` alias -> `/dev/ttysNNN` realpath without
modifying production code (the host `/dev` is not writable): `os.path.realpath`
is wrapped only for the exact virtual alias path and only inside this helper
process. The Agent itself resolves/returns the real PTY path on open and
publishes it in `serial:data` / `serial:closed`.

Output protocol (stdout, one JSON line then line commands on stdin):
  {"type":"ready","port":<agent http/ws port>,"slave":"/dev/ttysNNN",
   "alias":"/dev/serial/by-id/seelelink-test"}

Commands:
  WRITE <base64>   write bytes to the PTY master (device -> host RX)
  UNPLUG           close the PTY master (simulate hot unplug / read error)
  QUIT             stop the Agent and exit

By default bytes written by the Agent to the slave are echoed back from the
PTY master (device echo), so a host write produces an RX round trip.
"""
import argparse
import base64
import json
import os
import pty
import select
import sys
import threading
import time

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO_ROOT, "agent"))

from seelelink_agent.main import Agent  # noqa: E402


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--token", default="")
    parser.add_argument("--idle-timeout", type=float, default=0.0)
    parser.add_argument("--session-ttl", type=float, default=0.0)
    parser.add_argument("--alias", default="/dev/serial/by-id/seelelink-test")
    parser.add_argument("--no-echo", action="store_true")
    args = parser.parse_args()

    master, slave = pty.openpty()
    slave_path = os.ttyname(slave)
    alias_path = args.alias

    # Map the virtual alias to the real PTY path for realpath() only.
    orig_realpath = os.path.realpath

    def patched_realpath(path):
        try:
            if isinstance(path, str) and path == alias_path:
                return orig_realpath(slave_path)
        except Exception:
            pass
        return orig_realpath(path)

    os.path.realpath = patched_realpath

    config = {
        "name": "pty-agent",
        "bind": "127.0.0.1",
        "port": 0,
        "token": args.token,
        "discovery": False,
        "log_level": "ERROR",
        "serial_allow": [slave_path],
        "serial_idle_timeout": args.idle_timeout,
        "serial_session_ttl": args.session_ttl,
        "ftp_enabled": False,
        "usb_net": False,
    }
    agent = Agent(config)
    agent.start()
    port = agent.server.bound_port
    config["port"] = port
    print(json.dumps({
        "type": "ready",
        "host": "127.0.0.1",
        "port": port,
        "slave": slave_path,
        "alias": alias_path,
    }), flush=True)

    stop = threading.Event()
    echo = not args.no_echo
    master_box = [master]

    def echo_loop():
        while not stop.is_set():
            fd = master_box[0]
            if fd is None or fd < 0:
                time.sleep(0.02)
                continue
            try:
                ready, _, _ = select.select([fd], [], [], 0.05)
            except (OSError, ValueError):
                break
            if not ready:
                continue
            try:
                data = os.read(fd, 4096)
            except OSError:
                time.sleep(0.02)
                continue
            if not data:
                time.sleep(0.02)
                continue
            if echo:
                try:
                    os.write(master_box[0], data)
                except OSError:
                    break

    echo_thread = threading.Thread(target=echo_loop, name="pty-echo", daemon=True)
    echo_thread.start()

    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            if line == "QUIT":
                break
            if line == "UNPLUG":
                fd = master_box[0]
                master_box[0] = -1
                if fd is not None and fd >= 0:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
                continue
            if line.startswith("WRITE "):
                try:
                    data = base64.b64decode(line[6:])
                    fd = master_box[0]
                    if fd is not None and fd >= 0:
                        os.write(fd, data)
                except Exception:
                    pass
    except Exception:
        pass
    finally:
        stop.set()
        try:
            agent.stop()
        except Exception:
            pass
        fd = master_box[0]
        if fd is not None and fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            os.close(slave)
        except OSError:
            pass


if __name__ == "__main__":
    main()
