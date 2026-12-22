"""A-03/D-02 assertions for install/start scripts: no secret output, 0600/0700."""

import contextlib
import io
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from seelelink_agent.core.security import ConfigError  # noqa: E402
from seelelink_agent.main import load_token_file, parse_args  # noqa: E402

AGENT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INSTALL_SH = os.path.join(AGENT_DIR, "install.sh")
UNIT_FILE = os.path.join(AGENT_DIR, "systemd", "seelelink-agent.service")
SENTINEL = "install-sentinel-secret-4b81"


class InstallScriptTests(unittest.TestCase):
    def setUp(self):
        with open(INSTALL_SH, "r", encoding="utf-8") as handle:
            self.text = handle.read()
        self.lines = self.text.splitlines()

    def test_script_never_prints_secrets_or_token_urls(self):
        offenders = []
        for line in self.lines:
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            if re.search(r"\b(echo|printf)\b", stripped):
                if re.search(r"\$\{?(TOKEN|FTP_PASSWORD|SECRET|PASSWORD)\b", stripped):
                    offenders.append(line)
                if "?token=" in stripped:
                    offenders.append(line)
        self.assertEqual(offenders, [])
        self.assertNotIn("?token=", self.text)
        # No command-line token argument is accepted/assigned.
        self.assertIsNone(re.search(r"\bTOKEN=\"\$2\"", self.text))
        self.assertIn("--token-file)", self.text)
        self.assertIn("--token)", self.text)

    def test_generated_config_and_dirs_are_private(self):
        self.assertIn("umask 077", self.text)
        self.assertIn('chmod 600 "$CONFIG_FILE"', self.text)
        self.assertIn('chmod 700 "$CONFIG_DIR"', self.text)
        self.assertIn('chmod 700 "$STATE_DIR"', self.text)
        self.assertIn('chmod 700 "$STATE_DIR" "$STATE_DIR/ftp"', self.text)
        self.assertIn('chown "$SERVICE_USER":"$SERVICE_USER" "$CONFIG_FILE"', self.text)
        # umask is set before the config file is created.
        self.assertLess(
            self.text.index("umask 077"),
            self.text.index('cat > "$CONFIG_FILE"'),
        )

    def test_generated_config_disables_ftp_and_has_no_default_password(self):
        self.assertIn('"ftp_enabled": false', self.text)
        self.assertIn('"ftp_bind": "127.0.0.1"', self.text)
        self.assertIn('"ftp_root": "/var/lib/seelelink-agent/ftp"', self.text)
        self.assertIn('"ftp_password": null', self.text)
        self.assertNotIn("FTP_PASSWORD", self.text)
        self.assertIn('"discovery": false', self.text)

    def test_systemd_unit_is_non_root_and_private_umask(self):
        with open(UNIT_FILE, "r", encoding="utf-8") as handle:
            unit = handle.read()
        self.assertIn("User=seelelink", unit)
        self.assertNotIn("User=root", unit)
        self.assertIn("UMask=0077", unit)
        self.assertIn("ReadWritePaths=/var/lib/seelelink-agent", unit)

    def test_usb_pid_and_log_are_inside_writable_state_dir(self):
        from seelelink_agent.backends.usb.configfs import UsbGadgetBackend

        with open(UNIT_FILE, "r", encoding="utf-8") as handle:
            unit = handle.read()
        self.assertIn("ReadWritePaths=/var/lib/seelelink-agent", unit)
        tmpdir = tempfile.mkdtemp(prefix="seelelink-usbstate-")
        self.addCleanup(shutil.rmtree, tmpdir, True)
        with mock.patch.object(UsbGadgetBackend, "_ensure_device_mode"):
            backend = UsbGadgetBackend({"state_dir": tmpdir})
        self.assertTrue(backend.usb_net_pid.startswith(tmpdir + os.sep))
        self.assertTrue(backend.usb_net_log.startswith(tmpdir + os.sep))
        self.assertTrue(backend.usb_net_leases.startswith(tmpdir + os.sep))
        self.assertNotIn("/run/", backend.usb_net_pid)
        self.assertNotIn("/var/log/", backend.usb_net_log)

    def test_help_and_rejected_token_flag_do_not_echo_secret(self):
        if not shutil.which("bash"):
            self.skipTest("bash not available")
        syntax = subprocess.run(
            ["bash", "-n", INSTALL_SH], capture_output=True, text=True, timeout=10
        )
        self.assertEqual(syntax.returncode, 0, syntax.stderr)

        help_run = subprocess.run(
            ["bash", INSTALL_SH, "--help"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(help_run.returncode, 0, help_run.stderr)
        self.assertNotIn("?token=", help_run.stdout)
        self.assertIn("--token-file", help_run.stdout)

        rejected = subprocess.run(
            ["bash", INSTALL_SH, "--token", SENTINEL],
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertNotEqual(rejected.returncode, 0)
        self.assertNotIn(SENTINEL, rejected.stdout + rejected.stderr)
        self.assertIn("--token-file", rejected.stderr)


class TokenFileTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="seelelink-tokenfile-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        self.path = os.path.join(self.tmpdir, "token")

    def _write(self, content, mode=0o600):
        with open(self.path, "w", encoding="utf-8") as handle:
            handle.write(content)
        os.chmod(self.path, mode)

    def test_reads_private_token_file(self):
        self._write("  %s\n" % SENTINEL, 0o600)
        self.assertEqual(load_token_file(self.path), SENTINEL)
        os.chmod(self.path, 0o400)
        self.assertEqual(load_token_file(self.path), SENTINEL)

    def test_rejects_loose_permissions_without_leaking_secret(self):
        self._write(SENTINEL, 0o644)
        with self.assertRaises(ConfigError) as ctx:
            load_token_file(self.path)
        self.assertNotIn(SENTINEL, str(ctx.exception))
        self.assertIn("chmod 600", str(ctx.exception))

    def test_rejects_missing_empty_and_directory(self):
        with self.assertRaises(ConfigError):
            load_token_file(self.path)
        self._write("   \n", 0o600)
        with self.assertRaises(ConfigError):
            load_token_file(self.path)
        with self.assertRaises(ConfigError):
            load_token_file(self.tmpdir)

    def test_cli_has_token_file_but_no_token_argument(self):
        args = parse_args(["--token-file", self.path])
        self.assertEqual(args.token_file, self.path)
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):
                parse_args(["--token", SENTINEL])


if __name__ == "__main__":
    unittest.main()
