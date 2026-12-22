"""USB gadget backend (configfs).

Turns the machine into a USB device: mass storage (U disk), CDC-ACM serial
and (later) UVC camera.  Only available when the SoC exposes a USB device
controller; on the X3 SDB the dwc3 controller starts in OTG/host mode, so
the backend first has to release the extcon driver and force the
``device`` role before a UDC appears.
"""

import base64
import glob
import logging
import os
import shutil
import signal
import subprocess
import time
import uuid

from ...core.registry import Backend
from ...core.security import parse_bool

LOG = logging.getLogger("seelelink_agent.usb")

GADGET_ROOT = "/sys/kernel/config/usb_gadget"
DWC3_DEV = "/sys/bus/platform/devices/b2000000.dwc3"
EXTCON_UNBIND = "/sys/bus/platform/drivers/extcon-usb-gpio/unbind"

UVC_FUNCTION = "uvc.usb0"
UVC_WIDTH = 640
UVC_HEIGHT = 480

RNDIS_FUNCTION = "rndis.usb0"
ECM_FUNCTION = "ecm.usb0"
# PID/log live under the agent state dir (writable under systemd
# ProtectSystem=strict + ReadWritePaths=/var/lib/seelelink-agent).
DEFAULT_STATE_DIR = "/var/lib/seelelink-agent"
USB_NET_PID_NAME = "seelelink-usbnet.pid"
USB_NET_LOG_NAME = "seelelink-usbnet.log"
USB_NET_LEASES_NAME = "seelelink-usbnet.leases"
# Defaults kept as module constants for callers that inspect them; the
# backend itself resolves paths under the configured state_dir.
USB_NET_PID = os.path.join(DEFAULT_STATE_DIR, USB_NET_PID_NAME)
USB_NET_LOG = os.path.join(DEFAULT_STATE_DIR, USB_NET_LOG_NAME)
USB_NET_LEASES = os.path.join(DEFAULT_STATE_DIR, USB_NET_LEASES_NAME)


def _write(path, value):
    with open(path, "w") as handle:
        handle.write(str(value))


def _read(path, default=""):
    try:
        with open(path) as handle:
            return handle.read().strip()
    except OSError:
        return default


def _write_once(path, value):
    if not os.path.exists(path):
        _write(path, value)


def _mkdir(path):
    if not os.path.isdir(path):
        os.makedirs(path, exist_ok=True)


def _rm(path):
    """Remove a configfs file/symlink/dir, ignoring errors."""
    try:
        if os.path.islink(path) or os.path.isfile(path):
            os.unlink(path)
        elif os.path.isdir(path):
            os.rmdir(path)
    except OSError:
        pass


def _symlink_into(target, link_path):
    """Like ``ln -s target link_path`` but follows the shell's dir semantics.

    If ``link_path`` already exists as a directory (the kernel creates some
    UVC class dirs), the link is created inside it with the target basename.
    """
    if os.path.isdir(link_path) and not os.path.islink(link_path):
        link_path = os.path.join(link_path, os.path.basename(target.rstrip("/")))
    if not os.path.lexists(link_path):
        os.symlink(target, link_path)


