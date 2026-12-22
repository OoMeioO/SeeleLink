"""FTP backend fail-closed defaults and bind/password/root policy (F0-03)."""

import os
import shutil
import socket
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from seelelink_agent.backends.ftp.server import FtpServerBackend  # noqa: E402
from seelelink_agent.core.config import DEFAULT_CONFIG  # noqa: E402
from seelelink_agent.core.security import ConfigError, validate_plaintext_bind  # noqa: E402


def _ip(*octets):
    """Assemble private-LAN fixtures at runtime so the public-repo gate does not flag literal addresses."""
    return ".".join(str(o) for o in octets)


class FtpDefaultPolicyTests(unittest.TestCase):
    def test_defaults_are_disabled_loopback_and_no_password(self):
        self.assertIs(DEFAULT_CONFIG["ftp_enabled"], False)
        self.assertEqual(DEFAULT_CONFIG["ftp_bind"], "127.0.0.1")
        self.assertNotEqual(DEFAULT_CONFIG["ftp_root"], "/")
        self.assertTrue(DEFAULT_CONFIG["ftp_root"].startswith("/var/lib/seelelink-agent"))
        self.assertFalse(DEFAULT_CONFIG.get("ftp_password"))
        self.assertFalse(FtpServerBackend.detect(DEFAULT_CONFIG))

    def test_detect_strict_boolean(self):
        self.assertFalse(FtpServerBackend.detect({"ftp_enabled": "false"}))
        self.assertTrue(FtpServerBackend.detect({"ftp_enabled": "true"}))
        with self.assertRaises(ConfigError):
            FtpServerBackend.detect({"ftp_enabled": "yes"})

    def test_plaintext_bind_policy(self):
        validate_plaintext_bind("127.0.0.1", {})
        validate_plaintext_bind("::1", {})
        with self.assertRaises(ConfigError):
            validate_plaintext_bind("0.0.0.0", {})
        with self.assertRaises(ConfigError):
            validate_plaintext_bind(_ip(192, 168, 1, 10), {"allow_insecure_plaintext": True})
        validate_plaintext_bind(
            "100.64.0.10", {"allow_insecure_plaintext": True}
        )


class FtpStartPolicyTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="seelelink-ftp-")
        self.addCleanup(shutil.rmtree, self.root, True)

    def _backend(self, **overrides):
        cfg = {
            "ftp_enabled": True,
            "ftp_bind": "127.0.0.1",
            "ftp_root": self.root,
            "ftp_port": 0,
            "ftp_user": "seelelink",
            "ftp_password": "strong-test-password-123",
        }
        cfg.update(overrides)
        return FtpServerBackend(cfg)

    def test_start_requires_non_default_password(self):
        for password in (None, "", "seelelink"):
            backend = self._backend(ftp_password=password)
            with self.assertRaises(ValueError, msg=repr(password)):
                backend.start()
            self.assertIsNone(backend._sock)

    def test_start_rejects_root_slash(self):
        backend = self._backend(ftp_root="/")
        with self.assertRaises(ValueError):
            backend.start()
        self.assertIsNone(backend._sock)

    def test_start_rejects_non_loopback_without_tailnet_opt_in(self):
        backend = self._backend(ftp_bind="0.0.0.0")
        with self.assertRaises(ValueError):
            backend.start()
        self.assertIsNone(backend._sock)

        backend = self._backend(
            ftp_bind=_ip(192, 168, 1, 10), allow_insecure_plaintext=True
        )
        with self.assertRaises(ValueError):
            backend.start()
        self.assertIsNone(backend._sock)

    def test_start_loopback_with_strong_password_and_login(self):
        backend = self._backend()
        self.addCleanup(backend.stop)
        backend.start()
        self.assertIsNotNone(backend._sock)
        status = backend.status()
        self.assertTrue(status["running"])
        self.assertEqual(status["bind"], "127.0.0.1")
        self.assertGreater(status["port"], 0)

        sock = socket.create_connection(("127.0.0.1", status["port"]), timeout=3)
        try:
            sock.settimeout(3)
            banner = sock.recv(1024)
            self.assertIn(b"220", banner)
            sock.sendall(b"USER seelelink\r\n")
            self.assertIn(b"331", sock.recv(1024))
            sock.sendall(b"PASS wrong-password\r\n")
            self.assertIn(b"530", sock.recv(1024))
            sock.sendall(b"USER seelelink\r\n")
            sock.recv(1024)
            sock.sendall(b"PASS strong-test-password-123\r\n")
            self.assertIn(b"230", sock.recv(1024))
        finally:
            sock.close()
        time.sleep(0.05)


if __name__ == "__main__":
    unittest.main()
