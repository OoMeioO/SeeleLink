/**
 * adb-bridge.cjs — expose the local adb server to a remote Linux machine
 * over an SSH reverse tunnel, so the Linux side (adb / Android Studio) can
 * see the devices attached to this machine directly.
 *
 * How it works
 *   The local machine runs the adb server on 127.0.0.1:5037 (default). We spawn
 *
 *     ssh -R <bindPort>:127.0.0.1:5037 -p <sshPort> -i <key> -N \
 *         -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=accept-new \
 *         -o BatchMode=yes user@linuxhost
 *
 *   The Linux SSH server binds <bindPort> (5037) on its loopback. Any adb
 *   client on Linux that connects to 127.0.0.1:5037 (plain `adb devices`,
 *   Android Studio's bundled adb) is forwarded through the tunnel back to
 *   the local adb server - no adb config changes needed on either side.
 *
 * Auth: SSH key (BatchMode=yes means no interactive prompt; the key must be
 * unencrypted or loaded into the local ssh-agent).
 *
 * Wire into main.cjs:
 *   const { registerAdbBridge } = require('./adb-bridge.cjs');
 *   registerAdbBridge({ ipcMain, log, findAdbPath });
 */

'use strict';

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const net = require('net');

const DEFAULT_BIND_PORT = 5037;   // adb server port, mirrored on Linux loopback
const CMD_TIMEOUT = 15000;        // adb probe timeout (ms)

class AdbBridgeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AdbBridgeError';
  }
}

/** Run a command to completion, capture output. */
function run(cmd, args, opts) {
  const o = Object.assign({ timeout: CMD_TIMEOUT, encoding: 'utf8' }, opts || {});
  return new Promise((resolve) => {
    try {
      const p = spawn(cmd, args, { windowsHide: true });
      let stdout = '';
      let stderr = '';
      const t = setTimeout(() => { try { p.kill(); } catch (e) {} }, o.timeout);
      p.stdout.on('data', (d) => { stdout += d.toString(); });
      p.stderr.on('data', (d) => { stderr += d.toString(); });
      p.on('error', (e) => { clearTimeout(t); resolve({ ok: false, error: e.message, stdout, stderr }); });
      p.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, code, stdout, stderr }); });
    } catch (e) {
      resolve({ ok: false, error: e.message });
    }
  });
}

/** Locate the OpenSSH client on the current platform.
 *
 *  Windows: prefer the system OpenSSH (C:\Windows\System32\OpenSSH\ssh.exe)
 *  over Git's MSYS wrapper; fall back to `where ssh`.
 *  macOS/Linux: prefer the standard paths, then fall back to `which ssh`.
 *
 *  Exported for unit tests; `platform`/`exists` are injectable.
 */
function findSsh(platform = process.platform, exists = fs.existsSync) {
  if (platform === 'win32') {
    try {
      if (exists('C:\\Windows\\System32\\OpenSSH\\ssh.exe')) return 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
    } catch (e) { /* keep searching */ }
    try {
      const out = execFileSync('where', ['ssh'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
      const line = out.split(/\r?\n/).map(s => s.trim()).find(s => s.length > 0 && /ssh\.exe$/i.test(s));
      return line || null;
    } catch (e) {
      return null;
    }
  }

  for (const candidate of ['/usr/bin/ssh', '/usr/local/bin/ssh', '/opt/homebrew/bin/ssh']) {
    try { if (exists(candidate)) return candidate; } catch (e) { /* ignore */ }
  }
  try {
    const out = execFileSync('which', ['ssh'], { encoding: 'utf8', timeout: 5000 });
    const line = out.split(/\r?\n/).map(s => s.trim()).find(Boolean);
    return line || null;
  } catch (e) {
    return null;
  }
}

/** Snapshot of Windows IPv4 addresses (for display). */
function winIps() {
  const out = [];
  try {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const n of nets[name] || []) {
        if (n.family === 'IPv4' && !n.internal) out.push({ name, ip: n.address });
      }
    }
  } catch (e) { /* ignore */ }
  return out;
}

/** Is something already listening on 127.0.0.1:port? */
function portInUse(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => resolve(false));
  });
}

/**
 * Build the ADB-Bridge operation set.
 * deps: { log, findAdbPath }
 *   findAdbPath() -> path string (falls back to 'adb')
 */
