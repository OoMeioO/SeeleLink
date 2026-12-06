"""Minimal RFC6455 WebSocket server side implementation.

Only what the agent needs: handshake, text/binary frames, ping/pong and
close.  No extensions, no fragmentation reassembly beyond what browsers and
the SeeleLink client send (single-frame messages).
"""

import base64
import hashlib
import socket
import struct
import threading

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

OP_CONT = 0x0
OP_TEXT = 0x1
OP_BINARY = 0x2
OP_CLOSE = 0x8
OP_PING = 0x9
OP_PONG = 0xA


def accept_key(key):
    digest = hashlib.sha1((key + GUID).encode("ascii")).digest()
    return base64.b64encode(digest).decode("ascii")


class WebSocket:
    def __init__(self, sock):
        self.sock = sock
        self._send_lock = threading.Lock()
        self.closed = False

    # -- handshake ---------------------------------------------------------
    @staticmethod
    def handshake(sock, headers):
        key = headers.get("Sec-WebSocket-Key")
        if not key:
            return False
        response = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Accept: %s\r\n\r\n" % accept_key(key)
        )
        sock.sendall(response.encode("ascii"))
        return True

    # -- receive -----------------------------------------------------------
    def _recv_exact(self, n):
        buf = bytearray()
        while len(buf) < n:
            chunk = self.sock.recv(n - len(buf))
            if not chunk:
                return None
            buf += chunk
        return bytes(buf)

    def recv(self):
        """Return (opcode, payload) or None when the peer is gone."""
        if self.closed:
            return None
        header = self._recv_exact(2)
        if header is None:
            return None
        b1, b2 = header[0], header[1]
        opcode = b1 & 0x0F
        masked = bool(b2 & 0x80)
        length = b2 & 0x7F
        if length == 126:
            ext = self._recv_exact(2)
            if ext is None:
                return None
            length = struct.unpack(">H", ext)[0]
        elif length == 127:
            ext = self._recv_exact(8)
            if ext is None:
                return None
            length = struct.unpack(">Q", ext)[0]

        mask = self._recv_exact(4) if masked else b"\x00\x00\x00\x00"
        if mask is None:
            return None
        payload = self._recv_exact(length) if length else b""
        if payload is None:
            return None
        if masked and payload:
            payload = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        return opcode, payload

    # -- send --------------------------------------------------------------
    def _frame(self, payload, opcode):
        header = bytearray([0x80 | opcode])
        length = len(payload)
        if length < 126:
            header.append(length)
        elif length < 65536:
            header.append(126)
            header += struct.pack(">H", length)
        else:
            header.append(127)
            header += struct.pack(">Q", length)
        return bytes(header) + payload

    def send(self, data, opcode=OP_TEXT):
        if isinstance(data, str):
            data = data.encode("utf-8")
        if self.closed:
            return
        with self._send_lock:
            try:
                self.sock.sendall(self._frame(data, opcode))
            except OSError:
                self.closed = True

    def send_text(self, text):
        self.send(text, OP_TEXT)

    def send_binary(self, data):
        self.send(data, OP_BINARY)

    def close(self):
        if self.closed:
            return
        try:
            self.sock.sendall(self._frame(b"", OP_CLOSE))
        except OSError:
            pass
        self.closed = True
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass