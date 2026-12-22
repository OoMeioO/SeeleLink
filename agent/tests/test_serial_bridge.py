"""Serial whitelist / concurrency tests for B-03."""

import base64
import errno
import os
import pty
import select
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from seelelink_agent.backends.serial import tty_bridge  # noqa: E402
from seelelink_agent.backends.serial.tty_bridge import (  # noqa: E402
    SerialBridgeBackend,
    validate_device_path,
)


def make_pty():
    master, slave = pty.openpty()
    path = os.ttyname(slave)
    return master, slave, path


class SerialWhitelistTests(unittest.TestCase):
    def setUp(self):
        self.master, self.slave, self.path = make_pty()
        self.addCleanup(self._close_pty, self.master, self.slave)
        self.tmpdir = tempfile.mkdtemp(prefix="seelelink-serial-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)

    @staticmethod
    def _close_pty(master, slave):
        for fd in (slave, master):
            try:
                os.close(fd)
            except OSError:
                pass

    def test_non_allowlisted_and_traversal_rejected(self):
        with self.assertRaises(ValueError):
            validate_device_path("/etc/passwd", [self.path])
        with self.assertRaises(ValueError):
            validate_device_path(self.path + "/../../etc/passwd", [self.path])
        with self.assertRaises(ValueError):
            validate_device_path("/dev/../dev/null", [self.path])
        with self.assertRaises(ValueError):
            validate_device_path("relative/tty", [self.path])
        with self.assertRaises(ValueError):
            validate_device_path(self.path, ["relative/*"])

    def test_non_tty_char_and_regular_files_rejected(self):
        with self.assertRaises(ValueError):
            validate_device_path("/dev/null", ["/dev/null"])
        regular = os.path.join(self.tmpdir, "fake-tty")
        with open(regular, "w", encoding="utf-8") as handle:
            handle.write("x")
        with self.assertRaises(ValueError):
            validate_device_path(regular, [regular])
        # Symlink allowlisted path that resolves to a non-tty is rejected.
        link = os.path.join(self.tmpdir, "link-to-null")
        os.symlink("/dev/null", link)
        with self.assertRaises(ValueError):
            validate_device_path(link, [link])

    def test_symlink_to_non_allowlisted_device_rejected(self):
        other_master, other_slave, other_path = make_pty()
        self.addCleanup(self._close_pty, other_master, other_slave)
        link = os.path.join(self.tmpdir, "other-tty")
        os.symlink(other_path, link)
        with self.assertRaises(ValueError):
            validate_device_path(link, [self.path])
        # Realpath matching an allowlisted device is accepted.
        real, _ = validate_device_path(self.path, [self.path])
        self.assertEqual(real, os.path.realpath(self.path))

    def test_glob_allowlist_and_list_ports(self):
        pattern = os.path.join(
            os.path.dirname(self.path),
            os.path.basename(self.path)[:4] + "*",
        )
        backend = SerialBridgeBackend({"serial_allow": [pattern]})
        paths = [p["path"] for p in backend.list_ports()]
        self.assertIn(os.path.realpath(self.path), paths)

    def test_glob_symlink_target_must_match_pattern_semantics(self):
        link_dir = tempfile.mkdtemp(prefix="seelelink-glob-")
        self.addCleanup(shutil.rmtree, link_dir, True)
        link = os.path.join(link_dir, "ttyUSB0")
        os.symlink(self.path, link)
        pattern = os.path.join(link_dir, "ttyUSB*")
        # Symlink matches the glob path but its real target is outside the
        # pattern's directory/name semantics -> rejected.
        with self.assertRaises(ValueError):
            validate_device_path(self.path, [pattern])
        # Exact allowlist entries still resolve via realpath.
        real, _ = validate_device_path(link, [link])
        self.assertEqual(real, os.path.realpath(self.path))

    def test_open_rejects_non_allowlisted_device(self):
        other_master, other_slave, other_path = make_pty()
        self.addCleanup(self._close_pty, other_master, other_slave)
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        self.addCleanup(backend.stop)
        with self.assertRaises(ValueError):
            backend.open_port(other_path)
        with self.assertRaises(ValueError):
            backend.open_port("/dev/null")
        self.assertIsNone(backend.status()["open"])


class SerialSessionTests(unittest.TestCase):
    def setUp(self):
        self.master, self.slave, self.path = make_pty()
        self.addCleanup(self._close_pty, self.master, self.slave)
        self.events = []
        self.backend = SerialBridgeBackend({"serial_allow": [self.path]})
        self.backend.publish = self.events.append
        self.addCleanup(self.backend.stop)

    @staticmethod
    def _close_pty(master, slave):
        for fd in (slave, master):
            try:
                os.close(fd)
            except OSError:
                pass

    def _read_master(self, count, timeout=2.0):
        data = b""
        deadline = time.monotonic() + timeout
        while len(data) < count and time.monotonic() < deadline:
            ready, _, _ = select.select([self.master], [], [], 0.1)
            if ready:
                data += os.read(self.master, count - len(data))
        return data

    def _wait_event(self, predicate, timeout=2.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for event in list(self.events):
                if predicate(event):
                    return event
            time.sleep(0.02)
        return None

    def test_open_write_read_close_and_tiocexcl(self):
        with mock.patch.object(
            tty_bridge, "_set_exclusive", wraps=tty_bridge._set_exclusive
        ) as exclusive:
            result = self.backend.open_port(self.path, 115200)
        self.assertTrue(result["ok"])
        self.assertEqual(result["refs"], 1)
        self.assertTrue(exclusive.called)
        real = os.path.realpath(self.path)
        self.assertEqual(self.backend.status()["open"]["device"], real)

        payload = base64.b64encode(b"hello").decode()
        self.assertEqual(self.backend.write_port(payload), {"ok": True, "bytes": 5})
        self.assertEqual(self._read_master(5), b"hello")

        os.write(self.master, b"world")
        event = self._wait_event(lambda e: e.get("type") == "serial:data")
        self.assertIsNotNone(event)
        self.assertEqual(event["dev"], real)
        self.assertEqual(base64.b64decode(event["data"]), b"world")

        self.assertTrue(self.backend.close_port()["ok"])
        self.assertIsNone(self.backend.status()["open"])

    def test_single_session_refcount_and_busy(self):
        other_master, other_slave, other_path = make_pty()
        self.addCleanup(self._close_pty, other_master, other_slave)
        backend = SerialBridgeBackend(
            {"serial_allow": [self.path, other_path], "serial_max_refs": 2}
        )
        self.addCleanup(backend.stop)

        self.assertEqual(backend.open_port(self.path, 115200)["refs"], 1)
        self.assertEqual(backend.open_port(self.path, 115200)["refs"], 2)
        with self.assertRaises(ValueError):
            backend.open_port(self.path, 115200)  # max refs
        with self.assertRaises(ValueError):
            backend.open_port(self.path, 9600)  # baud mismatch
        with self.assertRaises(ValueError):
            backend.open_port(other_path, 115200)  # different device busy
        self.assertEqual(backend.close_port()["refs"], 1)
        self.assertIsNotNone(backend.status()["open"])
        self.assertTrue(backend.close_port()["ok"])
        self.assertIsNone(backend.status()["open"])
        # After closing the first device, another device can be opened.
        self.assertTrue(backend.open_port(other_path, 115200)["ok"])
        backend.close_port()

    def test_old_reader_does_not_resurrect_after_close(self):
        other_master, other_slave, other_path = make_pty()
        self.addCleanup(self._close_pty, other_master, other_slave)
        backend = SerialBridgeBackend({"serial_allow": [self.path, other_path]})
        backend.publish = self.events.append
        self.addCleanup(backend.stop)

        backend.open_port(self.path, 115200)
        first = backend._session
        self.assertIsNotNone(first)
        self.assertIsNotNone(first.thread)
        backend.close_port()
        self.assertTrue(first.stop.is_set())
        self.assertFalse(first.thread.is_alive())

        self.events.clear()
        backend.open_port(other_path, 115200)
        # Data on the old device must not be published by an old reader.
        os.write(self.master, b"stale-old-data")
        time.sleep(0.35)
        self.assertEqual(self.events, [])
        # New device still reads normally and old reader did not respawn.
        os.write(other_master, b"fresh")
        event = self._wait_event(lambda e: e.get("type") == "serial:data")
        self.assertIsNotNone(event)
        self.assertEqual(event["dev"], os.path.realpath(other_path))
        self.assertEqual(base64.b64decode(event["data"]), b"fresh")
        readers = [
            t for t in threading.enumerate()
            if t.name.startswith("serial-reader") and t.is_alive()
        ]
        self.assertLessEqual(len(readers), 1)
        backend.close_port()
        self.assertFalse(first.thread.is_alive())

    def test_write_after_close_is_not_ebadf(self):
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200)
        backend.close_port()
        with self.assertRaises(ValueError):
            backend.write_port(base64.b64encode(b"x").decode())
        with self.assertRaises(ValueError):
            backend.write_port("not base64!!!")

    def test_tiocexcl_failure_fails_closed(self):
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        self.addCleanup(backend.stop)
        with mock.patch.object(
            tty_bridge.fcntl,
            "ioctl",
            side_effect=OSError(errno.ENOTTY, "not a tty"),
        ):
            with self.assertRaises(ValueError):
                backend.open_port(self.path, 115200)
        self.assertIsNone(backend.status()["open"])

    def test_tcgetattr_failure_closes_fd(self):
        real, st = validate_device_path(self.path, [self.path])
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        self.addCleanup(backend.stop)
        with mock.patch.object(tty_bridge.os, "open", return_value=4242), \
                mock.patch.object(tty_bridge.os, "fstat", return_value=st), \
                mock.patch.object(tty_bridge.os, "close") as close_mock, \
                mock.patch.object(tty_bridge, "_set_exclusive"), \
                mock.patch.object(
                    tty_bridge.termios, "tcgetattr", side_effect=OSError("bad tty")
                ):
            with self.assertRaises(ValueError):
                backend.open_port(self.path, 115200)
            close_mock.assert_called_once_with(4242)
        self.assertIsNone(backend.status()["open"])

    def test_concurrent_open_write_close_no_errors_or_mixed_writes(self):
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        self.addCleanup(backend.stop)
        threads_count = 8
        barrier = threading.Barrier(threads_count)
        errors = []
        payloads = [("T%d" % i).encode() for i in range(threads_count)]

        def worker(payload):
            try:
                backend.open_port(self.path, 115200)
                barrier.wait(timeout=5)
                backend.write_port(base64.b64encode(payload).decode())
                barrier.wait(timeout=5)
                backend.close_port()
            except Exception as exc:  # pragma: no cover - failure detail
                errors.append(exc)

        threads = [
            threading.Thread(target=worker, args=(p,)) for p in payloads
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)
        self.assertEqual(errors, [])

        raw = self._read_master(sum(len(p) for p in payloads), timeout=3.0)
        self.assertEqual(len(raw), sum(len(p) for p in payloads))
        # Writes are serialized under the lock, so each payload is contiguous.
        chunks = [raw[i:i + 2] for i in range(0, len(raw), 2)]
        self.assertEqual(sorted(chunks), sorted(payloads))
        self.assertIsNone(backend.status()["open"])

    def test_refs_bound_to_clients_and_non_owner_rejected(self):
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        self.addCleanup(backend.stop)
        self.assertEqual(
            backend.open_port(self.path, 115200, client_id="ws:1")["refs"], 1
        )
        self.assertEqual(
            backend.open_port(self.path, 115200, client_id="ws:2")["refs"], 2
        )
        payload = base64.b64encode(b"x").decode()
        # A client without a reference cannot write or close another's session.
        with self.assertRaises(ValueError):
            backend.write_port(payload, client_id="ws:3")
        with self.assertRaises(ValueError):
            backend.close_port(client_id="ws:3")
        self.assertEqual(backend.status()["open"]["refs"], 2)
        self.assertEqual(backend.status()["open"]["clients"], 2)

        self.assertEqual(backend.close_port(client_id="ws:2")["refs"], 1)
        self.assertIsNotNone(backend.status()["open"])
        self.assertTrue(backend.close_port(client_id="ws:1")["ok"])
        self.assertIsNone(backend.status()["open"])

    def test_release_client_drops_only_its_references(self):
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        backend.open_port(self.path, 115200, client_id="ws:2")
        backend.release_client("ws:unknown")
        self.assertEqual(backend.status()["open"]["refs"], 2)
        self.assertEqual(backend.release_client("ws:1")["refs"], 1)
        self.assertIsNotNone(backend.status()["open"])
        self.assertTrue(backend.release_client("ws:2")["ok"])
        self.assertIsNone(backend.status()["open"])

    def test_serial_session_ttl_expires_and_reclaims(self):
        backend = SerialBridgeBackend(
            {"serial_allow": [self.path], "serial_session_ttl": 0.3,
             "serial_idle_timeout": 10.0}
        )
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="http:127.0.0.1")
        session = backend._session
        self.assertIsNotNone(session)
        deadline = time.monotonic() + 2.0
        while backend.status()["open"] is not None and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertIsNone(backend.status()["open"])
        self.assertFalse(session.thread.is_alive())

    def test_serial_idle_timeout_expires_and_activity_extends(self):
        backend = SerialBridgeBackend(
            {"serial_allow": [self.path], "serial_session_ttl": 10.0,
             "serial_idle_timeout": 0.35}
        )
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        payload = base64.b64encode(b"a").decode()
        for _ in range(3):
            time.sleep(0.15)
            backend.write_port(payload, client_id="ws:1")
        self.assertIsNotNone(backend.status()["open"])
        deadline = time.monotonic() + 2.0
        while backend.status()["open"] is not None and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertIsNone(backend.status()["open"])

    def test_ttl_expiry_retries_while_op_lock_is_contended(self):
        backend = SerialBridgeBackend(
            {"serial_allow": [self.path], "serial_session_ttl": 0.2,
             "serial_idle_timeout": 10.0}
        )
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        session = backend._session
        self.assertIsNotNone(session)
        # Hold _op_lock past the TTL (like a slow write_port): the reader must
        # stay alive and retry instead of exiting with the session/fd leaked.
        with backend._op_lock:
            time.sleep(0.35)
            self.assertIs(backend.status()["open"] is not None, True)
            self.assertTrue(session.thread.is_alive())
        deadline = time.monotonic() + 2.0
        while backend.status()["open"] is not None and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertIsNone(backend.status()["open"])
        self.assertFalse(session.thread.is_alive())
        self.assertEqual(session.fd, -1)

    def test_idle_expiry_retries_while_op_lock_is_contended(self):
        backend = SerialBridgeBackend(
            {"serial_allow": [self.path], "serial_session_ttl": 10.0,
             "serial_idle_timeout": 0.2}
        )
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        session = backend._session
        with backend._op_lock:
            time.sleep(0.35)
            self.assertIsNotNone(backend.status()["open"])
            self.assertTrue(session.thread.is_alive())
        deadline = time.monotonic() + 2.0
        while backend.status()["open"] is not None and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertIsNone(backend.status()["open"])
        self.assertFalse(session.thread.is_alive())

    def test_idle_expiry_publishes_serial_closed_event(self):
        backend = SerialBridgeBackend(
            {"serial_allow": [self.path], "serial_session_ttl": 10.0,
             "serial_idle_timeout": 0.3}
        )
        backend.publish = self.events.append
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        event = self._wait_event(lambda e: e.get("type") == "serial:closed", timeout=2.0)
        self.assertIsNotNone(event)
        self.assertEqual(event["dev"], os.path.realpath(self.path))
        self.assertEqual(event["reason"], "idle timeout")
        self.assertIsNone(backend.status()["open"])

    def test_session_ttl_expiry_publishes_serial_closed_event(self):
        backend = SerialBridgeBackend(
            {"serial_allow": [self.path], "serial_session_ttl": 0.3,
             "serial_idle_timeout": 10.0}
        )
        backend.publish = self.events.append
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        event = self._wait_event(lambda e: e.get("type") == "serial:closed", timeout=2.0)
        self.assertIsNotNone(event)
        self.assertEqual(event["dev"], os.path.realpath(self.path))
        self.assertEqual(event["reason"], "session TTL exceeded")
        self.assertIsNone(backend.status()["open"])

    def test_hot_unplug_clears_session_and_publishes_serial_closed(self):
        backend = SerialBridgeBackend(
            {"serial_allow": [self.path], "serial_session_ttl": 60.0,
             "serial_idle_timeout": 60.0}
        )
        backend.publish = self.events.append
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        session = backend._session
        self.assertIsNotNone(session)
        # Close the PTY master: slave reads hit EOF/EIO (device unplugged).
        os.close(self.master)
        self.master = -1
        event = self._wait_event(lambda e: e.get("type") == "serial:closed", timeout=3.0)
        self.assertIsNotNone(event)
        self.assertEqual(event["dev"], os.path.realpath(self.path))
        self.assertIsNone(backend.status()["open"])
        deadline = time.monotonic() + 2.0
        while session.thread.is_alive() and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertFalse(session.thread.is_alive())
        self.assertEqual(session.fd, -1)

    def test_read_error_clears_session_and_publishes_serial_closed(self):
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        backend.publish = self.events.append
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        session = backend._session
        self.assertIsNotNone(session)
        with mock.patch.object(
            tty_bridge.os, "read", side_effect=OSError(errno.EIO, "I/O error")
        ):
            os.write(self.master, b"trigger")
            event = self._wait_event(lambda e: e.get("type") == "serial:closed", timeout=2.0)
        self.assertIsNotNone(event)
        self.assertIn("read error", event["reason"])
        self.assertIsNone(backend.status()["open"])
        self.assertEqual(session.fd, -1)

    def test_select_error_clears_session_and_publishes_serial_closed(self):
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        backend.publish = self.events.append
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        session = backend._session
        self.assertIsNotNone(session)
        with mock.patch.object(
            tty_bridge.select, "select", side_effect=OSError(errno.EBADF, "bad fd")
        ):
            event = self._wait_event(lambda e: e.get("type") == "serial:closed", timeout=2.0)
        self.assertIsNotNone(event)
        self.assertIn("select error", event["reason"])
        self.assertIsNone(backend.status()["open"])
        self.assertEqual(session.fd, -1)

    def test_close_and_release_publish_serial_closed_once(self):
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        backend.publish = self.events.append
        self.addCleanup(backend.stop)
        backend.open_port(self.path, 115200, client_id="ws:1")
        backend.open_port(self.path, 115200, client_id="ws:2")
        backend.close_port(client_id="ws:2")
        # refs remain -> no close event yet
        self.assertEqual([e for e in self.events if e.get("type") == "serial:closed"], [])
        backend.release_client("ws:1")
        closed_events = [e for e in self.events if e.get("type") == "serial:closed"]
        self.assertEqual(len(closed_events), 1)
        self.assertEqual(closed_events[0]["reason"], "client disconnected")
        backend.close_port(force=True)
        self.assertEqual(len([e for e in self.events if e.get("type") == "serial:closed"]), 1)

    def test_concurrent_open_close_stress_no_ebadf(self):
        backend = SerialBridgeBackend({"serial_allow": [self.path]})
        self.addCleanup(backend.stop)
        errors = []
        stop = threading.Event()

        def worker(index):
            try:
                for i in range(25):
                    backend.open_port(self.path, 115200)
                    backend.write_port(base64.b64encode(b"x").decode())
                    backend.close_port()
            except Exception as exc:  # pragma: no cover
                errors.append(exc)
                stop.set()

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=15)
        self.assertEqual(errors, [])
        self.assertIsNone(backend.status()["open"])
        # Drain any pty output so the kernel buffer does not fill other tests.
        while select.select([self.master], [], [], 0)[0]:
            try:
                os.read(self.master, 4096)
            except OSError:
                break
        readers = [
            t for t in threading.enumerate()
            if t.name.startswith("serial-reader") and t.is_alive()
        ]
        self.assertEqual(readers, [])


if __name__ == "__main__":
    unittest.main()
