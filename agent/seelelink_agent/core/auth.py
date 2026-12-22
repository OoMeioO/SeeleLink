"""Token authentication for the agent HTTP API.

A single shared secret is enough for a LAN/tailnet control plane.  The token
must be sent in the ``Authorization: Bearer <token>`` header; query-string
tokens are rejected because they leak into URLs, proxies and logs.

When no token is configured the agent only accepts connections from loopback
unless ``allow_remote_without_token`` was explicitly enabled.
"""

import hmac
import ipaddress

from .security import parse_bool

LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def _get_header(headers, name):
    if headers is None:
        return ""
    getter = getattr(headers, "get", None)
    if getter is not None:
        value = getter(name)
        if value is not None:
            return value
    target = name.lower()
    try:
        items = headers.items()
    except AttributeError:
        return ""
    for key, value in items:
        if str(key).lower() == target:
            return value
    return ""


class Auth:
    def __init__(self, token="", allow_remote_without_token=False):
        self.token = (token or "").strip()
        self.allow_remote_without_token = parse_bool(
            "allow_remote_without_token", allow_remote_without_token
        )

    def check(self, headers, client_ip=None, query=None):
        # Query-string tokens are never accepted, even alongside a valid header.
        if query and "token" in query:
            return False
        if self.token:
            auth = _get_header(headers, "Authorization") or ""
            if not auth.startswith("Bearer "):
                return False
            presented = auth[7:].strip()
            if not presented:
                return False
            return hmac.compare_digest(presented, self.token)
        if self.allow_remote_without_token:
            return True
        if client_ip is None:
            return False
        return _is_loopback(client_ip)


def _is_loopback(ip):
    try:
        addr = ipaddress.ip_address(ip)
        return addr.is_loopback
    except (ValueError, TypeError):
        return False
