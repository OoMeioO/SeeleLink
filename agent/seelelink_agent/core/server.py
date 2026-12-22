"""HTTP + WebSocket front-end for the agent.

Endpoints
---------
GET  /api/status           device status and capability map
GET  /api/caps             capability map only
POST /api/command          {"cmd": "device:display:image", "args": {...}}
GET  /ws                   WebSocket: commands in, events out

All commands use the same ``device:<namespace>:<action>`` shape as the
desktop Control API so the PC side can reuse its dispatcher.

Authentication is ``Authorization: Bearer <token>`` only; query-string tokens
are rejected.  The server enforces connection/thread caps, read/idle/duration
timeouts, WebSocket frame size limits, request body limits and per-client
rate limits.
"""

import inspect
import json
import logging
import socket
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .redact import sanitize_log_line
from .security import build_ssl_context, parse_bool, validate_security
from .ws import WebSocket, OP_CLOSE, OP_PING, OP_PONG, OP_TEXT

LOG = logging.getLogger("seelelink_agent.server")

MAX_BODY = 32 * 1024 * 1024  # default image upload limit; override with http_max_body


class _BodyError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class RateLimiter:
    """Per-client token bucket."""

    def __init__(self, rate, burst):
        self.rate = max(float(rate), 0.0)
        self.burst = max(float(burst), 1.0)
        self._buckets = {}
        self._lock = threading.Lock()

    def allow(self, key, now=None):
        if self.rate <= 0:
            return True
        now = time.monotonic() if now is None else now
        with self._lock:
            tokens, last = self._buckets.get(key, (self.burst, now))
            tokens = min(self.burst, tokens + max(0.0, now - last) * self.rate)
            if tokens >= 1.0:
                self._buckets[key] = (tokens - 1.0, now)
                if len(self._buckets) > 4096:
                    cutoff = now - 300.0
                    self._buckets = {k: v for k, v in self._buckets.items() if v[1] >= cutoff}
                return True
            self._buckets[key] = (tokens, now)
            return False


class AgentHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    tls_context = None
    handshake_timeout = 5.0

    def __init__(self, server_address, handler, max_connections=32):
        self._slots = threading.BoundedSemaphore(max(1, int(max_connections)))
        super().__init__(server_address, handler)

    def process_request(self, request, client_address):
        if not self._slots.acquire(blocking=False):
            # Under TLS, do not answer in plaintext; just drop the connection.
            if self.tls_context is None:
                try:
                    request.sendall(
                        b"HTTP/1.1 503 Service Unavailable\r\n"
                        b"Content-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                except OSError:
                    pass
            try:
                self.close_request(request)
            except OSError:
                pass
            return
        if self.tls_context is not None:
            # Wrap without handshaking here: the accept loop must never block
            # on a slow or silent TLS client.  Handshake happens per-connection
            # in process_request_thread with a bounded timeout.
            try:
                request = self.tls_context.wrap_socket(
                    request, server_side=True, do_handshake_on_connect=False
                )
            except Exception:
                self._slots.release()
                try:
                    self.close_request(request)
                except OSError:
                    pass
                return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._slots.release()
            try:
                self.close_request(request)
            except OSError:
                pass
            raise

    def process_request_thread(self, request, client_address):
        try:
            if self.tls_context is not None:
                try:
                    request.settimeout(self.handshake_timeout)
                    request.do_handshake()
                except (OSError, ValueError):
                    return
            try:
                self.finish_request(request, client_address)
            except Exception:
                self.handle_error(request, client_address)
        finally:
            self.shutdown_request(request)

    def shutdown_request(self, request):
        try:
            super().shutdown_request(request)
        finally:
            self._slots.release()

    def handle_error(self, request, client_address):
        LOG.debug("connection error from %s", client_address[0], exc_info=True)


class AgentServer:
    def __init__(self, agent, config, auth):
        self.agent = agent
        self.config = config
        self.auth = auth
        validate_security(config)

        self.bind = str(config.get("bind") or "127.0.0.1")
        self.port = int(config.get("port", 9400))
        self.read_timeout = float(config.get("http_read_timeout", 15.0))
        self.ws_idle_timeout = float(config.get("ws_idle_timeout", 60.0))
        self.ws_max_duration = float(config.get("ws_max_duration", 3600.0))
        self.max_connection_seconds = float(config.get("max_connection_seconds", 3600.0))
        self.ws_max_frame_bytes = int(config.get("ws_max_frame_bytes", 1024 * 1024))
        self.ws_send_queue_max = int(config.get("ws_send_queue_max", 256))
        self.ws_send_queue_max_bytes = int(config.get("ws_send_queue_max_bytes", 1024 * 1024))
        self.http_max_body = int(config.get("http_max_body", MAX_BODY))
        self.max_ws_clients = int(config.get("max_ws_clients", 8))
        self.max_connections = int(config.get("max_connections", 32))
        self.secrets = tuple(
            str(s) for s in (config.get("token"), config.get("ftp_password")) if s
        )

        self.rate_limiter = RateLimiter(
            config.get("rate_limit_per_second", 20.0),
            config.get("rate_limit_burst", 60.0),
        )
        self.ws_limiter = RateLimiter(
            config.get("ws_rate_limit_per_second", 50.0),
            config.get("ws_rate_limit_burst", 100.0),
        )

        self.clients = set()
        self._clients_lock = threading.Lock()
        self._client_seq = 0
        self.tls_handshake_timeout = float(config.get("tls_handshake_timeout", 5.0))

        server_cls = AgentHTTPServer
        if ":" in self.bind:
            server_cls = type(
                "AgentHTTPServerV6",
                (AgentHTTPServer,),
                {"address_family": socket.AF_INET6},
            )
        self._tls_context = (
            build_ssl_context(config)
            if parse_bool("tls_enabled", config.get("tls_enabled", False))
            else None
        )
        self._httpd = server_cls(
            (self.bind, self.port),
            _make_handler(self),
            max_connections=self.max_connections,
        )
        self._httpd.tls_context = self._tls_context
        self._httpd.handshake_timeout = self.tls_handshake_timeout
        self._thread = None

    @property
    def address(self):
        return self._httpd.server_address

    @property
    def bound_port(self):
        return self._httpd.server_address[1]

    # -- lifecycle ---------------------------------------------------------
    def start(self):
        self._thread = threading.Thread(
            target=self._httpd.serve_forever,
            kwargs={"poll_interval": 0.2},
            name="http",
            daemon=True,
        )
        self._thread.start()
        LOG.info(
            "agent listening on %s:%s%s",
            self.bind,
            self.bound_port,
            " (TLS)" if self._tls_context is not None else "",
        )

    def stop(self):
        if self._thread is not None and self._thread.is_alive():
            try:
                self._httpd.shutdown()
            except Exception:
                pass
            self._thread.join(timeout=2.0)
        try:
            self._httpd.server_close()
        except Exception:
            pass
        with self._clients_lock:
            for ws in list(self.clients):
                ws.close()
            self.clients.clear()

    def next_client_id(self, prefix):
        with self._clients_lock:
            self._client_seq += 1
            return "%s:%d" % (prefix, self._client_seq)

    # -- websocket fan-out -------------------------------------------------
    def has_capacity(self):
        with self._clients_lock:
            return len(self.clients) < self.max_ws_clients

    def add_client(self, ws):
        with self._clients_lock:
            if len(self.clients) >= self.max_ws_clients:
                return False
            self.clients.add(ws)
            return True

    def remove_client(self, ws):
        with self._clients_lock:
            self.clients.discard(ws)

    def broadcast(self, message):
        if not isinstance(message, str):
            message = json.dumps(message, ensure_ascii=False)
        with self._clients_lock:
            targets = list(self.clients)
        for ws in targets:
            if not ws.closed:
                ws.send_text(message)


def _call_dispatch(agent, cmd, args, client_id):
    """Pass the server-assigned client identity when the agent supports it."""
    dispatch = agent.dispatch
    try:
        params = inspect.signature(dispatch).parameters
        accepts = "client_id" in params or any(
            p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()
        )
    except (TypeError, ValueError):
        accepts = False
    if accepts:
        return dispatch(cmd, args, client_id=client_id)
    return dispatch(cmd, args)


def _release_client(agent, client_id):
    release = getattr(agent, "release_client", None)
    if callable(release):
        try:
            release(client_id)
        except Exception:
            LOG.exception("client release failed")


def _make_handler(agent_server):
    class Handler(BaseHTTPRequestHandler):
        server_version = "SeeleLinkAgent/0.1"
        protocol_version = "HTTP/1.1"

        # -- lifecycle -----------------------------------------------------
        def setup(self):
            try:
                self.request.settimeout(agent_server.read_timeout)
            except OSError:
                pass
            super().setup()
            self._conn_started = time.monotonic()

        # keep the journal clean, structured logging happens in the agent
        def log_message(self, fmt, *args):
            try:
                message = fmt % args
            except Exception:
                message = str(fmt)
            message = sanitize_log_line(message, agent_server.secrets)
            LOG.debug("%s - %s", self.client_address[0], message)

        # -- helpers -------------------------------------------------------
        def _client_ip(self):
            return self.client_address[0]

        def _authorised(self, query=None):
            return agent_server.auth.check(self.headers, self._client_ip(), query)

        def _prepare(self, query):
            if time.monotonic() - self._conn_started > agent_server.max_connection_seconds:
                self.close_connection = True
                self._send_json({"ok": False, "error": "connection duration exceeded"}, 408)
                return False
            if not agent_server.rate_limiter.allow(self._client_ip()):
                self._send_json(
                    {"ok": False, "error": "rate limit exceeded"},
                    429,
                    {"Retry-After": "1"},
                )
                return False
            if "token" in query:
                self._send_json(
                    {"ok": False, "error": "query token is not allowed; use Authorization header"},
                    400,
                )
                return False
            return True

        def _send_json(self, payload, code=200, extra_headers=None):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            try:
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                for key, value in (extra_headers or {}).items():
                    self.send_header(key, value)
                self.end_headers()
                self.wfile.write(body)
            except OSError:
                self.close_connection = True

        def _read_json(self):
            if self.headers.get("Transfer-Encoding"):
                raise _BodyError("chunked request bodies are not supported", 400)
            raw_length = self.headers.get("Content-Length")
            try:
                length = int(raw_length or 0)
            except (TypeError, ValueError):
                raise _BodyError("invalid Content-Length", 400)
            if length < 0:
                raise _BodyError("invalid Content-Length", 400)
            if length == 0:
                return {}
            if length > agent_server.http_max_body:
                raise _BodyError("body too large", 413)
            chunks = bytearray()
            remaining = length
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 65536))
                if not chunk:
                    raise _BodyError("incomplete body", 400)
                chunks.extend(chunk)
                remaining -= len(chunk)
            try:
                return json.loads(bytes(chunks).decode("utf-8"))
            except Exception:
                raise _BodyError("invalid json", 400)

        # -- routing -------------------------------------------------------
        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            query = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
            if not self._prepare(query):
                return
            if parsed.path == "/ws":
                return self._handle_ws(query)
            if parsed.path in ("/api/status", "/api/caps", "/"):
                if not self._authorised(query):
                    return self._send_json({"ok": False, "error": "unauthorized"}, 401)
                if parsed.path == "/api/caps":
                    return self._send_json({"ok": True, "result": agent_server.agent.capabilities()})
                return self._send_json({"ok": True, "result": agent_server.agent.status()})
            if parsed.path == "/api/ping":
                return self._send_json({"ok": True, "result": "pong"})
            return self._send_json({"ok": False, "error": "not found"}, 404)

        def do_POST(self):
            parsed = urllib.parse.urlparse(self.path)
            query = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
            if not self._prepare(query):
                return
            if not self._authorised(query):
                return self._send_json({"ok": False, "error": "unauthorized"}, 401)
            if parsed.path != "/api/command":
                return self._send_json({"ok": False, "error": "not found"}, 404)
            try:
                body = self._read_json()
            except _BodyError as exc:
                if exc.status == 413:
                    self.close_connection = True
                return self._send_json({"ok": False, "error": str(exc)}, exc.status)
            except Exception:
                LOG.debug("request body read failed", exc_info=True)
                return self._send_json({"ok": False, "error": "bad request"}, 400)
            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "bad request"}, 400)
            cmd = body.get("cmd") or ""
            args = body.get("args") or {}
            try:
                result = _call_dispatch(
                    agent_server.agent, cmd, args, "http:%s" % self._client_ip()
                )
            except Exception:
                LOG.exception("command dispatch failed")
                return self._send_json({"ok": False, "error": "internal error"}, 500)
            if not isinstance(result, dict):
                result = {"ok": True, "result": result}
            return self._send_json(result)

        # -- websocket -----------------------------------------------------
        def _handle_ws(self, query):
            if not self._authorised(query):
                return self._send_json({"ok": False, "error": "unauthorized"}, 401)
            if self.headers.get("Upgrade", "").lower() != "websocket":
                return self._send_json({"ok": False, "error": "websocket upgrade required"}, 400)
            if not WebSocket.handshake(self.connection, self.headers):
                return self._send_json({"ok": False, "error": "bad handshake"}, 400)

            ws = WebSocket(
                self.connection,
                max_frame_size=agent_server.ws_max_frame_bytes,
                max_queue_messages=agent_server.ws_send_queue_max,
                max_queue_bytes=agent_server.ws_send_queue_max_bytes,
            )
            if not agent_server.has_capacity():
                ws.close(1013, "too many websocket clients")
                return
            # P2-MED-01: enqueue hello before joining the broadcast set. The
            # per-client queue preserves order, so serial:data can never be
            # delivered ahead of hello.
            ws.send_text(json.dumps({"type": "hello", "result": agent_server.agent.status()}))
            if not agent_server.add_client(ws):
                ws.close(1013, "too many websocket clients")
                return
            client_id = agent_server.next_client_id("ws:%s" % self._client_ip())
            LOG.info("websocket client connected: %s", self._client_ip())
            deadline = time.monotonic() + agent_server.ws_max_duration
            try:
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        ws.close(1001, "session duration limit")
                        break
                    try:
                        self.connection.settimeout(
                            max(0.05, min(agent_server.ws_idle_timeout, remaining))
                        )
                    except OSError:
                        break
                    try:
                        frame = ws.recv()
                    except socket.timeout:
                        ws.close(1001, "idle timeout")
                        break
                    except OSError:
                        break
                    if frame is None:
                        break
                    opcode, payload = frame
                    if opcode == OP_CLOSE:
                        break
                    if opcode == OP_PING:
                        ws.send(payload, OP_PONG)
                        continue
                    if opcode == OP_PONG:
                        continue
                    if opcode == OP_TEXT:
                        if not agent_server.ws_limiter.allow(self._client_ip()):
                            ws.send_text(json.dumps({"ok": False, "error": "rate limit exceeded"}))
                            ws.close(1008, "rate limit exceeded")
                            break
                        try:
                            msg = json.loads(payload.decode("utf-8"))
                        except Exception:
                            ws.send_text(json.dumps({"ok": False, "error": "bad json"}))
                            continue
                        if not isinstance(msg, dict):
                            ws.send_text(json.dumps({"ok": False, "error": "bad json"}))
                            continue
                        cmd = msg.get("cmd") or ""
                        args = msg.get("args") or {}
                        try:
                            reply = _call_dispatch(
                                agent_server.agent, cmd, args, client_id
                            )
                        except Exception:
                            LOG.exception("command dispatch failed")
                            reply = {"ok": False, "error": "internal error"}
                        if not isinstance(reply, dict):
                            reply = {"ok": True, "result": reply}
                        reply.setdefault("id", msg.get("id"))
                        ws.send_text(json.dumps(reply, ensure_ascii=False))
                    else:
                        agent_server.agent.on_binary(ws, payload)
            finally:
                agent_server.remove_client(ws)
                ws.close()
                _release_client(agent_server.agent, client_id)
                LOG.info("websocket client disconnected: %s", self._client_ip())

    return Handler
