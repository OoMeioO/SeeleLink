/**
 * control-session.cjs — scrcpy server in control-only mode (video=false).
 *
 * On some TVs (e.g. Hisense VIDAA Android 11) the vendor MediaCodec Java
 * constructor sets `sys.his.mm.appname` from /proc/self/cmdline; app_process
 * cmdlines contain NUL bytes -> invalid UTF-8 -> MediaCodec constructor throws
 * ("failed to set system property"). With `video=false` scrcpy never creates a
 * MediaCodec, so we can still run its control socket (INJECT_TOUCH/KEYCODE/
 * SCROLL) for low-latency input while video comes from `screenrecord`.
 *
 * Protocol observed on device: one TCP connection (via adb forward
 * tcp:0 localabstract:scrcpy_<scid>) receives 1 dummy byte + 64-byte device
 * name, then accepts scrcpy control messages on the same socket.
 */
'use strict';

const { spawn, execFile } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const proto = require('./protocol.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * scrcpy control-only 模式(video=false)下 server 不会创建 SurfaceCapture,
 * Controller 的 displayData 为 null, 因此 INJECT_TOUCH / INJECT_SCROLL 的
 * x,y 会被直接当作**设备屏幕像素**注入(见 scrcpy 4.1 Controller
 * getEventPointAndDisplayId: displayData == null → point = position.getPoint())。
 * screenrecord 回退流的逻辑分辨率可能被 maxSize 缩到 1280x720, 而设备屏幕
 * 是 1920x1080, 所以必须在发送前把流坐标映射到设备坐标。
 */
function mapPositionToDevice(msg, screenSize) {
  if (!msg || (msg.type !== 'touch' && msg.type !== 'scroll')) return msg;
  const sw = Number(msg.width);
  const sh = Number(msg.height);
  const dw = Number(screenSize && screenSize.width);
  const dh = Number(screenSize && screenSize.height);
  if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) return msg;
  if (sw === dw && sh === dh) return msg;
  const mapX = (v) => Math.max(0, Math.min(dw - 1, Math.round((Number(v) || 0) * dw / sw)));
  const mapY = (v) => Math.max(0, Math.min(dh - 1, Math.round((Number(v) || 0) * dh / sh)));
  return {
    ...msg,
    x: mapX(msg.x),
    y: mapY(msg.y),
    width: dw,
    height: dh,
  };
}

function execAdb(adbPath, args, timeout = 15000) {
  return new Promise((resolve, reject) => {
    execFile(adbPath, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || stdout || err.message || '').toString().trim();
        reject(new Error(detail || err.message));
      } else {
        resolve((stdout || '').toString());
      }
    });
  });
}