class UsbGadgetBackend(Backend):
    namespace = "usb"

    @classmethod
    def detect(cls, config):
        if glob.glob("/sys/class/udc/*"):
            return True
        return os.path.exists(DWC3_DEV)

    @classmethod
    def probe(cls, config):
        udcs = glob.glob("/sys/class/udc/*")
        functions = []
        if os.path.exists("/sys/kernel/config"):
            functions = ["mass_storage", "acm",
                         (config.get("usb_net_function") or "rndis").lower()]
            if glob.glob("/lib/modules/*/kernel/drivers/usb/gadget/function/usb_f_uvc.ko"):
                functions.append("uvc")
        return {
            "backend": "configfs",
            "udc": os.path.basename(udcs[0]) if udcs else None,
            "functions": functions,
            "udisk": config.get("udisk_backing"),
            "actions": ["status", "role", "udisk:mount", "udisk:eject", "udisk:media",
                        "serial:on", "serial:off",
                        "net:on", "net:off", "net:status",
                        "uvc:status", "uvc:on", "uvc:off", "uvc:image"],
            "probe": True,
        }

    def __init__(self, config):
        super().__init__(config)
        self.gadget_name = config.get("gadget_name") or "seelelink"
        self.gadget_dir = os.path.join(GADGET_ROOT, self.gadget_name)
        self.udisk_backing = config.get("udisk_backing")
        self._serial_on = False
        self._serial = uuid.uuid4().hex[:12]
        self._uvc_proc = None
        self._uvc_image = None
        self.usb_net_enabled = parse_bool("usb_net", config.get("usb_net", True))
        self.usb_net_function = (config.get("usb_net_function") or "rndis").lower()
        self.usb_net_iface = config.get("usb_net_iface") or "usb0"
        self.usb_net_ip = config.get("usb_net_ip") or "192.168.7.2"
        self.usb_net_prefix = int(config.get("usb_net_prefix", 24))
        self.usb_net_dhcp_start = config.get("usb_net_dhcp_start") or "192.168.7.10"
        self.usb_net_dhcp_end = config.get("usb_net_dhcp_end") or "192.168.7.100"
        self.state_dir = os.path.abspath(config.get("state_dir") or DEFAULT_STATE_DIR)
        self.usb_net_pid = os.path.join(self.state_dir, USB_NET_PID_NAME)
        self.usb_net_log = os.path.join(self.state_dir, USB_NET_LOG_NAME)
        self.usb_net_leases = os.path.join(self.state_dir, USB_NET_LEASES_NAME)
        self._dnsmasq = None
        self._ensure_device_mode()

    def start(self):
        # Bring the wired USB link up at boot so the host can reach the agent
        # even when WiFi is missing or misconfigured.
        if not self.usb_net_enabled:
            return
        try:
            self.usb_net_on()
        except Exception as exc:
            LOG.warning("USB network unavailable: %s", exc)

    # -- role handling -----------------------------------------------------
    def _ensure_device_mode(self):
        role_path = os.path.join(DWC3_DEV, "role")
        if not os.path.exists(role_path):
            return
        if glob.glob("/sys/class/udc/*"):
            return
        LOG.info("forcing dwc3 into device role")
        try:
            if glob.glob("/sys/class/extcon/*"):
                _write(EXTCON_UNBIND, "soc:usb-id")
                time.sleep(0.5)
            _write(role_path, "device")
        except OSError as exc:
            LOG.warning("failed to switch USB role: %s", exc)
        for _ in range(10):
            if glob.glob("/sys/class/udc/*"):
                break
            time.sleep(0.2)

    def udc_name(self):
        udcs = glob.glob("/sys/class/udc/*")
        return os.path.basename(udcs[0]) if udcs else None

    def set_role(self, role):
        role_path = os.path.join(DWC3_DEV, "role")
        if not os.path.exists(role_path):
            raise ValueError("role switching not supported on this device")
        if role not in ("host", "device", "otg"):
            raise ValueError("role must be host, device or otg")
        _write(role_path, role)
        return {"ok": True, "role": role, "udc": self.udc_name()}

    # -- gadget plumbing ---------------------------------------------------
    def _ensure_gadget(self):
        """Create (or complete) the gadget configuration.

        configfs attribute files always "exist", so every value has to be
        written explicitly; attributes can only be changed while the gadget
        is not bound to a UDC.
        """
        g = self.gadget_dir
        if not os.path.isdir(g):
            LOG.info("creating gadget %s", self.gadget_name)
        _mkdir(g)
        self._unbind()
        _write(os.path.join(g, "idVendor"), "0x1d6b")
        _write(os.path.join(g, "idProduct"), "0x0104")
        _write(os.path.join(g, "bcdUSB"), "0x0200")
        strings = os.path.join(g, "strings", "0x409")
        _mkdir(strings)
        _write(os.path.join(strings, "manufacturer"), "SeeleLink")
        _write(os.path.join(strings, "product"), "SeeleLink Device")
        _write(os.path.join(strings, "serialnumber"), self._serial or uuid.uuid4().hex[:12])
        config = os.path.join(g, "configs", "c.1")
        _mkdir(os.path.join(config, "strings", "0x409"))
        _write(os.path.join(config, "strings", "0x409", "configuration"), "SeeleLink")
        _write(os.path.join(config, "bmAttributes"), "0x80")
        _write(os.path.join(config, "MaxPower"), "250")

    def _bind(self):
        udc = self.udc_name()
        if not udc:
            raise RuntimeError("no UDC available (USB device mode not possible)")
        _write(os.path.join(self.gadget_dir, "UDC"), udc)
        time.sleep(0.3)

    def _unbind(self):
        udc_path = os.path.join(self.gadget_dir, "UDC")
        if os.path.exists(udc_path):
            try:
                # configfs needs at least one byte; an empty write is a no-op
                _write(udc_path, chr(10))
            except OSError:
                pass
        time.sleep(0.6)

    def _function(self, name):
        return os.path.join(self.gadget_dir, "functions", name)

    def _link(self, function):
        link = os.path.join(self.gadget_dir, "configs", "c.1", function)
        target = os.path.join(self.gadget_dir, "functions", function)
        if not os.path.lexists(link):
            os.symlink(target, link)

    def _unlink(self, function):
        link = os.path.join(self.gadget_dir, "configs", "c.1", function)
        if os.path.lexists(link):
            os.unlink(link)

    def _bound(self):
        return bool(_read(os.path.join(self.gadget_dir, "UDC")))

    def _udisk_linked(self):
        return os.path.lexists(os.path.join(self.gadget_dir, "configs", "c.1", "mass_storage.0"))

    def _uvc_linked(self):
        return os.path.lexists(os.path.join(self.gadget_dir, "configs", "c.1", UVC_FUNCTION))

    # -- USB network (RNDIS / ECM) -----------------------------------------
    def _net_function_name(self):
        return RNDIS_FUNCTION if self.usb_net_function == "rndis" else ECM_FUNCTION

    def _net_linked(self):
        return os.path.lexists(os.path.join(self.gadget_dir, "configs", "c.1", self._net_function_name()))

    def _ensure_net_function(self):
        name = self._net_function_name()
        path = self._function(name)
        fresh = not os.path.isdir(path)
        _mkdir(path)
        if fresh:
            # Locally administered MACs; the host side is fixed as well so the
            # interface is easy to recognise in the PC's network list.
            _write(os.path.join(path, "dev_addr"), "02:11:22:33:44:66")
            _write(os.path.join(path, "host_addr"), "02:11:22:33:44:67")
        self._link(name)

    def _wait_iface(self, timeout=6.0):
        path = "/sys/class/net/" + self.usb_net_iface
        deadline = time.time() + timeout
        while time.time() < deadline:
            if os.path.exists(path):
                return True
            time.sleep(0.2)
        return os.path.exists(path)

    def _configure_usb_iface(self):
        if not self._wait_iface():
            raise RuntimeError("interface %s did not appear" % self.usb_net_iface)
        subprocess.run(["ip", "link", "set", self.usb_net_iface, "up"],
                       capture_output=True, check=False)
        current = subprocess.run(["ip", "-4", "addr", "show", "dev", self.usb_net_iface],
                                 capture_output=True, text=True)
        if self.usb_net_ip not in (current.stdout or ""):
            subprocess.run(["ip", "addr", "add", "%s/%d" % (self.usb_net_ip, self.usb_net_prefix),
                            "dev", self.usb_net_iface], capture_output=True, check=False)

    def _stop_dhcp(self):
        if os.path.exists(self.usb_net_pid):
            try:
                with open(self.usb_net_pid) as handle:
                    pid = int(handle.read().strip() or 0)
                if pid > 1:
                    os.kill(pid, signal.SIGTERM)
                    time.sleep(0.3)
            except (OSError, ValueError):
                pass
            _rm(self.usb_net_pid)
        if self._dnsmasq is not None:
            if self._dnsmasq.poll() is None:
                try:
                    self._dnsmasq.terminate()
                except OSError:
                    pass
            self._dnsmasq = None

    def _start_dhcp(self):
        if self._dnsmasq is not None and self._dnsmasq.poll() is None:
            return
        if not shutil.which("dnsmasq"):
            LOG.warning("dnsmasq not found; USB host will not receive a DHCP lease")
            return
        try:
            os.makedirs(self.state_dir, exist_ok=True)
        except OSError as exc:
            raise RuntimeError("cannot create state dir %s: %s" % (self.state_dir, exc))
        self._stop_dhcp()
        cmd = [
            "dnsmasq",
            # keep the process in the foreground so Popen can track it; without
            # this dnsmasq daemonizes and the parent exits immediately.
            "--keep-in-foreground",
            "--interface=" + self.usb_net_iface,
            "--bind-interfaces",
            "--port=0",
            "--dhcp-range=%s,%s,255.255.255.0,12h" % (self.usb_net_dhcp_start, self.usb_net_dhcp_end),
            "--dhcp-option=3," + self.usb_net_ip,
            "--dhcp-option=6,223.5.5.5",
            "--no-hosts",
            "--no-resolv",
            "--pid-file=" + self.usb_net_pid,
            "--log-facility=" + self.usb_net_log,
            "--dhcp-leasefile=" + self.usb_net_leases,
        ]
        self._dnsmasq = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.4)
        if self._dnsmasq.poll() is not None:
            raise RuntimeError("dnsmasq exited (see %s)" % self.usb_net_log)

    def usb_net_on(self):
        if not os.path.isdir("/sys/kernel/config"):
            raise ValueError("configfs not available")
        self._ensure_gadget()
        self._ensure_net_function()
        if not self._bound():
            self._bind()
        self._configure_usb_iface()
        self._start_dhcp()
        self.usb_net_enabled = True
        LOG.info("USB network up on %s (%s/%d)", self.usb_net_iface,
                 self.usb_net_ip, self.usb_net_prefix)
        return self.usb_net_status()

    def usb_net_off(self):
        self._stop_dhcp()
        if os.path.isdir(self.gadget_dir):
            self._unbind()
            self._unlink(self._net_function_name())
        self.usb_net_enabled = False
        return self.usb_net_status()

    def usb_net_status(self):
        iface = self.usb_net_iface
        exists = os.path.exists("/sys/class/net/" + iface)
        addresses = []
        if exists:
            res = subprocess.run(["ip", "-4", "-o", "addr", "show", "dev", iface],
                                 capture_output=True, text=True)
            for line in (res.stdout or "").splitlines():
                parts = line.split()
                if "inet" in parts:
                    addresses.append(parts[parts.index("inet") + 1])
        return {
            "enabled": self.usb_net_enabled,
            "function": self._net_function_name(),
            "iface": iface,
            "ip": self.usb_net_ip,
            "prefix": self.usb_net_prefix,
            "up": exists,
            "addresses": addresses,
            "dhcp": self._dnsmasq is not None and self._dnsmasq.poll() is None,
            "linked": self._net_linked(),
            "bound": self._bound(),
        }

    # -- mass storage ------------------------------------------------------
    def _recreate_function(self, name):
        """Drop a function from the config and recreate it cleanly."""
        link = os.path.join(self.gadget_dir, "configs", "c.1", name)
        if os.path.lexists(link):
            try:
                os.unlink(link)
            except OSError:
                pass
        path = self._function(name)
        if os.path.isdir(path):
            try:
                os.rmdir(path)
            except OSError:
                pass
        _mkdir(path)

    def _ensure_mass_storage(self):
        path = self._function("mass_storage.0")
        if not os.path.isdir(path):
            _mkdir(path)
            _write(os.path.join(path, "stall"), "0")

    def mount_udisk(self, backing):
        backing = backing or self.udisk_backing
        if not backing:
            raise ValueError("no backing image configured")
        if not os.path.exists(backing):
            raise ValueError("backing %s does not exist" % backing)
        if os.path.ismount(backing):
            raise ValueError("backing %s is mounted, unmount it first" % backing)

        self._unbind()
        self._uvc_stop_stream()
        self._unlink(UVC_FUNCTION)
        self._ensure_gadget()
        self._recreate_function("mass_storage.0")
        _write(os.path.join(self._function("mass_storage.0"), "stall"), "0")
        _write(os.path.join(self._function("mass_storage.0"), "lun.0", "removable"), "1")
        _write(os.path.join(self._function("mass_storage.0"), "lun.0", "file"), backing)
        self._link("mass_storage.0")
        self._bind()
        self.udisk_backing = backing
        LOG.info("U disk mounted from %s", backing)
        return {"ok": True, "backing": backing, "bound": True}

    def eject_udisk(self):
        if not os.path.isdir(self.gadget_dir):
            return {"ok": True, "bound": False}
        self._unbind()
        self._unlink("mass_storage.0")
        if self._net_linked():
            # keep the USB network alive after the U disk is removed
            self._bind()
        LOG.info("U disk ejected (mass_storage unlinked)")
        return {"ok": True, "bound": self._bound()}

    def set_media(self, backing):
        path = os.path.join(self._function("mass_storage.0"), "lun.0", "file")
        if not os.path.exists(path):
            raise ValueError("mass storage not configured")
        if backing and not os.path.exists(backing):
            raise ValueError("backing %s does not exist" % backing)
        _write(path, backing or chr(10))
        return {"ok": True, "media": backing or ""}

    # -- CDC ACM serial ----------------------------------------------------
    def serial_on(self):
        self._ensure_gadget()
        _mkdir(self._function("acm.gs0"))
        self._link("acm.gs0")
        if not self._bound():
            self._bind()
        self._serial_on = True
        return {"ok": True, "device": "/dev/ttyGS0"}

    def serial_off(self):
        self._unlink("acm.gs0")
        self._serial_on = False
        return {"ok": True}

    # -- UVC camera --------------------------------------------------------
    def _uvc_dir(self):
        return self._function(UVC_FUNCTION)

    def uvc_supported(self):
        if not os.path.isdir("/sys/kernel/config"):
            return False
        try:
            with open("/proc/modules") as handle:
                if "usb_f_uvc" in handle.read():
                    return True
        except OSError:
            pass
        return bool(glob.glob("/lib/modules/*/kernel/drivers/usb/gadget/function/usb_f_uvc.ko"))

    def _uvc_video_node(self):
        for entry in glob.glob("/sys/class/video4linux/video*"):
            try:
                with open(os.path.join(entry, "name")) as handle:
                    name = handle.read().strip().lower()
            except OSError:
                continue
            if "gadget" in name or "uvc" in name:
                return "/dev/" + os.path.basename(entry)
        return None

    @staticmethod
    def _uvc_tool():
        for name in ("gst-launch-1.0", "ffmpeg"):
            if shutil.which(name):
                return name
        return None

    def _uvc_cleanup(self):
        u = self._uvc_dir()
        if not os.path.isdir(u):
            return
        self._unlink(UVC_FUNCTION)
        for rel in ("streaming/class/fs/h", "streaming/class/hs/h", "streaming/class/ss/h",
                    "control/class/fs/h", "control/class/ss/h", "streaming/header/h/u"):
            _rm(os.path.join(u, rel))
        for rel in ("streaming/header/h", "streaming/class/fs", "streaming/class/hs", "streaming/class/ss",
                    "streaming/uncompressed/u/480p", "streaming/uncompressed/u", "streaming/uncompressed",
                    "streaming/header", "streaming", "control/class/fs", "control/class/ss",
                    "control/header/h", "control/header", "control"):
            _rm(os.path.join(u, rel))
        _rm(u)

    def uvc_on(self):
        if not self.uvc_supported():
            raise ValueError("kernel does not provide the UVC gadget function")
        self._unbind()
        self._unlink("mass_storage.0")
        self._uvc_cleanup()
        self._ensure_gadget()

        u = self._uvc_dir()
        header = os.path.join(u, "control/header/h")
        _mkdir(header)
        _symlink_into(header, os.path.join(u, "control/class/fs"))
        _symlink_into(header, os.path.join(u, "control/class/ss"))

        frame = os.path.join(u, "streaming/uncompressed/u/480p")
        _mkdir(frame)
        for key, value in (
            ("wWidth", UVC_WIDTH),
            ("wHeight", UVC_HEIGHT),
            ("dwMaxVideoFrameBufferSize", UVC_WIDTH * UVC_HEIGHT * 2),
            ("dwDefaultFrameInterval", 333333),
            ("dwFrameInterval", 333333),
            ("dwMinBitRate", 30000000),
            ("dwMaxBitRate", 60000000),
        ):
            _write(os.path.join(frame, key), value)
        _write(os.path.join(u, "streaming/uncompressed/u/bBitsPerPixel"), 16)
        _write(os.path.join(u, "streaming/uncompressed/u/bDefaultFrameIndex"), 1)

        stream_header = os.path.join(u, "streaming/header/h")
        _mkdir(stream_header)
        _symlink_into(os.path.join(u, "streaming/uncompressed/u"), os.path.join(stream_header, "u"))
        for speed in ("fs", "hs", "ss"):
            _symlink_into(stream_header, os.path.join(u, "streaming/class", speed))

        # These attributes must be written before the function is linked to a
        # config; once linked the kernel marks them read-only (EBUSY).
        _write(os.path.join(u, "streaming_maxpacket"), 3072)
        _write(os.path.join(u, "streaming_interval"), 1)
        _symlink_into(u, os.path.join(self.gadget_dir, "configs", "c.1", UVC_FUNCTION))
        self._bind()
        time.sleep(0.5)
        video = self._uvc_video_node()
        LOG.info("UVC bound, video node %s", video)
        return {"ok": True, "bound": self._bound(), "video": video, "tool": self._uvc_tool()}

    def uvc_off(self):
        self._uvc_stop_stream()
        self._unbind()
        self._uvc_cleanup()
        if self._net_linked():
            # keep the USB network alive after UVC is removed
            self._bind()
        return {"ok": True, "bound": self._bound()}

    def _uvc_stop_stream(self):
        proc = self._uvc_proc
        self._uvc_proc = None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def _spawn_uvc(self, tool, video, path):
        if tool == "gst-launch-1.0":
            cmd = [
                tool, "-q",
                "filesrc", "location=" + path, "!", "pngdec", "!", "imagefreeze", "!",
                "videoconvert", "!",
                "video/x-raw,format=YUY2,width=%d,height=%d,framerate=30/1" % (UVC_WIDTH, UVC_HEIGHT), "!",
                "v4l2sink", "device=" + video,
            ]
        else:
            cmd = [
                tool, "-hide_banner", "-loglevel", "error", "-re", "-loop", "1", "-i", path,
                "-vf", "scale=%d:%d,format=yuyv422" % (UVC_WIDTH, UVC_HEIGHT), "-f", "v4l2", video,
            ]
        return subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    def uvc_image(self, args):
        data = args.get("data")
        if not data:
            raise ValueError("missing image data")
        if not self._bound() or not os.path.isdir(self._uvc_dir()):
            self.uvc_on()
        video = self._uvc_video_node()
        if not video:
            raise RuntimeError("UVC video node not found (host may not be attached)")

        raw = base64.b64decode(data)
        path = "/tmp/seelelink-uvc.png"
        with open(path, "wb") as handle:
            handle.write(raw)
        self._uvc_image = path
        self._uvc_stop_stream()

        errors = []
        for tool in ("gst-launch-1.0", "ffmpeg"):
            if not shutil.which(tool):
                continue
            proc = self._spawn_uvc(tool, video, path)
            time.sleep(0.6)
            if proc.poll() is None:
                self._uvc_proc = proc
                LOG.info("UVC streaming %s via %s", path, tool)
                return {"ok": True, "video": video, "tool": tool, "pid": proc.pid}
            try:
                err = proc.stderr.read().decode("utf-8", "replace").strip()
            except Exception:
                err = ""
            errors.append("%s: %s" % (tool, err[:300] or "exited"))
        raise RuntimeError("UVC frame feeder failed: " + " | ".join(errors or ["no gstreamer/ffmpeg installed"]))

    def uvc_status(self):
        u = self._uvc_dir()
        proc = self._uvc_proc
        return {
            "supported": self.uvc_supported(),
            "function": os.path.isdir(u),
            "linked": os.path.lexists(os.path.join(self.gadget_dir, "configs", "c.1", UVC_FUNCTION)),
            "bound": self._bound() and self._uvc_linked(),
            "udc_bound": self._bound(),
            "video": self._uvc_video_node(),
            "tool": self._uvc_tool(),
            "streaming": proc is not None and proc.poll() is None,
            "image": self._uvc_image,
        }

    def stop(self):
        self._uvc_stop_stream()
        self._stop_dhcp()

    # -- capabilities / dispatch -------------------------------------------
    def capabilities(self):
        functions = []
        if os.path.exists("/sys/kernel/config"):
            functions.append("mass_storage")
            functions.append("acm")
            functions.append(self.usb_net_function)
            if glob.glob("/lib/modules/*/kernel/drivers/usb/gadget/function/usb_f_uvc.ko"):
                functions.append("uvc")
        return {
            "backend": "configfs",
            "udc": self.udc_name(),
            "functions": functions,
            "bound": self._bound(),
            "udisk": self.udisk_backing,
            "udisk_mounted": self._udisk_linked(),
            "uvc": self.uvc_supported(),
            "uvc_bound": self._uvc_linked() and self._bound(),
            "usb_net": self.usb_net_status(),
            "actions": ["status", "role", "udisk:mount", "udisk:eject", "udisk:media",
                        "serial:on", "serial:off",
                        "net:on", "net:off", "net:status",
                        "uvc:status", "uvc:on", "uvc:off", "uvc:image"],
        }

    def status(self):
        return {
            "backend": "configfs",
            "udc": self.udc_name(),
            "bound": self._bound(),
            "udisk": self.udisk_backing,
            "udisk_mounted": self._udisk_linked(),
            "serial": self._serial_on,
            "usb_net": self.usb_net_status(),
            "uvc": self.uvc_status(),
        }

    def handle(self, action, args, client_id=None):
        if action == "status":
            return self.status()
        if action == "role":
            return self.set_role(args.get("role") or "device")
        if action == "udisk:mount":
            return self.mount_udisk(args.get("backing") or args.get("image"))
        if action == "udisk:eject":
            return self.eject_udisk()
        if action == "udisk:media":
            return self.set_media(args.get("backing") or args.get("image"))
        if action == "serial:on":
            return self.serial_on()
        if action == "serial:off":
            return self.serial_off()
        if action == "net:status":
            return self.usb_net_status()
        if action == "net:on":
            return self.usb_net_on()
        if action == "net:off":
            return self.usb_net_off()
        if action == "uvc:status":
            return self.uvc_status()
        if action == "uvc:on":
            return self.uvc_on()
        if action == "uvc:off":
            return self.uvc_off()
        if action == "uvc:image":
            return self.uvc_image(args)
        raise ValueError("unknown usb action: %s" % action)