function createAdbBridgeOps(deps) {
  const log = deps.log || ((...a) => console.log('[ADB-BRIDGE]', ...a));
  const findAdb = deps.findAdbPath || (() => 'adb');

  // Active SSH tunnel process.
  let tunnel = null;   // { proc, sshPath, host, user, sshPort, keyPath, bindPort, startedAt }

  /** Probe the local adb server: binary, liveness, device list. */
  async function status() {
    const adbPath = findAdb();
    const sshPath = findSsh();
    const res = {
      ok: false,
      adbPath,
      serverRunning: false,
      devices: [],
      winIps: winIps(),
      sshAvailable: !!sshPath,
      sshPath,
      error: '',
    };
    try {
      const r = await run(adbPath, ['devices', '-l']);
      // adb auto-starts the server on first use, so a clean run implies the
      // server is (now) up. Explicit failures surface here.
      res.ok = r.ok;
      if (r.error || !r.ok) {
        res.error = r.error || r.stderr.trim() || 'adb devices 失败';
        // Still check if the server port answers independently.
        res.serverRunning = await portInUse(5037);
        return res;
      }
      res.serverRunning = true;
      for (const line of (r.stdout || '').split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 2) continue;
        const [serial, state] = parts;
        if (state !== 'device' && state !== 'unauthorized' && state !== 'offline') continue;
        const modelMatch = line.match(/model:(\S+)/);
        res.devices.push({
          serial,
          state,
          model: modelMatch ? modelMatch[1].replace(/_/g, ' ') : undefined,
        });
      }
    } catch (e) {
      res.error = e.message;
    }
    return res;
  }

  /** Ensure the local adb server is running (no-op if already up). */
  async function startServer() {
    const adbPath = findAdb();
    const r = await run(adbPath, ['start-server']);
    return { ok: r.ok, error: r.error || (r.ok ? '' : r.stderr.trim()) };
  }

  /**
   * Start the SSH reverse tunnel. Fields: host, user, sshPort, keyPath,
   * bindPort. Returns ok + started details, or { ok:false, error }.
   */
  async function startTunnel(cfg) {
    const sshPath = findSsh();
    if (!sshPath) return { ok: false, error: '未找到 SSH 客户端 (ssh)，请安装 OpenSSH' };
    if (!cfg || !cfg.host || !cfg.user) return { ok: false, error: 'host 和 user 必填' };
    if (tunnel && tunnel.proc && tunnel.proc.exitCode === null) {
      return { ok: false, error: '隧道已在运行' };
    }

    const bindPort = parseInt(cfg.bindPort, 10) || DEFAULT_BIND_PORT;
    const sshPort = parseInt(cfg.sshPort, 10) || 22;
    const keyPath = (cfg.keyPath || '').trim();

    // Warn if the adb server is not up - the tunnel would forward to a dead port.
    const st = await status();
    if (!st.serverRunning) {
      await run(findAdb(), ['start-server']);
    }

    const args = [
      '-R', bindPort + ':127.0.0.1:5037',
      '-p', String(sshPort),
      '-N',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'BatchMode=yes',
      '-o', 'ServerAliveInterval=30',
      '-o', 'ServerAliveCountMax=3',
    ];
    if (keyPath) args.push('-i', keyPath);
    args.push(cfg.user + '@' + cfg.host);

    log('[ADB-BRIDGE] spawn ssh:', sshPath, args.join(' '));

    return new Promise((resolve) => {
      const proc = spawn(sshPath, args, { windowsHide: true });
      let lastOut = '';
      let lastErr = '';
      proc.stdout.on('data', (d) => { lastOut += d.toString(); });
      proc.stderr.on('data', (d) => { lastErr += d.toString(); });

      // The tunnel is up once SSH reports the forward bound. ExitOnForwardFailure
      // makes ssh exit nonzero immediately if the bind fails (e.g. Linux 5037 busy).
      const settleTimer = setTimeout(() => {
        if (proc.exitCode === null) {
          tunnel = { proc, sshPath, host: cfg.host, user: cfg.user, sshPort, keyPath, bindPort, startedAt: new Date().toISOString() };
          resolve({ ok: true, pid: proc.pid, bindPort, host: cfg.host, user: cfg.user });
        }
      }, 1800);

      proc.on('error', (e) => {
        clearTimeout(settleTimer);
        if (tunnel && tunnel.proc === proc) tunnel = null;
        resolve({ ok: false, error: 'SSH 启动失败: ' + e.message });
      });
      proc.on('close', (code) => {
        clearTimeout(settleTimer);
        const wasMine = tunnel && tunnel.proc === proc;
        if (wasMine) tunnel = null;
        if (code !== 0) {
          const msg = (lastErr || lastOut || '').trim().split('\n').slice(-2).join(' | ');
          if (wasMine) {
            resolve({ ok: false, error: '隧道已断开 (code ' + code + ')' + (msg ? ': ' + msg : '') });
          } else {
            resolve({ ok: false, error: 'SSH 启动失败 (code ' + code + ')' + (msg ? ': ' + msg : '') });
          }
        }
      });
    });
  }

  /** Stop the active tunnel. */
  function stopTunnel() {
    const t = tunnel;
    if (t && t.proc) {
      try { t.proc.kill(); } catch (e) {}
      try { t.proc = null; } catch (e) {}
      tunnel = null;
    }
    return { ok: true, stopped: !!t };
  }

  /** Tunnel status snapshot. */
  async function tunnelStatus() {
    const t = tunnel;
    const running = !!(t && t.proc && t.proc.exitCode === null);
    return {
      ok: true,
      running,
      pid: running ? t.proc.pid : undefined,
      host: t ? t.host : undefined,
      user: t ? t.user : undefined,
      sshPort: t ? t.sshPort : undefined,
      bindPort: t ? t.bindPort : DEFAULT_BIND_PORT,
      keyPath: t ? t.keyPath : undefined,
      startedAt: t ? t.startedAt : undefined,
      exitCode: t && t.proc ? t.proc.exitCode : undefined,
      linuxPortInUse: running ? await portInUse(t.bindPort || DEFAULT_BIND_PORT) : false,
    };
  }

  return { status, startServer, startTunnel, stopTunnel, tunnelStatus, _sessions: null };
}

/**
 * Register adb-bridge:* IPC handlers.
 * deps: { ipcMain, log, findAdbPath }
 */
function registerAdbBridge(deps) {
  if (!deps || !deps.ipcMain) throw new Error('adb-bridge: ipcMain is required');
  const ops = createAdbBridgeOps(deps);
  const { ipcMain } = deps;

  ipcMain.handle('adb-bridge:status', async () => {
    try { return await ops.status(); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('adb-bridge:start-server', async () => {
    try { return await ops.startServer(); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('adb-bridge:start', async (event, cfg) => {
    try { return await ops.startTunnel(cfg); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('adb-bridge:stop', () => ops.stopTunnel());

  ipcMain.handle('adb-bridge:tunnel-status', async () => {
    try { return await ops.tunnelStatus(); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  return ops;
}

module.exports = { registerAdbBridge, createAdbBridgeOps, AdbBridgeError, findSsh };