function connectTcp(port, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('TCP connect timeout'));
    }, timeout);
    socket.once('connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

function readExactly(socket, n, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    let length = 0;
    let done = false;
    const cleanup = () => {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      clearTimeout(timer);
    };
    const finish = (err, buf) => {
      if (done) return;
      done = true;
      cleanup();
      if (err) reject(err); else resolve(buf);
    };
    const onData = (d) => {
      chunks.push(d);
      length += d.length;
      if (length >= n) {
        const all = Buffer.concat(chunks);
        // Put back extra bytes (should not happen before control handshake).
        if (all.length > n) socket.unshift(all.subarray(n));
        finish(null, all.subarray(0, n));
      }
    };
    const onError = (e) => finish(e);
    const onClose = () => finish(new Error('socket closed'));
    const timer = setTimeout(() => finish(new Error(`read ${n} bytes timeout`)), timeoutMs);
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

class ScrcpyControlSession {
  constructor({ adbPath, serial, serverPath, log, screenSize }) {
    this.adbPath = adbPath;
    this.serial = serial;
    this.serverPath = serverPath;
    this.remotePath = proto.DEFAULT_REMOTE_PATH;
    this.log = log || (() => {});
    this.scid = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0');
    this.forwardPort = 0;
    this.proc = null;
    this.socket = null;
    this.started = false;
    this.stopping = false;
    this.deviceName = '';
    this._fatalError = null;
    this.screenSize = screenSize && Number(screenSize.width) > 0 && Number(screenSize.height) > 0
      ? { width: Number(screenSize.width), height: Number(screenSize.height) }
      : null;
  }

  _log(...args) {
    try { this.log('[scrcpy-control:' + this.serial + ']', ...args); } catch (e) { /* ignore */ }
  }

  async _adb(args, timeout) {
    return execAdb(this.adbPath, ['-s', this.serial, ...args], timeout);
  }

  async _ensureServer() {
    let exists = false;
    try {
      const out = await this._adb(['shell', `ls ${this.remotePath} 2>/dev/null || echo MISSING`], 10000);
      exists = !out.includes('MISSING') && out.trim().length > 0;
    } catch (e) {
      exists = false;
    }
    if (!exists) {
      if (!this.serverPath || !fs.existsSync(this.serverPath)) {
        throw new Error('scrcpy-server 不存在: ' + (this.serverPath || '(empty)'));
      }
      this._log('pushing server', this.serverPath, '->', this.remotePath);
      await this._adb(['push', this.serverPath, this.remotePath], 60000);
    }
  }

  async _removeForward(port) {
    if (!port) return;
    const args = ['-s', this.serial, 'forward', '--remove', `tcp:${port}`];
    try { await execAdb(this.adbPath, args, 8000); }
    catch (e) {
      try { await execAdb(this.adbPath, args, 8000); }
      catch (e2) { this._log('forward cleanup failed:', e2.message); }
    }
  }

  _spawnServer() {
    const args = [
      '-s', this.serial, 'shell',
      `CLASSPATH=${this.remotePath}`,
      'app_process',
      '/',
      'com.genymobile.scrcpy.Server',
      proto.SERVER_VERSION,
      `scid=${this.scid}`,
      'log_level=warn',
      'tunnel_forward=true',
      'audio=false',
      'video=false',
      'cleanup=false',
    ];
    this._log('spawn control-only server');
    this.proc = spawn(this.adbPath, args, { windowsHide: true });
    let lines = [];
    const onData = (d) => {
      const text = d.toString();
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        lines.push(line);
        if (lines.length > 20) lines.shift();
        this._log('server:', line);
      }
    };
    this.proc.stdout.on('data', onData);
    this.proc.stderr.on('data', onData);
    this.proc.on('error', (e) => { this._fatalError = e; });
    this.proc.on('exit', (code) => {
      if (this.stopping) return;
      const tail = lines.slice(-2).join(' | ');
      this._fatalError = new Error(`scrcpy control server 退出 (code ${code})${tail ? ': ' + tail : ''}`);
      this._log(this._fatalError.message);
      if (this.socket && !this.socket.destroyed) {
        try { this.socket.destroy(); } catch (e) { /* ignore */ }
      }
    });
  }

  async start() {
    if (this.started) return { deviceName: this.deviceName };
    if (this.stopping) throw new Error('已取消');
    this._log('starting control-only');
    await this._ensureServer();
    const out = await this._adb(['forward', 'tcp:0', `localabstract:scrcpy_${this.scid}`], 10000);
    const port = parseInt(out.trim(), 10);
    if (!port) throw new Error('adb forward 失败: ' + out.trim());
    this.forwardPort = port;
    this._log('forward port', port);
    this._spawnServer();

    const deadline = Date.now() + 8000;
    let lastError = null;
    try {
      while (Date.now() < deadline) {
        if (this.stopping) throw new Error('已取消');
        if (this._fatalError) throw this._fatalError;
        let socket;
        try {
          socket = await connectTcp(port, 2000);
          const meta = await readExactly(socket, 65, 3000);
          // 1 dummy byte + 64-byte device name (no codec when video=false)
          const nameBuf = meta.subarray(1, 65);
          this.deviceName = proto.parseDeviceName(nameBuf);
          socket.setNoDelay(true);
          socket.on('error', (e) => this._log('control socket error:', e.message));
          socket.on('close', () => { if (!this.stopping) this._log('control socket closed'); });
          this.socket = socket;
          this.started = true;
          this._log('control-only ready, device', this.deviceName);
          return { deviceName: this.deviceName };
        } catch (e) {
          lastError = e;
          if (socket) { try { socket.destroy(); } catch (e2) { /* ignore */ } }
        }
        await sleep(150);
      }
      throw new Error('连接 scrcpy 控制通道超时' + (lastError ? ': ' + lastError.message : ''));
    } catch (e) {
      await this.stop();
      throw e;
    }
  }

  sendControl(msg) {
    if (!this.socket || this.socket.destroyed || !this.socket.writable) {
      return { ok: false, error: 'control socket not connected' };
    }
    let buf;
    try {
      switch (msg && msg.type) {
        case 'touch': buf = proto.encodeTouch(mapPositionToDevice(msg, this.screenSize)); break;
        case 'key': buf = proto.encodeKey(msg); break;
        case 'scroll': buf = proto.encodeScroll(mapPositionToDevice(msg, this.screenSize)); break;
        case 'backOrScreenOn': buf = proto.encodeBackOrScreenOn(msg.action || 0); break;
        case 'power': buf = proto.encodeSetDisplayPower(!!msg.on); break;
        case 'rotate': buf = proto.encodeRotateDevice(); break;
        case 'text': buf = proto.encodeText(msg.text || ''); break;
        default: return { ok: false, error: 'unknown control message: ' + (msg && msg.type) };
      }
      this.socket.write(buf);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    if (this.socket) {
      try { this.socket.destroy(); } catch (e) { /* ignore */ }
      this.socket = null;
    }
    if (this.proc) {
      try { this.proc.kill(); } catch (e) { /* ignore */ }
      this.proc = null;
    }
    if (this.forwardPort) {
      const port = this.forwardPort;
      this.forwardPort = 0;
      await this._removeForward(port);
    }
  }
}

module.exports = { ScrcpyControlSession, readExactly, mapPositionToDevice };
