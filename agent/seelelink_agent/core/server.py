"""HTTP + WebSocket front-end for the agent.

Endpoints
---------
GET  /api/status           device status and capability map
GET  /api/caps             capability map only
POST /api/command          {"cmd": "device:display:image", "args": {...}}
GET  /ws                   WebSocket: commands in, events out

All commands use the same ``device:<namespace>:<action>`` shape as the
desktop Control API so the PC side can reuse its dispatcher.
"""

import json
import logging
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .ws import WebSocket, OP_CLOSE, OP_PING, OP_PONG, OP_TEXT

LOG = logging.getLogger("seelelink_agent.server")

MAX_BODY = 32 * 1024 * 1024  # image uploads over HTTP


class AgentServer:
    def __init__(self, agent, config, auth):
        self.agent = agent
        self.config = config
        self.auth = auth
        self.clients = set()
        self._clients_lock = threading.Lock()
        self._httpd = ThreadingHTTPServer(
            (config.get("bind", "0.0.0.0"), int(config.get("port", 9400))),
            _make_handler(self),
        )
        self._httpd.daemon_threads = True
        self._thread = None

    # -- lifecycle ---------------------------------------------------------
    def start(self):
        self._thread = threading.Thread(target=self._httpd.serve_forever, name="http", daemon=True)
        self._thread.start()
        LOG.info("agent listening on %s:%s", self.config.get("bind"), self.config.get("port"))

    def stop(self):
        try:
            self._httpd.shutdown()
        except Exception:
            pass
        with self._clients_lock:
            for ws in list(self.clients):
                ws.close()
            self.clients.clear()

    # -- websocket fan-out -------------------------------------------------
    def add_client(self, ws):
        with self._clients_lock:
            self.clients.add(ws)

    def remove_client(self, ws):
        with self._clients_lock:
            self.clients.discard(ws)

    def broadcast(self, message):
        if not isinstance(message, str):
            message = json.dumps(message, ensure_ascii=False)
        with self._clients_lock:
            targets = list(self.clients)
        for ws in targets:
            ws.send_text(message)


def _make_handler(agent_server):
    class Handler(BaseHTTPRequestHandler):
        server_version = "SeeleLinkAgent/0.1"
        protocol_version = "HTTP/1.1"

        # keep the journal clean, structured logging happens in the agent
        def log_message(self, fmt, *args):
            LOG.debug("%s - %s", self.client_address[0], fmt % args)

        # -- helpers -------------------------------------------------------
        def _client_ip(self):
            return self.client_address[0]

        def _authorised(self, query):
            return agent_server.auth.check(self.headers, query, self._client_ip())

        def _send_json(self, payload, code=200):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self):
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            if length > MAX_BODY:
                raise ValueError("body too large")
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8"))

        # -- routing -------------------------------------------------------
        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            query = urllib.parse.parse_qs(parsed.query)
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
            query = urllib.parse.parse_qs(parsed.query)
            if not self._authorised(query):
                return self._send_json({"ok": False, "error": "unauthorized"}, 401)
            if parsed.path != "/api/command":
                return self._send_json({"ok": False, "error": "not found"}, 404)
            try:
                body = self._read_json()
            except Exception as exc:
                return self._send_json({"ok": False, "error": "bad request: %s" % exc}, 400)
            cmd = body.get("cmd") or ""
            args = body.get("args") or {}
            result = agent_server.agent.dispatch(cmd, args)
            return self._send_json(result)

        # -- websocket -----------------------------------------------------
        def _handle_ws(self, query):
            if not self._authorised(query):
                return self._send_json({"ok": False, "error": "unauthorized"}, 401)
            if self.headers.get("Upgrade", "").lower() != "websocket":
                return self._send_json({"ok": False, "error": "websocket upgrade required"}, 400)
            if not WebSocket.handshake(self.connection, self.headers):
                return self._send_json({"ok": False, "error": "bad handshake"}, 400)

            ws = WebSocket(self.connection)
            agent_server.add_client(ws)
            LOG.info("websocket client connected: %s", self._client_ip())
            try:
                ws.send_text(json.dumps({"type": "hello", "result": agent_server.agent.status()}))
                while True:
                    frame = ws.recv()
                    if frame is None:
                        break
                    opcode, payload = frame
                    if opcode == OP_CLOSE:
                        break
                    if opcode == OP_PING:
                        ws.send(payload, OP_PONG)
                        continue
                    if opcode == OP_TEXT:
                        try:
                            msg = json.loads(payload.decode("utf-8"))
                        except Exception:
                            ws.send_text(json.dumps({"ok": False, "error": "bad json"}))
                            continue
                        cmd = msg.get("cmd") or ""
                        args = msg.get("args") or {}
                        reply = agent_server.agent.dispatch(cmd, args)
                        reply.setdefault("id", msg.get("id"))
                        ws.send_text(json.dumps(reply, ensure_ascii=False))
                    else:
                        agent_server.agent.on_binary(ws, payload)
            finally:
                agent_server.remove_client(ws)
                ws.close()
                LOG.info("websocket client disconnected: %s", self._client_ip())

    return Handler