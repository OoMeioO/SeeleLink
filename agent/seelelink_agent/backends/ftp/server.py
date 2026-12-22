"""Minimal FTP server (PASV only) plus a JSON directory listing API.

FTP is what the desktop client already speaks, so we implement just enough
of RFC 959 for file browsing and transfers.  A JSON ``list`` action is also
provided so the UI can render a tree without opening a second connection.
"""

import hmac
import logging
import os
import socket
import threading
import time

from ...core.registry import Backend
from ...core.security import ConfigError, parse_bool, validate_plaintext_bind

LOG = logging.getLogger("seelelink_agent.ftp")


class FtpServerBackend(Backend):
    namespace = "ftp"

    @classmethod
    def detect(cls, config):
        # Fail closed: FTP is disabled unless explicitly enabled; invalid
        # boolean values raise (caught by Registry, leaving FTP unavailable).
        return parse_bool("ftp_enabled", config.get("ftp_enabled", False))

    @classmethod
    def probe(cls, config):
        port = config.get("ftp_port")
        port = 2121 if port is None else int(port)
        return {
            "root": os.path.abspath(config.get("ftp_root") or "/var/lib/seelelink-agent/ftp"),
            "bind": str(config.get("ftp_bind") or "127.0.0.1").strip(),
            "port": port,
            "user": config.get("ftp_user") or "seelelink",
            "running": False,
            "actions": ["status", "list", "mkdir", "remove"],
            "probe": True,
        }

    def __init__(self, config):
        super().__init__(config)
        self.root = os.path.abspath(config.get("ftp_root") or "/var/lib/seelelink-agent/ftp")
        port = config.get("ftp_port")
        self.port = 2121 if port is None else int(port)
        self.bind = str(config.get("ftp_bind") or "127.0.0.1").strip()
        self.user = config.get("ftp_user") or "seelelink"
        # No built-in default password: FTP must be explicitly configured.
        self.password = config.get("ftp_password") or ""
        self._sock = None
        self._thread = None
        self._stop = threading.Event()
        self._clients = []

    # -- lifecycle ---------------------------------------------------------
    def start(self):
        if not self.password or self.password == "seelelink":
            raise ValueError(
                "ftp_enabled requires a non-default ftp_password (set a strong random secret)"
            )
        if self.root == os.sep:
            raise ValueError(
                "ftp_root must be a dedicated directory, not / (set ftp_root)"
            )
        try:
            validate_plaintext_bind(self.bind, self.config, service="FTP")
        except ConfigError as exc:
            raise ValueError(str(exc))
        if not os.path.isdir(self.root):
            LOG.warning("ftp root %s missing, ftp disabled", self.root)
            return
        family = socket.AF_INET6 if ":" in self.bind else socket.AF_INET
        self._sock = socket.socket(family, socket.SOCK_STREAM)
        self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._sock.bind((self.bind, self.port))
        self._sock.listen(8)
        if self.port == 0:
            self.port = self._sock.getsockname()[1]
        self._thread = threading.Thread(target=self._accept_loop, name="ftp", daemon=True)
        self._thread.start()
        LOG.info("ftp server on %s:%d root=%s", self.bind, self.port, self.root)

    def stop(self):
        self._stop.set()
        try:
            if self._sock:
                self._sock.close()
        except OSError:
            pass
        super().stop()

    def _accept_loop(self):
        while not self._stop.is_set():
            try:
                conn, addr = self._sock.accept()
            except OSError:
                break
            session = FtpSession(conn, addr, self)
            self._clients.append(session)
            session.start()
            self._clients = [c for c in self._clients if c.is_alive()]

    # -- helpers -----------------------------------------------------------
    def real_path(self, virtual):
        virtual = virtual or "/"
        if not virtual.startswith("/"):
            virtual = "/" + virtual
        target = os.path.normpath(os.path.join(self.root, virtual.lstrip("/")))
        root = self.root.rstrip(os.sep) or os.sep
        if root == os.sep:
            return target
        if target != root and not target.startswith(root + os.sep):
            raise ValueError("path escapes ftp root")
        return target

    def list_dir(self, virtual):
        target = self.real_path(virtual)
        if not os.path.isdir(target):
            raise ValueError("not a directory: %s" % virtual)
        entries = []
        for name in sorted(os.listdir(target)):
            full = os.path.join(target, name)
            try:
                stat = os.stat(full)
            except OSError:
                continue
            entries.append({
                "name": name,
                "dir": os.path.isdir(full),
                "size": stat.st_size,
                "mtime": int(stat.st_mtime),
                "mode": oct(stat.st_mode & 0o777),
            })
        return {"path": virtual, "entries": entries}

    # -- capabilities / dispatch -------------------------------------------
    def capabilities(self):
        return {
            "root": self.root,
            "bind": self.bind,
            "port": self.port,
            "user": self.user,
            "running": self._sock is not None,
            "actions": ["status", "list", "mkdir", "remove"],
        }

    def status(self):
        return {
            "root": self.root,
            "bind": self.bind,
            "port": self.port,
            "running": self._sock is not None,
        }

    def handle(self, action, args, client_id=None):
        if action == "status":
            return self.status()
        if action == "list":
            return self.list_dir(args.get("path") or "/")
        if action == "mkdir":
            os.makedirs(self.real_path(args.get("path")), exist_ok=True)
            return {"ok": True}
        if action == "remove":
            target = self.real_path(args.get("path"))
            if os.path.isdir(target):
                os.rmdir(target)
            else:
                os.remove(target)
            return {"ok": True}
        raise ValueError("unknown ftp action: %s" % action)


