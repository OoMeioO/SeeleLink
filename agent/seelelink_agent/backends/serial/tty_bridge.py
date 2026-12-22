"""Serial port bridge: local UART <-> LAN WebSocket clients.

Uses termios directly so the agent stays dependency free.  Incoming bytes
are published to every connected client as base64 frames; outgoing bytes
arrive through ``device:serial:write``.

Security / concurrency model
----------------------------
* A device path must resolve (``realpath``) to an entry in ``serial_allow``
  and must be a real tty character device (type + major/minor checked).  Path
  traversal and symlinks to non-allowlisted devices are rejected.
* Only one active serial session exists at a time.  Opening the same device
  again increments a reference count instead of opening a second reader;
  opening a different device while one is active is rejected.
* The fd is opened with ``O_NOFOLLOW``, verified with ``fstat`` and marked
  exclusive with ``TIOCEXCL``.
* Each session has a generation number and its own stop event.  Closing joins
  the reader thread and closes the fd; the reader checks its generation/stop
  flag before publishing, so an old reader can never resurrect or publish
  data from a previous session.  Writes happen under the lifecycle lock so a
  concurrent close/open cannot produce EBADF or write to the wrong device.
"""

import base64
import errno
import fcntl
import fnmatch
import glob
import logging
import os
import select
import stat
import sys
import termios
import threading
import time

from ...core.registry import Backend

LOG = logging.getLogger("seelelink_agent.serial")

DEFAULT_PATTERNS = ["/dev/ttyUSB*", "/dev/ttyACM*", "/dev/ttyS*"]

# Linux tty/char majors: ttyS (4), tty (5), ttyGS (127), pts (136-143),
# ttyACM (166), ttyUSB (188), serial (204).
_LINUX_TTY_MAJORS = frozenset(
    {4, 5, 127, 166, 188, 204} | set(range(136, 144))
)
_DARWIN_TTY_MAJORS = frozenset({16})

BAUD_MAP = {}
for _name in dir(termios):
    if _name.startswith("B") and _name[1:].isdigit():
        BAUD_MAP[int(_name[1:])] = getattr(termios, _name)


def _valid_pattern(pattern):
    if not isinstance(pattern, str) or not pattern or "\x00" in pattern:
        return False
    if not pattern.startswith("/"):
        return False
    if any(part == ".." for part in pattern.split("/")):
        return False
    return True


def _allowed_realpaths(patterns):
    allowed = set()
    for pattern in patterns or ():
        if not _valid_pattern(pattern):
            continue
        if glob.has_magic(pattern):
            base_dir = os.path.realpath(os.path.dirname(pattern) or "/")
            base_pattern = os.path.basename(pattern)
            for match in glob.glob(pattern):
                try:
                    real = os.path.realpath(match)
                except OSError:
                    continue
                # Do not let a symlink matching the glob pull in a target
                # outside the pattern's own directory/name semantics.
                if (
                    os.path.dirname(real) == base_dir
                    and fnmatch.fnmatchcase(os.path.basename(real), base_pattern)
                ):
                    allowed.add(real)
        else:
            allowed.add(os.path.realpath(pattern))
    return allowed


def _validate_tty_stat(real, st):
    if not stat.S_ISCHR(st.st_mode):
        raise ValueError("not a tty character device: %s" % real)
    major = os.major(st.st_rdev)
    if sys.platform.startswith("linux"):
        if major not in _LINUX_TTY_MAJORS:
            raise ValueError("not an allowed tty device (major %d): %s" % (major, real))
    elif sys.platform == "darwin":
        if major not in _DARWIN_TTY_MAJORS:
            raise ValueError("not an allowed tty device (major %d): %s" % (major, real))
    else:  # pragma: no cover - other platforms
        base = os.path.basename(real)
        if not base.startswith(("tty", "cu", "pts")):
            raise ValueError("not a tty device: %s" % real)


def validate_device_path(dev, patterns):
    """Return ``(realpath, stat_result)`` for an allowlisted tty or raise."""
    if not isinstance(dev, str) or not dev or "\x00" in dev:
        raise ValueError("invalid serial device path")
    if not dev.startswith("/"):
        raise ValueError("serial device path must be absolute: %s" % dev)
    if any(part == ".." for part in dev.split("/")):
        raise ValueError("path traversal is not allowed: %s" % dev)
    real = os.path.realpath(dev)
    if real not in _allowed_realpaths(patterns):
        raise ValueError("serial device is not in the allowlist: %s" % dev)
    try:
        st = os.stat(real)
    except OSError:
        raise ValueError("serial device not found: %s" % dev)
    _validate_tty_stat(real, st)
    return real, st


