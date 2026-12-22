"""Startup security policy for the device agent.

The agent used to default to binding ``0.0.0.0`` with authentication disabled
when no token was configured.  These checks make the safe configuration the
default and refuse ambiguous combinations at startup instead of silently
exposing the control plane on the LAN.

Policy summary
--------------
* No token + non-loopback bind is refused unless
  ``allow_remote_without_token`` is explicitly set to true.
* Loopback binds may use plaintext HTTP/WS.
* Non-loopback plaintext requires the explicit ``allow_insecure_plaintext``
  opt-in *and* a tailnet bind address (100.64.0.0/10 or the Tailscale ULA
  prefix).  Inside a tailnet WireGuard + ACLs provide transport encryption.
* Any other non-loopback bind (including 0.0.0.0 and LAN addresses) requires
  TLS (``tls_enabled`` + cert/key), or a loopback bind behind an SSH/VPN
  tunnel.
* The agent refuses to run as root unless ``allow_root`` is explicitly set.
"""

import ipaddress
import os
import ssl

TAILNET_V4 = ipaddress.ip_network("100.64.0.0/10")
TAILNET_V6 = ipaddress.ip_network("fd7a:115c:a1e0::/48")


class ConfigError(ValueError):
    """Raised when the configuration violates the startup security policy."""


def parse_bool(key, value):
    """Strict boolean parsing: accept bool or explicit "true"/"false" strings."""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        normalised = value.strip().lower()
        if normalised == "true":
            return True
        if normalised == "false":
            return False
    raise ConfigError(
        "invalid boolean value for %s: expected true/false, got %r" % (key, value)
    )


def _normalise_host(host):
    return str(host or "").strip().strip("[]").lower()


def is_loopback_host(host):
    if not host:
        return False
    value = _normalise_host(host)
    if value == "localhost":
        return True
    try:
        return ipaddress.ip_address(value).is_loopback
    except ValueError:
        return False


def is_tailnet_host(host):
    if not host:
        return False
    value = _normalise_host(host)
    try:
        addr = ipaddress.ip_address(value)
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    if addr.version == 4:
        return addr in TAILNET_V4
    return addr in TAILNET_V6


def validate_plaintext_bind(bind, config, service="service"):
    """Allow plaintext only on loopback or an explicitly opted-in tailnet bind."""
    if is_loopback_host(bind):
        return
    allow_plaintext = parse_bool(
        "allow_insecure_plaintext", config.get("allow_insecure_plaintext", False)
    )
    if not allow_plaintext:
        raise ConfigError(
            "refusing plaintext %s on non-loopback bind %s: bind 127.0.0.1 "
            "behind SSH/VPN, or enable TLS; for a tailnet bind set "
            "allow_insecure_plaintext=true explicitly" % (service, bind)
        )
    if not is_tailnet_host(bind):
        raise ConfigError(
            "plaintext %s is only allowed on a tailnet address "
            "(100.64.0.0/10 or fd7a:115c:a1e0::/48) or loopback, got %s" % (service, bind)
        )


def validate_security(config):
    """Validate the bind/auth/transport combination or raise ConfigError."""
    bind = str(config.get("bind") or "127.0.0.1").strip()
    token = str(config.get("token") or "").strip()
    allow_remote = parse_bool(
        "allow_remote_without_token", config.get("allow_remote_without_token", False)
    )
    tls_enabled = parse_bool("tls_enabled", config.get("tls_enabled", False))
    allow_plaintext = parse_bool(
        "allow_insecure_plaintext", config.get("allow_insecure_plaintext", False)
    )
    loopback = is_loopback_host(bind)

    if not token and not allow_remote and not loopback:
        raise ConfigError(
            "refusing to bind %s without a token: configure a token or bind 127.0.0.1 "
            "(allow_remote_without_token defaults to false)" % bind
        )

    if tls_enabled:
        cert = config.get("tls_cert")
        key = config.get("tls_key")
        if not cert or not key:
            raise ConfigError("tls_enabled requires tls_cert and tls_key")
        if not os.path.isfile(str(cert)):
            raise ConfigError("tls_cert file not found: %s" % cert)
        if not os.path.isfile(str(key)):
            raise ConfigError("tls_key file not found: %s" % key)
        ca = config.get("tls_client_ca")
        if ca and not os.path.isfile(str(ca)):
            raise ConfigError("tls_client_ca file not found: %s" % ca)
        return

    if loopback:
        return

    if not allow_plaintext:
        raise ConfigError(
            "refusing plaintext HTTP/WS on non-loopback bind %s: enable TLS "
            "(tls_enabled) or bind 127.0.0.1 behind an SSH/VPN tunnel; for a "
            "tailnet bind set allow_insecure_plaintext=true explicitly" % bind
        )

    if not is_tailnet_host(bind):
        raise ConfigError(
            "plaintext HTTP/WS is only allowed on a tailnet address "
            "(100.64.0.0/10 or fd7a:115c:a1e0::/48) or loopback, got %s; "
            "use TLS or an SSH/VPN tunnel" % bind
        )


def ensure_not_root(config):
    """Refuse to run the agent as root unless explicitly overridden."""
    geteuid = getattr(os, "geteuid", None)
    if geteuid is None:
        return
    allow_root = parse_bool("allow_root", config.get("allow_root", False))
    if geteuid() == 0 and not allow_root:
        raise ConfigError(
            "refusing to run as root: run as the dedicated unprivileged user "
            "(see systemd unit / install.sh) or explicitly set allow_root=true"
        )


def build_ssl_context(config):
    """Build a server-side TLS context from the config."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    try:
        context.minimum_version = ssl.TLSVersion.TLSv1_2
    except AttributeError:  # pragma: no cover - older Python
        pass
    context.load_cert_chain(certfile=str(config["tls_cert"]), keyfile=str(config["tls_key"]))
    ca = config.get("tls_client_ca")
    if ca:
        context.load_verify_locations(cafile=str(ca))
        context.verify_mode = ssl.CERT_REQUIRED
    return context