class FtpSession(threading.Thread):
    def __init__(self, conn, addr, server):
        super().__init__(daemon=True)
        self.conn = conn
        self.addr = addr
        self.server = server
        self.cwd = "/"
        self.authed = False
        self.user = None
        self.pasv_sock = None
        self.transfer_type = "I"
        self.rename_from = None

    # -- plumbing ----------------------------------------------------------
    def send(self, line):
        try:
            self.conn.sendall((line + "\r\n").encode("utf-8", "replace"))
        except OSError:
            raise ConnectionError("client gone")

    def _open_pasv(self):
        self._close_pasv()
        family = socket.AF_INET6 if ":" in self.server.bind else socket.AF_INET
        sock = socket.socket(family, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((self.server.bind, 0))
        sock.listen(1)
        sock.settimeout(15)
        self.pasv_sock = sock
        host = self.conn.getsockname()[0].split(".")
        port = sock.getsockname()[1]
        return "227 Entering Passive Mode (%s,%s,%s,%s,%d,%d)" % (
            host[0], host[1], host[2], host[3], port // 256, port % 256)

    def _close_pasv(self):
        if self.pasv_sock:
            try:
                self.pasv_sock.close()
            except OSError:
                pass
            self.pasv_sock = None

    def _data_conn(self):
        if not self.pasv_sock:
            raise ValueError("use PASV first")
        try:
            data, _ = self.pasv_sock.accept()
            return data
        finally:
            self._close_pasv()

    def _resolve(self, arg):
        if not arg:
            return self.server.real_path(self.cwd)
        if arg.startswith("/"):
            virtual = arg
        else:
            virtual = os.path.normpath(os.path.join(self.cwd, arg))
        return self.server.real_path(virtual)

    # -- session -----------------------------------------------------------
    def run(self):
        try:
            self.send("220 SeeleLink FTP ready")
            buffer = b""
            while True:
                chunk = self.conn.recv(4096)
                if not chunk:
                    break
                buffer += chunk
                while b"\n" in buffer:
                    raw, buffer = buffer.split(b"\n", 1)
                    line = raw.decode("utf-8", "replace").strip("\r\n")
                    if not line:
                        continue
                    try:
                        if not self.dispatch(line):
                            return
                    except ConnectionError:
                        return
                    except Exception as exc:
                        LOG.debug("ftp command %r failed: %s", line, exc)
                        self.send("550 %s" % exc)
        except OSError:
            pass
        finally:
            self._close_pasv()
            try:
                self.conn.close()
            except OSError:
                pass

    def dispatch(self, line):
        parts = line.split(" ", 1)
        cmd = parts[0].upper()
        arg = parts[1].strip() if len(parts) > 1 else ""

        if cmd in ("USER",):
            self.user = arg
            self.send("331 Password required")
            return True
        if cmd in ("PASS",):
            user_ok = hmac.compare_digest(
                (self.user or "").encode("utf-8"), (self.server.user or "").encode("utf-8")
            )
            pass_ok = hmac.compare_digest(
                arg.encode("utf-8"), (self.server.password or "").encode("utf-8")
            )
            if user_ok and pass_ok:
                self.authed = True
                self.send("230 Logged in")
            else:
                self.send("530 Login incorrect")
            return True
        if not self.authed:
            self.send("530 Please login first")
            return True

        if cmd in ("SYST",):
            self.send("215 UNIX Type: L8")
        elif cmd in ("FEAT",):
            self.send("211-Features:")
            self.send(" UTF8")
            self.send(" PASV")
            self.send(" SIZE")
            self.send(" MDTM")
            self.send("211 End")
        elif cmd in ("PWD", "XPWD"):
            self.send('257 "%s" is current directory' % self.cwd)
        elif cmd in ("CWD", "XCWD"):
            try:
                target = self._resolve(arg)
            except ValueError as exc:
                self.send("550 %s" % exc)
                return True
            if os.path.isdir(target):
                self.cwd = os.path.normpath(os.path.join(self.cwd, arg) if not arg.startswith("/") else arg)
                self.send("250 Directory changed")
            else:
                self.send("550 Not a directory")
        elif cmd in ("CDUP", "XCUP"):
            self.cwd = os.path.normpath(os.path.join(self.cwd, ".."))
            if not self.cwd.startswith("/"):
                self.cwd = "/"
            self.send("250 Directory changed")
        elif cmd in ("TYPE",):
            self.transfer_type = arg.upper()[:1] or "I"
            self.send("200 Type set to %s" % self.transfer_type)
        elif cmd in ("PASV",):
            self.send(self._open_pasv())
        elif cmd in ("EPSV",):
            self.send(self._open_pasv().replace("Entering Passive Mode", "Entering Extended Passive Mode"))
        elif cmd in ("LIST", "NLST"):
            self._send_listing(arg, names_only=(cmd == "NLST"))
        elif cmd in ("RETR",):
            self._send_file(arg)
        elif cmd in ("STOR", "APPE"):
            self._recv_file(arg, append=(cmd == "APPE"))
        elif cmd in ("SIZE",):
            target = self._resolve(arg)
            if os.path.isfile(target):
                self.send("213 %d" % os.path.getsize(target))
            else:
                self.send("550 Not a file")
        elif cmd in ("MDTM",):
            target = self._resolve(arg)
            if os.path.isfile(target):
                stamp = time.strftime("%Y%m%d%H%M%S", time.gmtime(os.path.getmtime(target)))
                self.send("213 %s" % stamp)
            else:
                self.send("550 Not a file")
        elif cmd in ("DELE",):
            os.remove(self._resolve(arg))
            self.send("250 Deleted")
        elif cmd in ("MKD", "XMKD"):
            os.makedirs(self._resolve(arg), exist_ok=True)
            self.send("257 Created")
        elif cmd in ("RMD", "XRMD"):
            os.rmdir(self._resolve(arg))
            self.send("250 Removed")
        elif cmd in ("RNFR",):
            self.rename_from = self._resolve(arg)
            self.send("350 Ready for destination")
        elif cmd in ("RNTO",):
            if not self.rename_from:
                self.send("503 RNFR required")
            else:
                os.rename(self.rename_from, self._resolve(arg))
                self.rename_from = None
                self.send("250 Renamed")
        elif cmd in ("NOOP",):
            self.send("200 OK")
        elif cmd in ("QUIT",):
            self.send("221 Bye")
            return False
        elif cmd in ("ABOR",):
            self.send("226 Aborted")
        else:
            self.send("502 Command not implemented: %s" % cmd)
        return True

    # -- transfers ---------------------------------------------------------
    def _send_listing(self, arg, names_only=False):
        target = self._resolve(arg) if arg else self._resolve("")
        if os.path.isfile(target):
            names = [target]
            base = os.path.dirname(target)
        else:
            names = [os.path.join(target, n) for n in sorted(os.listdir(target))]
            base = target
        lines = []
        for full in names:
            stat = os.stat(full)
            name = os.path.basename(full)
            if names_only:
                lines.append(name)
                continue
            kind = "d" if os.path.isdir(full) else "-"
            stamp = time.strftime("%b %d %H:%M", time.localtime(stat.st_mtime))
            lines.append("%srw-r--r--    1 seelelink seelelink %12d %s %s" % (
                kind, stat.st_size, stamp, name))
        payload = ("\r\n".join(lines) + ("\r\n" if lines else "")).encode("utf-8")
        self.send("150 Opening data connection")
        data = self._data_conn()
        try:
            data.sendall(payload)
        finally:
            data.close()
        self.send("226 Transfer complete")

    def _send_file(self, arg):
        target = self._resolve(arg)
        if not os.path.isfile(target):
            self.send("550 Not a file")
            return
        self.send("150 Opening data connection")
        data = self._data_conn()
        try:
            with open(target, "rb") as handle:
                while True:
                    chunk = handle.read(64 * 1024)
                    if not chunk:
                        break
                    data.sendall(chunk)
        finally:
            data.close()
        self.send("226 Transfer complete")

    def _recv_file(self, arg, append=False):
        target = self._resolve(arg)
        mode = "ab" if append else "wb"
        self.send("150 Opening data connection")
        data = self._data_conn()
        try:
            with open(target, mode) as handle:
                while True:
                    chunk = data.recv(64 * 1024)
                    if not chunk:
                        break
                    handle.write(chunk)
        finally:
            data.close()
        self.send("226 Transfer complete")