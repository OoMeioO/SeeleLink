"""WebSocket outbound queue tests (P2-MED-01 / P2-MED-03)."""

import os
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from seelelink_agent.core.ws import WebSocket  # noqa: E402


class BlockingSock:
    def __init__(self):
        self.sent = []
        self.entered = threading.Event()
        self.release = threading.Event()
        self.shutdown_called = False
        self.closed = False
        self.block = True

    def sendall(self, data):
        if self.block:
            self.entered.set()
            self.release.wait(timeout=2.0)
        self.sent.append(data)

    def shutdown(self, how):
        self.shutdown_called = True
        self.release.set()

    def close(self):
        self.closed = True

    def recv(self, n):
        return b""


class FakeSock:
    def __init__(self):
        self.sent = []
        self.shutdown_called = False
        self.closed = False

    def sendall(self, data):
        self.sent.append(data)

    def shutdown(self, how):
        self.shutdown_called = True

    def close(self):
        self.closed = True

    def recv(self, n):
        return b""


def decode_text_frame(frame):
    # Unmasked server frame with length < 126 for these tests.
    length = frame[1] & 0x7F
    return frame[2:2 + length].decode("utf-8")


class WebSocketQueueTests(unittest.TestCase):
    def test_frames_preserve_order(self):
        sock = FakeSock()
        ws = WebSocket(sock, max_queue_messages=8, max_queue_bytes=4096)
        self.assertTrue(ws.send_text("hello"))
        self.assertTrue(ws.send_text("data"))
        deadline = time.monotonic() + 2.0
        while len(sock.sent) < 2 and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual(len(sock.sent), 2)
        self.assertEqual(decode_text_frame(sock.sent[0]), "hello")
        self.assertEqual(decode_text_frame(sock.sent[1]), "data")
        ws.close()

    def test_bounded_queue_drops_slow_client_without_blocking_producer(self):
        sock = BlockingSock()
        ws = WebSocket(sock, max_queue_messages=2, max_queue_bytes=1024 * 1024)
        self.assertTrue(ws.send_text("first"))
        self.assertTrue(sock.entered.wait(timeout=1.0))
        # Sender thread is blocked in sendall; queue holds 2 more frames.
        self.assertTrue(ws.send_text("two"))
        self.assertTrue(ws.send_text("three"))
        started = time.monotonic()
        self.assertFalse(ws.send_text("overflow"))
        elapsed = time.monotonic() - started
        self.assertLess(elapsed, 0.5, "slow client blocked the producer")
        self.assertTrue(ws.closed)
        self.assertTrue(sock.shutdown_called)
        sock.release.set()
        deadline = time.monotonic() + 2.0
        while not ws._closed_event.is_set() and time.monotonic() < deadline:
            time.sleep(0.01)
        ws.close()
        self.assertTrue(sock.closed)

    def test_byte_limit_drops_slow_client(self):
        sock = BlockingSock()
        ws = WebSocket(sock, max_queue_messages=100, max_queue_bytes=64)
        self.assertTrue(ws.send_text("first"))
        self.assertTrue(sock.entered.wait(timeout=1.0))
        started = time.monotonic()
        self.assertFalse(ws.send_text("X" * 200))
        self.assertLess(time.monotonic() - started, 0.5)
        self.assertTrue(ws.closed)
        self.assertTrue(sock.shutdown_called)
        sock.release.set()
        ws.close()

    def test_sender_error_force_shuts_down_socket(self):
        # P2-R2-LOW-01: a sendall OSError must close the underlying socket.
        class FailingSock(FakeSock):
            def sendall(self, data):
                raise OSError("broken pipe")

        sock = FailingSock()
        ws = WebSocket(sock, max_queue_messages=8, max_queue_bytes=4096)
        self.assertTrue(ws.send_text("hello"))
        self.assertTrue(ws._closed_event.wait(timeout=2.0))
        self.assertTrue(ws.closed)
        self.assertTrue(sock.shutdown_called)
        self.assertTrue(sock.closed)
        self.assertTrue(ws._socket_closed)
        ws.close()


if __name__ == "__main__":
    unittest.main()
