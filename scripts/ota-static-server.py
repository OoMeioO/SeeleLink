#!/usr/bin/env python3
"""Read-only static HTTP server for SeeleLink OTA assets (Python 3.6+).

Serves files from the directory containing this script on 0.0.0.0:<port>
(default 8088). GET/HEAD only; directory listings are disabled; no auth, no
uploads. Intended to be run by an ordinary user (no root) on 106/177.
"""
import http.server
import os
import socketserver
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    def list_directory(self, path):
        self.send_error(404, "Not found")
        return None

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stdout.write("%s %s\n" % (self.address_string(), fmt % args))
        sys.stdout.flush()


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8088
    os.chdir(ROOT)
    with Server(("0.0.0.0", port), Handler) as httpd:
        sys.stdout.write("serving %s on 0.0.0.0:%d\n" % (ROOT, port))
        sys.stdout.flush()
        httpd.serve_forever()


if __name__ == "__main__":
    main()
