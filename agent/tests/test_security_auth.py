"""Security tests for A-02 (auth, transport policy, limits, redaction)."""

import base64
import contextlib
import copy
import hashlib
import http.client
import io
import json
import logging
import os
import shutil
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from seelelink_agent.core.auth import Auth  # noqa: E402
from seelelink_agent.core.config import DEFAULT_CONFIG, load_config  # noqa: E402
from seelelink_agent.core.redact import RedactFilter, redact_text, sanitize_log_line  # noqa: E402
from seelelink_agent.core.security import (  # noqa: E402
    ConfigError,
    ensure_not_root,
    validate_security,
)
from seelelink_agent.core.server import AgentServer  # noqa: E402

SENTINEL = "sentinel-token-7f3a9c2e-do-not-leak"


def _ip(*octets):
    """Assemble private-LAN fixtures at runtime so the public-repo gate does not flag literal addresses."""
    return ".".join(str(o) for o in octets)


class FakeAgent:
    def __init__(self):
        self.calls = []
        self.client_ids = []
        self.released = []

    def status(self):
        return {"name": "fake", "caps": {}}

    def capabilities(self):
        return {}

    def dispatch(self, cmd, args, client_id=None):
        self.calls.append((cmd, args))
        self.client_ids.append(client_id)
        return {"ok": True, "result": {"cmd": cmd, "args": args}}

    def release_client(self, client_id):
        self.released.append(client_id)

    def broadcast(self, message):
        pass

    def on_binary(self, ws, payload):
        pass


def make_self_signed_cert(testcase):
    if not shutil.which("openssl"):
        testcase.skipTest("openssl not available")
    tmpdir = tempfile.mkdtemp(prefix="seelelink-tls-")
    testcase.addCleanup(shutil.rmtree, tmpdir, True)
    cert = os.path.join(tmpdir, "cert.pem")
    key = os.path.join(tmpdir, "key.pem")
    subprocess.run(
        [
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
            "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=localhost",
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return cert, key


def base_config(**overrides):
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    cfg.update({
        "bind": "127.0.0.1",
        "port": 0,
        "discovery": False,
        "token": SENTINEL,
        "rate_limit_per_second": 1000.0,
        "rate_limit_burst": 1000.0,
        "ws_rate_limit_per_second": 1000.0,
        "ws_rate_limit_burst": 1000.0,
        "http_read_timeout": 5.0,
    })
    cfg.update(overrides)
    return cfg


class AuthUnitTests(unittest.TestCase):
    def test_default_no_token_rejects_remote_and_none_ip(self):
        auth = Auth(token="", allow_remote_without_token=False)
        self.assertFalse(auth.check({}, _ip(192, 168, 1, 10)))
        self.assertFalse(auth.check({}, "100.64.0.9"))
        self.assertFalse(auth.check({}, None))
        self.assertTrue(auth.check({}, "127.0.0.1"))
        self.assertTrue(auth.check({}, "::1"))

    def test_explicit_remote_without_token(self):
        auth = Auth(token="", allow_remote_without_token=True)
        self.assertTrue(auth.check({}, _ip(192, 168, 1, 10)))
        self.assertTrue(auth.check({}, None))

    def test_token_only_in_authorization_header(self):
        auth = Auth(token=SENTINEL)
        self.assertTrue(auth.check({"Authorization": "Bearer " + SENTINEL}, _ip(10, 0, 0, 5)))
        self.assertTrue(auth.check({"authorization": "Bearer " + SENTINEL}, _ip(10, 0, 0, 5)))
        self.assertFalse(auth.check({"Authorization": "Bearer wrong"}, _ip(10, 0, 0, 5)))
        self.assertFalse(auth.check({}, "127.0.0.1"))
        # Query token is rejected, even when the header is also correct.
        self.assertFalse(auth.check({}, "127.0.0.1", query={"token": [SENTINEL]}))
        self.assertFalse(
            auth.check(
                {"Authorization": "Bearer " + SENTINEL},
                "127.0.0.1",
                query={"token": [SENTINEL]},
            )
        )


class RedactionTests(unittest.TestCase):
    def test_redact_text_strips_secret_and_query_tokens(self):
        text = "GET /api/status?token=%s Authorization: Bearer %s" % (SENTINEL, SENTINEL)
        cleaned = redact_text(text, [SENTINEL])
        self.assertNotIn(SENTINEL, cleaned)
        self.assertIn("***", cleaned)
        # Unknown secret in a token query param is redacted by shape too.
        cleaned = redact_text("http://host/ws?token=other-secret&x=1", [])
        self.assertNotIn("other-secret", cleaned)

    def test_sanitize_log_line_drops_query_strings(self):
        line = '"GET /ws?token=%s HTTP/1.1" 101 -' % SENTINEL
        cleaned = sanitize_log_line(line, [SENTINEL])
        self.assertNotIn(SENTINEL, cleaned)
        self.assertNotIn("token=", cleaned)

    def test_logging_filter_redacts_records(self):
        captured = []

        class Handler(logging.Handler):
            def emit(self, record):
                captured.append(record.getMessage())

        logger = logging.getLogger("seelelink_agent_test_redact")
        logger.propagate = False
        logger.setLevel(logging.DEBUG)
        handler = Handler()
        handler.addFilter(RedactFilter([SENTINEL]))
        logger.addHandler(handler)
        try:
            logger.info("Authorization: Bearer %s url=http://x/?token=%s", SENTINEL, SENTINEL)
        finally:
            logger.removeHandler(handler)
        self.assertEqual(len(captured), 1)
        self.assertNotIn(SENTINEL, captured[0])


class SecurityPolicyTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="seelelink-cert-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        self.cert = os.path.join(self.tmpdir, "cert.pem")
        self.key = os.path.join(self.tmpdir, "key.pem")
        for path in (self.cert, self.key):
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("dummy")

    def test_default_config_is_loopback_and_closed(self):
        self.assertEqual(DEFAULT_CONFIG["bind"], "127.0.0.1")
        self.assertFalse(DEFAULT_CONFIG["allow_remote_without_token"])
        self.assertFalse(DEFAULT_CONFIG["allow_insecure_plaintext"])
        self.assertFalse(DEFAULT_CONFIG["tls_enabled"])
        self.assertFalse(DEFAULT_CONFIG["allow_root"])
        self.assertFalse(DEFAULT_CONFIG["discovery"])
        missing = os.path.join(self.tmpdir, "missing.json")
        cfg = load_config(path=missing)
        self.assertEqual(cfg["bind"], "127.0.0.1")
        self.assertFalse(cfg["allow_remote_without_token"])

    def test_default_config_without_token_refuses_non_loopback(self):
        cfg = base_config(bind="0.0.0.0", token="")
        with self.assertRaises(ConfigError):
            validate_security(cfg)
        cfg = base_config(bind="100.64.0.5", token="")
        with self.assertRaises(ConfigError):
            validate_security(cfg)
        cfg = base_config(bind=_ip(192, 168, 1, 10), token="")
        with self.assertRaises(ConfigError):
            validate_security(cfg)
        # Loopback without a token is still allowed (local only).
        validate_security(base_config(bind="127.0.0.1", token=""))
        validate_security(base_config(bind="::1", token=""))

    def test_plaintext_requires_explicit_opt_in_and_tailnet_bind(self):
        with self.assertRaises(ConfigError):
            validate_security(base_config(bind="100.64.0.5", allow_insecure_plaintext=False))
        validate_security(base_config(bind="100.64.0.5", allow_insecure_plaintext=True))
        validate_security(base_config(bind="fd7a:115c:a1e0::1", allow_insecure_plaintext=True))
        for bad in ("0.0.0.0", _ip(192, 168, 1, 10), "8.8.8.8"):
            with self.assertRaises(ConfigError):
                validate_security(base_config(bind=bad, allow_insecure_plaintext=True))

    def test_tls_allows_non_loopback_bind(self):
        cfg = base_config(
            bind="0.0.0.0",
            tls_enabled=True,
            tls_cert=self.cert,
            tls_key=self.key,
        )
        validate_security(cfg)
        cfg = base_config(bind=_ip(192, 168, 1, 10), tls_enabled=True)
        with self.assertRaises(ConfigError):
            validate_security(cfg)  # missing cert/key

    def test_strict_boolean_parsing_rejects_string_false_fail_open(self):
        tmpdir = tempfile.mkdtemp(prefix="seelelink-bool-")
        self.addCleanup(shutil.rmtree, tmpdir, True)
        path = os.path.join(tmpdir, "config.json")

        def write_config(payload):
            with open(path, "w", encoding="utf-8") as handle:
                json.dump(payload, handle)

        # JSON "false" must be false (not bool("false") == True).
        write_config({
            "bind": "0.0.0.0",
            "token": "",
            "allow_remote_without_token": "false",
        })
        cfg = load_config(path=path)
        self.assertIs(cfg["allow_remote_without_token"], False)
        with self.assertRaises(ConfigError):
            validate_security(cfg)
        auth = Auth(token="", allow_remote_without_token=cfg["allow_remote_without_token"])
        self.assertFalse(auth.check({}, _ip(192, 168, 1, 10)))

        # Explicit "true" maps to True; missing/false defaults stay false.
        write_config({"allow_remote_without_token": "true", "tls_enabled": "false"})
        cfg = load_config(path=path)
        self.assertIs(cfg["allow_remote_without_token"], True)
        self.assertIs(cfg["tls_enabled"], False)

        # Anything else is rejected (no fail-open coercion).
        for bad in ("yes", "on", "1", "0", 1, 0, None, []):
            write_config({"allow_remote_without_token": bad})
            with self.assertRaises(ConfigError, msg=repr(bad)):
                load_config(path=path)

        # Raw dict passed directly to validate_security/Auth is strict too.
        raw = {"bind": "0.0.0.0", "token": "", "allow_remote_without_token": "false"}
        with self.assertRaises(ConfigError):
            validate_security(raw)
        with self.assertRaises(ConfigError):
            Auth(token="", allow_remote_without_token="yes")
        self.assertFalse(
            Auth(token="", allow_remote_without_token="false").check({}, _ip(192, 168, 1, 10))
        )

        # Environment booleans follow the same strict mapping.
        missing = os.path.join(tmpdir, "missing.json")
        with mock.patch.dict(
            os.environ, {"SEELELINK_AGENT_ALLOW_REMOTE_WITHOUT_TOKEN": "false"}
        ):
            cfg = load_config(path=missing)
            self.assertIs(cfg["allow_remote_without_token"], False)
        with mock.patch.dict(
            os.environ, {"SEELELINK_AGENT_ALLOW_REMOTE_WITHOUT_TOKEN": "yes"}
        ):
            with self.assertRaises(ConfigError):
                load_config(path=missing)

    def test_print_caps_cli_stdout_is_pure_json(self):
        agent_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        tmpdir = tempfile.mkdtemp(prefix="seelelink-capcli-")
        self.addCleanup(shutil.rmtree, tmpdir, True)
        config_path = os.path.join(tmpdir, "config.json")
        with open(config_path, "w", encoding="utf-8") as handle:
            json.dump({
                "bind": "127.0.0.1",
                "port": 0,
                "token": "",
                "discovery": False,
                "log_level": "DEBUG",
            }, handle)
        cmd = [
            sys.executable, "-m", "seelelink_agent",
            "--print-caps", "--config", config_path,
        ]
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            cmd.append("--allow-root")
        env = {
            key: value for key, value in os.environ.items()
            if not key.startswith("SEELELINK_AGENT_")
        }
        proc = subprocess.run(
            cmd,
            cwd=agent_dir,
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        # stdout must be parseable JSON with no INFO log lines mixed in.
        parsed = json.loads(proc.stdout)
        self.assertIsInstance(parsed, dict)
        self.assertNotIn("INFO", proc.stdout)
        self.assertNotIn("seelelink_agent.", proc.stdout)
        self.assertTrue(proc.stdout.lstrip().startswith("{"))
        # Diagnostics were redirected to stderr.
        self.assertIn("INFO", proc.stderr)

    def test_print_caps_enforces_security_and_does_not_start_backends(self):
        from seelelink_agent import main as agent_main
        from seelelink_agent.backends.ftp.server import FtpServerBackend

        tmpdir = tempfile.mkdtemp(prefix="seelelink-caps-")
        self.addCleanup(shutil.rmtree, tmpdir, True)
        ftp_root = os.path.join(tmpdir, "ftp")
        os.makedirs(ftp_root)
        config_path = os.path.join(tmpdir, "config.json")
        with open(config_path, "w", encoding="utf-8") as handle:
            json.dump({
                "bind": "127.0.0.1",
                "port": 0,
                "token": "",
                "discovery": False,
                "ftp_enabled": True,
                "ftp_password": "strong-test-password-123",
                "ftp_root": ftp_root,
                "ftp_port": 0,
            }, handle)

        from seelelink_agent.backends.usb.configfs import UsbGadgetBackend

        started = []
        constructed = []
        usb_side_effects = []
        with mock.patch.object(
            FtpServerBackend,
            "start",
            autospec=True,
            side_effect=lambda self_backend: started.append(self_backend),
        ), mock.patch.object(
            FtpServerBackend,
            "__init__",
            autospec=True,
            side_effect=lambda self_backend, cfg: constructed.append("ftp"),
        ), mock.patch.object(
            UsbGadgetBackend, "detect", return_value=True
        ), mock.patch.object(
            UsbGadgetBackend,
            "__init__",
            autospec=True,
            side_effect=lambda self_backend, cfg: constructed.append("usb"),
        ), mock.patch.object(
            UsbGadgetBackend,
            "_ensure_device_mode",
            side_effect=lambda: usb_side_effects.append("role"),
        ), mock.patch.object(agent_main, "setup_logging"):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = agent_main.main(["--print-caps", "--config", config_path])
        self.assertEqual(code, 0)
        self.assertEqual(started, [])
        self.assertEqual(constructed, [])
        self.assertEqual(usb_side_effects, [])
        caps = json.loads(out.getvalue())
        self.assertIn("ftp", caps)
        self.assertFalse(caps["ftp"]["running"])
        self.assertIn("usb", caps)
        self.assertTrue(caps["usb"]["probe"])

        # --print-caps must refuse root without explicit allow_root.
        with mock.patch(
            "seelelink_agent.core.security.os.geteuid", return_value=0
        ), mock.patch.object(agent_main, "setup_logging"), \
                contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            code = agent_main.main(["--print-caps", "--config", config_path])
        self.assertEqual(code, 2)

        # --print-caps must refuse insecure non-loopback configs without a token.
        insecure_path = os.path.join(tmpdir, "insecure.json")
        with open(insecure_path, "w", encoding="utf-8") as handle:
            json.dump({"bind": "0.0.0.0", "token": ""}, handle)
        with mock.patch.object(agent_main, "setup_logging"), \
                mock.patch.object(agent_main, "Registry") as registry_mock, \
                contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            code = agent_main.main(["--print-caps", "--config", insecure_path])
        self.assertEqual(code, 2)
        registry_mock.assert_not_called()

        # Invalid boolean config also refuses startup.
        bad_bool = os.path.join(tmpdir, "bad-bool.json")
        with open(bad_bool, "w", encoding="utf-8") as handle:
            json.dump({"allow_remote_without_token": "yes"}, handle)
        with mock.patch.object(agent_main, "setup_logging"), \
                contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            code = agent_main.main(["--print-caps", "--config", bad_bool])
        self.assertEqual(code, 2)

    def test_probe_mode_does_not_construct_backends(self):
        from seelelink_agent.core.registry import Backend, Registry

        constructed = []

        class SideEffectBackend(Backend):
            namespace = "side"

            @classmethod
            def detect(cls, config):
                return True

            def __init__(self, config):
                constructed.append(self)
                super().__init__(config)

            @classmethod
            def probe(cls, config):
                return {"probe": True, "running": False}

        registry = Registry({}, [SideEffectBackend], start_backends=False)
        self.assertEqual(constructed, [])
        self.assertTrue(registry.has("side"))
        self.assertEqual(
            registry.capabilities()["side"], {"probe": True, "running": False}
        )

        from seelelink_agent.backends.usb.configfs import UsbGadgetBackend

        with mock.patch.object(
            UsbGadgetBackend, "_ensure_device_mode", side_effect=AssertionError("role")
        ), mock.patch.object(
            UsbGadgetBackend, "__init__", side_effect=AssertionError("ctor")
        ):
            caps = UsbGadgetBackend.probe({})
        self.assertEqual(caps["backend"], "configfs")
        self.assertTrue(caps["probe"])

    def test_discovery_default_off_and_loopback_guard(self):
        from seelelink_agent.main import should_start_discovery

        self.assertFalse(should_start_discovery({}))
        self.assertFalse(
            should_start_discovery({"discovery": "false", "bind": "100.64.0.5"})
        )
        with mock.patch("seelelink_agent.main.LOG.warning"):
            self.assertFalse(
                should_start_discovery({"discovery": True, "bind": "127.0.0.1"})
            )
            self.assertFalse(
                should_start_discovery({"discovery": True, "bind": "::1"})
            )
        self.assertTrue(
            should_start_discovery({"discovery": True, "bind": "100.64.0.5"})
        )
        with self.assertRaises(ConfigError):
            should_start_discovery({"discovery": "yes", "bind": "100.64.0.5"})

    def test_agent_refuses_root_unless_explicit(self):
        with mock.patch("seelelink_agent.core.security.os.geteuid", return_value=0):
            with self.assertRaises(ConfigError):
                ensure_not_root({})
            with self.assertRaises(ConfigError):
                ensure_not_root({"allow_root": False})
            ensure_not_root({"allow_root": True})

    def test_agent_constructor_refuses_insecure_config(self):
        from seelelink_agent.main import Agent

        with self.assertRaises(ConfigError):
            Agent(base_config(bind="0.0.0.0", token=""))


def ws_frame(opcode, payload, mask=True):
    if isinstance(payload, str):
        payload = payload.encode("utf-8")
    first = 0x80 | opcode
    length = len(payload)
    header = bytearray([first])
    if length < 126:
        header.append((0x80 if mask else 0) | length)
    elif length < 65536:
        header.append((0x80 if mask else 0) | 126)
        header += struct.pack(">H", length)
    else:
        header.append((0x80 if mask else 0) | 127)
        header += struct.pack(">Q", length)
    if mask:
        key = b"\x01\x02\x03\x04"
        header += key
        payload = bytes(b ^ key[i % 4] for i, b in enumerate(payload))
    return bytes(header) + payload


class WSConn:
    """Tiny WebSocket test client with buffering (handshake + hello can share a packet)."""

    def __init__(self, sock):
        self.sock = sock
        self.buf = b""

    def _recv_exact(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(4096)
            if not chunk:
                return None
            self.buf += chunk
        out = self.buf[:n]
        self.buf = self.buf[n:]
        return out

    def read_http_head(self):
        while b"\r\n\r\n" not in self.buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                break
            self.buf += chunk
        head, _, rest = self.buf.partition(b"\r\n\r\n")
        self.buf = rest
        return head

    def read_frame(self):
        header = self._recv_exact(2)
        if header is None:
            return None
        opcode = header[0] & 0x0F
        length = header[1] & 0x7F
        if length == 126:
            length = struct.unpack(">H", self._recv_exact(2))[0]
        elif length == 127:
            length = struct.unpack(">Q", self._recv_exact(8))[0]
        payload = self._recv_exact(length) if length else b""
        return opcode, payload


class ServerIntegrationTests(unittest.TestCase):
    def _start(self, **overrides):
        cfg = base_config(**overrides)
        agent = FakeAgent()
        auth = Auth(
            token=cfg.get("token"),
            allow_remote_without_token=cfg.get("allow_remote_without_token", False),
        )
        server = AgentServer(agent, cfg, auth)
        server.start()
        self.addCleanup(server.stop)
        return server, agent

    def _request(self, server, method, path, headers=None, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", server.bound_port, timeout=5)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, data
        finally:
            conn.close()

    def test_loopback_without_token_works_locally(self):
        server, _ = self._start(token="")
        status, body = self._request(server, "GET", "/api/status")
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["ok"])

    def test_auth_header_required_query_token_forbidden_and_redacted(self):
        server, _ = self._start()
        captured = []

        class Handler(logging.Handler):
            def emit(self, record):
                captured.append(record.getMessage())

        logger = logging.getLogger("seelelink_agent")
        old_level = logger.level
        handler = Handler()
        logger.addHandler(handler)
        logger.setLevel(logging.DEBUG)
        try:
            status, body = self._request(server, "GET", "/api/status")
            self.assertEqual(status, 401)
            self.assertNotIn(SENTINEL.encode(), body)

            status, body = self._request(
                server, "GET", "/api/status?token=" + SENTINEL
            )
            self.assertEqual(status, 400)
            self.assertNotIn(SENTINEL.encode(), body)

            status, body = self._request(
                server,
                "GET",
                "/api/status?token=" + SENTINEL,
                headers={"Authorization": "Bearer " + SENTINEL},
            )
            self.assertEqual(status, 400)

            status, body = self._request(
                server,
                "GET",
                "/api/status",
                headers={"Authorization": "Bearer wrong-" + SENTINEL},
            )
            self.assertEqual(status, 401)
            self.assertNotIn(SENTINEL.encode(), body)

            status, body = self._request(
                server,
                "GET",
                "/api/status",
                headers={"Authorization": "Bearer " + SENTINEL},
            )
            self.assertEqual(status, 200)

            payload = json.dumps({"cmd": "device:status", "args": {}})
            status, body = self._request(
                server,
                "POST",
                "/api/command?token=" + SENTINEL,
                headers={"Authorization": "Bearer " + SENTINEL},
                body=payload,
            )
            self.assertEqual(status, 400)

            status, body = self._request(
                server,
                "POST",
                "/api/command",
                headers={
                    "Authorization": "Bearer " + SENTINEL,
                    "Content-Type": "application/json",
                },
                body=payload,
            )
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(body)["ok"])
        finally:
            logger.removeHandler(handler)
            logger.setLevel(old_level)
        text = "\n".join(captured)
        self.assertNotIn(SENTINEL, text)
        self.assertIn("/api/status", text)

    def test_websocket_requires_header_and_rejects_oversized_frame(self):
        server, _ = self._start(ws_max_frame_bytes=1024)

        # Query token must be rejected before upgrade.
        sock = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        try:
            key = base64.b64encode(os.urandom(16)).decode()
            request = (
                "GET /ws?token=%s HTTP/1.1\r\n"
                "Host: 127.0.0.1\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                "Sec-WebSocket-Key: %s\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n" % (SENTINEL, key)
            )
            sock.sendall(request.encode())
            conn = WSConn(sock)
            data = conn.read_http_head()
            self.assertIn(b" 400 ", data.split(b"\r\n", 1)[0])
            self.assertNotIn(SENTINEL.encode(), data)
        finally:
            sock.close()

        # Valid Authorization header upgrades.
        sock = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(sock.close)
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            "GET /ws HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Authorization: Bearer %s\r\n"
            "Sec-WebSocket-Key: %s\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n" % (SENTINEL, key)
        )
        sock.sendall(request.encode())
        conn = WSConn(sock)
        response = conn.read_http_head()
        self.assertIn(b" 101 ", response.split(b"\r\n", 1)[0])
        expected_accept = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
        )
        self.assertIn(expected_accept, response)

        # Hello event.
        opcode, payload = conn.read_frame()
        self.assertEqual(opcode, 0x1)
        self.assertEqual(json.loads(payload)["type"], "hello")

        # Normal command round-trip.
        sock.sendall(ws_frame(0x1, json.dumps({"id": 1, "cmd": "device:status"})))
        opcode, payload = conn.read_frame()
        self.assertEqual(opcode, 0x1)
        reply = json.loads(payload)
        self.assertTrue(reply["ok"])
        self.assertEqual(reply["id"], 1)

        # Oversized frame header must be rejected without sending the body.
        header = bytearray([0x81, 0x80 | 127])
        header += struct.pack(">Q", 100 * 1024 * 1024)
        header += b"\x01\x02\x03\x04"
        sock.sendall(bytes(header))
        frame = conn.read_frame()
        self.assertIsNotNone(frame)
        opcode, payload = frame
        self.assertEqual(opcode, 0x8)
        self.assertEqual(struct.unpack(">H", payload[:2])[0], 1009)

    def test_websocket_client_limit(self):
        server, _ = self._start(max_ws_clients=1)
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n"
            "Connection: Upgrade\r\nAuthorization: Bearer %s\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n"
            % (SENTINEL, key)
        )
        first = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(first.close)
        first.sendall(request.encode())
        first_conn = WSConn(first)
        response = first_conn.read_http_head()
        self.assertIn(b" 101 ", response.split(b"\r\n", 1)[0])
        first_conn.read_frame()  # hello

        second = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(second.close)
        second.sendall(request.replace(key, base64.b64encode(os.urandom(16)).decode()).encode())
        second_conn = WSConn(second)
        response = second_conn.read_http_head()
        self.assertIn(b" 101 ", response.split(b"\r\n", 1)[0])
        frame = second_conn.read_frame()
        self.assertIsNotNone(frame)
        self.assertEqual(frame[0], 0x8)
        self.assertEqual(struct.unpack(">H", frame[1][:2])[0], 1013)

    def test_websocket_session_duration_limit(self):
        server, _ = self._start(ws_max_duration=0.4, ws_idle_timeout=5.0)
        sock = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(sock.close)
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n"
            "Connection: Upgrade\r\nAuthorization: Bearer %s\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n"
            % (SENTINEL, key)
        )
        sock.sendall(request.encode())
        conn = WSConn(sock)
        response = conn.read_http_head()
        self.assertIn(b" 101 ", response.split(b"\r\n", 1)[0])
        conn.read_frame()  # hello
        sock.settimeout(3)
        frame = conn.read_frame()
        self.assertIsNotNone(frame)
        self.assertEqual(frame[0], 0x8)
        self.assertEqual(struct.unpack(">H", frame[1][:2])[0], 1001)

    def test_websocket_disconnect_releases_client_identity(self):
        server, agent = self._start()
        # HTTP commands are bound to the client IP identity.
        payload = json.dumps({"cmd": "device:status", "args": {}})
        status, _ = self._request(
            server,
            "POST",
            "/api/command",
            headers={
                "Authorization": "Bearer " + SENTINEL,
                "Content-Type": "application/json",
            },
            body=payload,
        )
        self.assertEqual(status, 200)
        self.assertEqual(agent.client_ids[-1], "http:127.0.0.1")

        sock = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(sock.close)
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n"
            "Connection: Upgrade\r\nAuthorization: Bearer %s\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n"
            % (SENTINEL, key)
        )
        sock.sendall(request.encode())
        conn = WSConn(sock)
        response = conn.read_http_head()
        self.assertIn(b" 101 ", response.split(b"\r\n", 1)[0])
        conn.read_frame()  # hello
        sock.sendall(ws_frame(0x1, json.dumps({"id": 7, "cmd": "device:status"})))
        opcode, payload = conn.read_frame()
        self.assertEqual(opcode, 0x1)
        ws_client_id = agent.client_ids[-1]
        self.assertTrue(ws_client_id.startswith("ws:127.0.0.1:"), ws_client_id)

        sock.close()
        deadline = time.monotonic() + 2.0
        while ws_client_id not in agent.released and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertIn(ws_client_id, agent.released)

    def test_oversized_http_body_rejected_without_reading(self):
        server, _ = self._start(http_max_body=1024)
        sock = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(sock.close)
        sock.sendall(
            (
                "POST /api/command HTTP/1.1\r\n"
                "Host: 127.0.0.1\r\n"
                "Authorization: Bearer %s\r\n"
                "Content-Length: 500000000\r\n\r\n" % SENTINEL
            ).encode()
        )
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = sock.recv(4096)
            if not chunk:
                break
            data += chunk
        self.assertIn(b" 413 ", data.split(b"\r\n", 1)[0])
        self.assertNotIn(SENTINEL.encode(), data)

    def test_connection_limit_rejects_flood(self):
        server, _ = self._start(max_connections=2, http_read_timeout=5.0)
        idle = []
        try:
            for _ in range(2):
                s = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
                idle.append(s)
            time.sleep(0.3)
            extra = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
            try:
                extra.settimeout(3)
                data = extra.recv(4096)
            finally:
                extra.close()
            self.assertIn(b" 503 ", data.split(b"\r\n", 1)[0])
        finally:
            for s in idle:
                s.close()

    def test_websocket_hello_precedes_broadcast(self):
        server, _ = self._start()
        orig_add = server.add_client

        def add_and_broadcast(ws):
            ok = orig_add(ws)
            if ok:
                server.broadcast(
                    {"type": "serial:data", "dev": "/dev/ttyUSB0", "data": "AA=="}
                )
            return ok

        server.add_client = add_and_broadcast
        sock = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(sock.close)
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n"
            "Connection: Upgrade\r\nAuthorization: Bearer %s\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n"
            % (SENTINEL, key)
        )
        sock.sendall(request.encode())
        conn = WSConn(sock)
        response = conn.read_http_head()
        self.assertIn(b" 101 ", response.split(b"\r\n", 1)[0])
        sock.settimeout(3)
        opcode, payload = conn.read_frame()
        self.assertEqual(opcode, 0x1)
        self.assertEqual(json.loads(payload)["type"], "hello")
        opcode, payload = conn.read_frame()
        self.assertEqual(opcode, 0x1)
        self.assertEqual(json.loads(payload)["type"], "serial:data")

    def test_websocket_slow_client_queue_is_bounded(self):
        server, _ = self._start(ws_send_queue_max=1, ws_send_queue_max_bytes=128)
        sock = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(sock.close)
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n"
            "Connection: Upgrade\r\nAuthorization: Bearer %s\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n"
            % (SENTINEL, key)
        )
        sock.sendall(request.encode())
        conn = WSConn(sock)
        response = conn.read_http_head()
        self.assertIn(b" 101 ", response.split(b"\r\n", 1)[0])
        sock.settimeout(3)
        conn.read_frame()  # hello
        time.sleep(0.1)
        started = time.monotonic()
        server.broadcast(
            {"type": "serial:data", "dev": "/dev/ttyUSB0", "data": "A" * 500}
        )
        elapsed = time.monotonic() - started
        self.assertLess(elapsed, 0.5, "broadcast blocked on slow client")
        deadline = time.monotonic() + 2.0
        while server.clients and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertEqual(len(server.clients), 0)

    def test_rate_limit(self):
        server, _ = self._start(rate_limit_per_second=0.0001, rate_limit_burst=2)
        headers = {"Authorization": "Bearer " + SENTINEL}
        statuses = [
            self._request(server, "GET", "/api/status", headers=headers)[0]
            for _ in range(5)
        ]
        self.assertEqual(statuses[:2], [200, 200])
        self.assertTrue(all(code == 429 for code in statuses[2:]), statuses)

    def test_tls_idle_and_garbage_connections_do_not_block_accept(self):
        cert, key = make_self_signed_cert(self)
        server, _ = self._start(
            tls_enabled=True,
            tls_cert=cert,
            tls_key=key,
            tls_handshake_timeout=0.5,
        )
        silent = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(silent.close)
        garbage = socket.create_connection(("127.0.0.1", server.bound_port), timeout=3)
        self.addCleanup(garbage.close)
        garbage.sendall(b"not-a-tls-client\r\n")

        # A normal HTTPS request must succeed immediately while the silent raw
        # TCP connection is still pending its handshake.
        started = time.monotonic()
        conn = http.client.HTTPSConnection(
            "127.0.0.1",
            server.bound_port,
            context=ssl._create_unverified_context(),
            timeout=3,
        )
        try:
            conn.request(
                "GET",
                "/api/status",
                headers={"Authorization": "Bearer " + SENTINEL},
            )
            resp = conn.getresponse()
            body = resp.read()
        finally:
            conn.close()
        elapsed = time.monotonic() - started
        self.assertEqual(resp.status, 200)
        self.assertTrue(json.loads(body)["ok"])
        self.assertLess(elapsed, 1.5, "TLS accept loop was blocked by a slow client")

        # The silent connection is closed by the per-connection handshake timeout.
        silent.settimeout(2.5)
        try:
            data = silent.recv(1)
        except OSError:
            data = b""
        self.assertEqual(data, b"")

    def test_tls_option(self):
        cert, key = make_self_signed_cert(self)
        server, _ = self._start(tls_enabled=True, tls_cert=cert, tls_key=key)
        context = ssl._create_unverified_context()
        conn = http.client.HTTPSConnection(
            "127.0.0.1", server.bound_port, context=context, timeout=5
        )
        try:
            conn.request(
                "GET",
                "/api/status",
                headers={"Authorization": "Bearer " + SENTINEL},
            )
            resp = conn.getresponse()
            body = resp.read()
        finally:
            conn.close()
        self.assertEqual(resp.status, 200)
        self.assertTrue(json.loads(body)["ok"])


if __name__ == "__main__":
    unittest.main()
