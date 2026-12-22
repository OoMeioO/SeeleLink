"""Redaction helpers so tokens never end up in logs, URLs or error bodies."""

import logging
import re

REDACTED = "***"

_QUERY_SECRET_RE = re.compile(
    r"(?i)([?&](?:token|access_token|auth|password|secret|key)=)[^&\s\"']*"
)
_AUTH_HEADER_RE = re.compile(
    r"(?i)(authorization\s*[:=]\s*(?:bearer\s+)?)[^\s\"',]+"
)
_ANY_QUERY_RE = re.compile(r"\?[^\s\"']*")


def redact_text(text, secrets=()):
    """Replace known secrets and token-like query/header values in *text*."""
    if not isinstance(text, str):
        text = str(text)
    for secret in secrets or ():
        if secret:
            text = text.replace(str(secret), REDACTED)
    text = _QUERY_SECRET_RE.sub(lambda m: m.group(1) + REDACTED, text)
    text = _AUTH_HEADER_RE.sub(lambda m: m.group(1) + REDACTED, text)
    return text


def sanitize_log_line(text, secrets=()):
    """Redact secrets and drop query strings from a log message/request line."""
    if not isinstance(text, str):
        text = str(text)
    for secret in secrets or ():
        if secret:
            text = text.replace(str(secret), REDACTED)
    text = _ANY_QUERY_RE.sub("?[redacted]", text)
    text = _AUTH_HEADER_RE.sub(lambda m: m.group(1) + REDACTED, text)
    return text


class RedactFilter(logging.Filter):
    """Logging filter that strips secrets from every record."""

    def __init__(self, secrets=()):
        super().__init__()
        self.secrets = tuple(str(s) for s in (secrets or ()) if s)

    def filter(self, record):
        try:
            message = record.getMessage()
        except Exception:  # pragma: no cover - defensive
            return True
        cleaned = redact_text(message, self.secrets)
        if cleaned != message:
            record.msg = cleaned
            record.args = ()
        return True