def _set_exclusive(fd):
    tioc = getattr(termios, "TIOCEXCL", None)
    if tioc is None and sys.platform.startswith("linux"):
        tioc = 0x540C
    if tioc is None:
        raise ValueError("TIOCEXCL is not available on this platform")
    try:
        fcntl.ioctl(fd, tioc)
    except OSError as exc:
        raise ValueError(
            "cannot set TIOCEXCL exclusive mode: %s" % (exc.strerror or exc)
        )


def _list_ports(patterns):
    ports = []
    seen = set()
    for pattern in patterns:
        if not _valid_pattern(pattern):
            continue
        matches = sorted(glob.glob(pattern)) if glob.has_magic(pattern) else [pattern]
        for path in matches:
            try:
                real, _ = validate_device_path(path, patterns)
            except (ValueError, OSError):
                continue
            if real in seen:
                continue
            seen.add(real)
            ports.append({"path": real, "description": _describe_port(real)})
    return ports


def _describe_port(path):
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


class _Session:
    def __init__(self, generation, fd, dev, baud, client_id, opened_at):
        self.generation = generation
        self.fd = fd
        self.dev = dev
        self.baud = baud
        self.owners = {client_id: 1}
        self.refs = 1
        self.opened_at = opened_at
        self.last_activity = opened_at
        self.stop = threading.Event()
        self.thread = None
        self.closed_event_sent = False


def _normalise_client(client_id):
    if client_id is None:
        return "local"
    text = str(client_id).strip()
    return text or "local"


