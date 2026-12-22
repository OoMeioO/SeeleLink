"""Backend base class and registry.

A backend owns one capability namespace (display, usb, serial, ftp, ...).
Backends are discovered at start-up by calling ``detect()``; a backend that
cannot work on this machine is simply never instantiated, so the advertised
capability list always matches reality.
"""

import logging

LOG = logging.getLogger("seelelink_agent.registry")


class Backend:
    """Base class for all capability backends."""

    #: namespace used in commands, e.g. "display" -> device:display:image
    namespace = "base"
    #: human readable description shown in the desktop UI
    description = ""

    def __init__(self, config):
        self.config = config

    def publish(self, message):
        """Send an event to connected clients; replaced by the registry."""

    @classmethod
    def detect(cls, config):
        """Return True when this backend can operate on the current machine."""
        return False

    @classmethod
    def probe(cls, config):
        """Return safe capability metadata without constructing the backend."""
        return {}

    def start(self):
        """Called once after the backend is constructed."""

    def stop(self):
        """Called on shutdown."""

    def capabilities(self):
        """Return a JSON serialisable dict describing what is supported."""
        return {}

    def handle(self, action, args, client_id=None):
        """Handle ``device:<namespace>:<action>``.  Return a result dict."""
        raise NotImplementedError(action)

    def release_client(self, client_id):
        """Release any per-client resources (e.g. serial references) on disconnect."""


class Registry:
    def __init__(self, config, backend_classes, publisher=None, start_backends=True):
        self.config = config
        self.publisher = publisher
        self.backends = {}
        self._probed = {}
        self._started = []
        for cls in backend_classes:
            try:
                if not cls.detect(config):
                    LOG.info("backend %s not available on this device", cls.__name__)
                    continue
                if not start_backends:
                    # Diagnostic probe mode: never instantiate backends (their
                    # constructors may touch hardware, e.g. switch USB role).
                    caps = cls.probe(config)
                    self._probed[cls.namespace] = caps if isinstance(caps, dict) else {}
                    LOG.info("backend %s detected (probe mode)", cls.namespace)
                    continue
                backend = cls(config)
                if publisher is not None:
                    backend.publish = publisher
                backend.start()
                self._started.append(backend)
                self.backends[cls.namespace] = backend
                LOG.info("backend %s ready (%s)", cls.namespace, cls.__name__)
            except Exception as exc:  # pragma: no cover - defensive
                LOG.warning("backend %s failed to start: %s", cls.__name__, exc)

    def stop(self):
        for backend in self._started:
            try:
                backend.stop()
            except Exception:
                pass
        self._started = []

    def capabilities(self):
        caps = {}
        for namespace, backend in self.backends.items():
            try:
                caps[namespace] = backend.capabilities()
            except Exception as exc:
                caps[namespace] = {"error": str(exc)}
        for namespace, probed in self._probed.items():
            caps.setdefault(namespace, probed)
        return caps

    def has(self, namespace):
        return namespace in self.backends or namespace in self._probed

    def handle(self, namespace, action, args, client_id=None):
        backend = self.backends.get(namespace)
        if backend is None:
            return {"ok": False, "error": "capability '%s' not available" % namespace}
        try:
            result = backend.handle(action, args or {}, client_id=client_id)
        except Exception as exc:
            LOG.exception("backend %s action %s failed", namespace, action)
            return {"ok": False, "error": str(exc)}
        if result is None:
            result = {"ok": True}
        elif "ok" not in result:
            result = {"ok": True, "result": result}
        return result

    def release_client(self, client_id):
        if client_id is None:
            return
        for backend in list(self.backends.values()):
            try:
                backend.release_client(client_id)
            except Exception:
                LOG.exception("backend %s failed to release client", getattr(backend, "namespace", "?"))