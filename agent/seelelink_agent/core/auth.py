"""Token authentication for the agent HTTP API.

A single shared secret is enough for a LAN control plane.  When no token is
configured the agent only accepts connections from loopback, mirroring the
desktop app's Control API behaviour.
"""

import ipaddress

LOOPBACK = {"127.0.0.1", "::1", "localhost"}


class Auth:
    def __init__(self, token="", allow_remote_without_token=False):
        self.token = (token or "").strip()
        self.allow_remote_without_token = allow_remote_without_token

    def check(self, headers, query, client_ip=None):
        if self.token:
            auth = headers.get("Authorization", "")
            if auth.startswith("Bearer ") and auth[7:].strip() == self.token:
                return True
            token = (query or {}).get("token")
            if isinstance(token, list):
                token = token[0] if token else None
            if token == self.token:
                return True
            return False

        # no token configured
        if self.allow_remote_without_token or client_ip is None:
            return True
        return _is_loopback(client_ip)


def _is_loopback(ip):
    try:
        addr = ipaddress.ip_address(ip)
        return addr.is_loopback
    except ValueError:
        return False