class SerialBridgeBackend(Backend):
    namespace = "serial"

    @classmethod
    def detect(cls, config):
        patterns = config.get("serial_allow") or DEFAULT_PATTERNS
        for pattern in patterns:
            if not _valid_pattern(pattern):
                continue
            matches = glob.glob(pattern) if glob.has_magic(pattern) else [pattern]
            for path in matches:
                try:
                    validate_device_path(path, patterns)
                    return True
                except (ValueError, OSError):
                    continue
        return False

    def __init__(self, config):
        super().__init__(config)
        self.patterns = list(config.get("serial_allow") or DEFAULT_PATTERNS)
        self._state_lock = threading.Lock()
        self._op_lock = threading.RLock()
        self._session = None
        self._generation = 0
        self._max_refs = max(1, int(config.get("serial_max_refs", 16)))
        self._session_ttl = float(config.get("serial_session_ttl", 3600.0))
        self._idle_timeout = float(config.get("serial_idle_timeout", 300.0))

    @classmethod
    def probe(cls, config):
        patterns = list(config.get("serial_allow") or DEFAULT_PATTERNS)
        return {
            "ports": _list_ports(patterns),
            "open": None,
            "actions": ["status", "list", "open", "close", "write"],
            "probe": True,
        }

    # -- discovery ---------------------------------------------------------
    def list_ports(self):
        return _list_ports(self.patterns)

    @staticmethod
    def _describe(path):
        return _describe_port(path)

    # -- open / close ------------------------------------------------------
    def open_port(self, dev, baud=115200, client_id=None):
        try:
            baud = int(baud or 115200)
        except (TypeError, ValueError):
            raise ValueError("invalid baud rate: %s" % baud)
        if baud not in BAUD_MAP:
            raise ValueError("unsupported baud rate: %s" % baud)
        client = _normalise_client(client_id)

        with self._op_lock:
            real, st = validate_device_path(dev, self.patterns)
            with self._state_lock:
                current = self._session
                if current is not None:
                    if current.dev != real:
                        raise ValueError(
                            "serial port busy: %s is already open" % current.dev
                        )
                    if current.baud != baud:
                        raise ValueError(
                            "serial port %s is already open at %d baud"
                            % (real, current.baud)
                        )
                    if current.refs >= self._max_refs:
                        raise ValueError("too many open references for %s" % real)
                    current.refs += 1
                    current.owners[client] = current.owners.get(client, 0) + 1
                    current.last_activity = time.monotonic()
                    refs = current.refs
                    result = {"ok": True, "device": real, "baud": baud, "refs": refs}
                else:
                    result = None

            if result is not None:
                return result

            flags = os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK
            if hasattr(os, "O_NOFOLLOW"):
                flags |= os.O_NOFOLLOW
            try:
                fd = os.open(real, flags)
            except OSError as exc:
                raise ValueError("cannot open serial device %s: %s" % (real, exc.strerror))

            try:
                fst = os.fstat(fd)
                if not stat.S_ISCHR(fst.st_mode) or fst.st_rdev != st.st_rdev:
                    raise ValueError("serial device changed during open: %s" % real)
                _set_exclusive(fd)
                attrs = termios.tcgetattr(fd)
                attrs[0] = 0                                    # iflag
                attrs[1] = 0                                    # oflag
                attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
                attrs[3] = 0                                    # lflag (raw)
                attrs[4] = attrs[5] = BAUD_MAP[baud]
                termios.tcsetattr(fd, termios.TCSANOW, attrs)
            except Exception as exc:
                try:
                    os.close(fd)
                except OSError:
                    pass
                if isinstance(exc, ValueError):
                    raise
                raise ValueError("cannot configure serial device %s: %s" % (real, exc))

            now = time.monotonic()
            with self._state_lock:
                self._generation += 1
                session = _Session(self._generation, fd, real, baud, client, now)
                thread = threading.Thread(
                    target=self._read_loop,
                    args=(session,),
                    name="serial-reader-%d" % session.generation,
                    daemon=True,
                )
                session.thread = thread
                self._session = session
            thread.start()
            LOG.info("serial %s opened at %d (generation %d)", real, baud, session.generation)
            return {"ok": True, "device": real, "baud": baud, "refs": 1}

    def _finish_close(self, session, reason=None):
        """Join the reader (unless called from it) and close the fd."""
        thread = session.thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=2.0)
            if thread.is_alive():
                LOG.warning("serial reader %s did not stop in time", thread.name)
        fd = session.fd
        session.fd = -1
        if fd is not None and fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        LOG.info("serial %s closed%s", session.dev, " (%s)" % reason if reason else "")

    def close_port(self, client_id=None, force=False):
        client = _normalise_client(client_id)
        with self._op_lock:
            with self._state_lock:
                session = self._session
                if session is None:
                    return {"ok": True}
                if not force:
                    owned = session.owners.get(client, 0)
                    if owned <= 0:
                        raise ValueError(
                            "serial session is owned by another client"
                        )
                    if owned > 1:
                        session.owners[client] = owned - 1
                    else:
                        session.owners.pop(client, None)
                    session.refs -= 1
                    if session.refs > 0:
                        session.last_activity = time.monotonic()
                        return {"ok": True, "refs": session.refs}
                self._session = None
                session.stop.set()
            self._finish_close(session)
            self._publish_closed(session, "closed by client")
            return {"ok": True}

    def _publish_closed(self, session, reason):
        """Publish a single structured serial:closed event for a session."""
        with self._state_lock:
            if session.closed_event_sent:
                return
            session.closed_event_sent = True
        try:
            self.publish({
                "type": "serial:closed",
                "dev": session.dev,
                "reason": str(reason or "closed"),
            })
        except Exception:
            LOG.exception("failed to publish serial:closed")

    def release_client(self, client_id):
        """Drop all serial references owned by a disconnected client."""
        client = _normalise_client(client_id)
        with self._op_lock:
            with self._state_lock:
                session = self._session
                if session is None:
                    return {"ok": True}
                owned = session.owners.pop(client, 0)
                if owned <= 0:
                    return {"ok": True}
                session.refs -= owned
                if session.refs > 0:
                    return {"ok": True, "refs": session.refs}
                self._session = None
                session.stop.set()
            self._finish_close(session)
            self._publish_closed(session, "client disconnected")
            return {"ok": True}

    def _expiry_reason(self, session, now):
        with self._state_lock:
            opened_at = session.opened_at
            last_activity = session.last_activity
        if self._session_ttl > 0 and now - opened_at >= self._session_ttl:
            return "session TTL exceeded"
        if self._idle_timeout > 0 and now - last_activity >= self._idle_timeout:
            return "idle timeout"
        return None

    def _expire_session(self, session, reason):
        # Never block behind close_port/write_port (close_port joins the reader).
        if not self._op_lock.acquire(blocking=False):
            return False
        try:
            with self._state_lock:
                if self._session is not session:
                    return False
                self._session = None
                session.stop.set()
            self._finish_close(session, reason=reason)
            self._publish_closed(session, reason)
            return True
        finally:
            self._op_lock.release()

    def _close_from_reader(self, session, reason):
        """Reader-thread fatal path: clear session, close fd, publish serial:closed."""
        while not session.stop.is_set():
            if self._op_lock.acquire(blocking=False):
                try:
                    with self._state_lock:
                        if self._session is not session:
                            return False
                        self._session = None
                        session.stop.set()
                    self._finish_close(session, reason=reason)
                    self._publish_closed(session, reason)
                    return True
                finally:
                    self._op_lock.release()
            if session.stop.wait(0.05):
                return False
        return False

    # -- io ----------------------------------------------------------------
    def _read_loop(self, session):
        close_reason = None
        while not session.stop.is_set():
            reason = self._expiry_reason(session, time.monotonic())
            if reason:
                if self._expire_session(session, reason):
                    break
                # _op_lock is held (e.g. by a slow write or close): do not
                # abandon the session with a live fd and no reader.  Wait
                # briefly and retry until the lock is free or stop is set.
                if session.stop.wait(0.05):
                    break
                continue
            fd = session.fd
            if fd is None or fd < 0:
                break
            try:
                ready, _, _ = select.select([fd], [], [], 0.1)
            except (OSError, ValueError) as exc:
                close_reason = "select error: %s" % (exc,)
                break
            if session.stop.is_set():
                break
            if not ready:
                continue
            try:
                data = os.read(fd, 4096)
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK, errno.EINTR):
                    continue
                close_reason = "read error: %s" % (exc.strerror or exc)
                break
            if not data:
                close_reason = "device disconnected (EOF)"
                break
            with self._state_lock:
                active = (
                    self._session is session
                    and session.generation == self._generation
                    and not session.stop.is_set()
                )
                if active:
                    session.last_activity = time.monotonic()
            if not active:
                break
            self.publish({
                "type": "serial:data",
                "dev": session.dev,
                "data": base64.b64encode(data).decode("ascii"),
            })
        if close_reason and not session.stop.is_set():
            self._close_from_reader(session, close_reason)

    def write_port(self, data_b64, client_id=None):
        if not isinstance(data_b64, str):
            raise ValueError("serial data must be a base64 string")
        try:
            payload = base64.b64decode(data_b64, validate=True)
        except Exception:
            raise ValueError("invalid base64 payload")
        client = _normalise_client(client_id)
        with self._op_lock:
            with self._state_lock:
                session = self._session
                if session is None or session.fd < 0:
                    raise ValueError("serial port not open")
                if client not in session.owners:
                    raise ValueError("serial port is owned by another client")
                fd = session.fd
                session.last_activity = time.monotonic()
            view = memoryview(payload)
            total = 0
            deadline = time.monotonic() + 2.0
            while total < len(payload):
                try:
                    written = os.write(fd, view[total:])
                except OSError as exc:
                    if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK, errno.EINTR):
                        if time.monotonic() > deadline:
                            raise ValueError("serial write timeout")
                        try:
                            select.select([], [fd], [], 0.1)
                        except (OSError, ValueError):
                            raise ValueError("serial port closed during write")
                        continue
                    raise ValueError("serial write failed: %s" % (exc.strerror or exc))
                if written <= 0:
                    break
                total += written
            with self._state_lock:
                if self._session is session:
                    session.last_activity = time.monotonic()
            return {"ok": True, "bytes": total}

    # -- capabilities / dispatch -------------------------------------------
    def _open_info(self):
        with self._state_lock:
            session = self._session
            if session is None:
                return None
            return {
                "device": session.dev,
                "baud": session.baud,
                "refs": session.refs,
                "clients": len(session.owners),
            }

    def capabilities(self):
        return {
            "ports": self.list_ports(),
            "open": self._open_info(),
            "actions": ["status", "list", "open", "close", "write"],
        }

    def status(self):
        return {
            "ports": self.list_ports(),
            "open": self._open_info(),
        }

    def handle(self, action, args, client_id=None):
        if action == "status":
            return self.status()
        if action == "list":
            return {"ports": self.list_ports()}
        if action == "open":
            return self.open_port(
                args.get("device") or args.get("dev"),
                args.get("baud", 115200),
                client_id=client_id,
            )
        if action == "close":
            return self.close_port(client_id=client_id)
        if action == "write":
            return self.write_port(args.get("data") or "", client_id=client_id)
        raise ValueError("unknown serial action: %s" % action)

    def stop(self):
        self.close_port(force=True)
        super().stop()
