/**
 * adb-tracker.cjs — adb server 设备变化长连接(host:track-devices)
 *
 * 轮询 `adb devices -l`(1s)能工作,但每次都要 spawn 一个 adb.exe,且最多
 * 有 1s 延迟。adb server 本身支持事件推送:
 *
 *   连接 127.0.0.1:5037 → 发 "host:track-devices-l"(长度前缀命令)
 *   ← "OKAY" + [4位十六进制长度 + 设备列表](连上立即推一次,之后每次变化再推)
 *
 * payload 与 `adb devices -l` 的行完全一致(去掉 "List of devices attached")。
 * Android Studio 用的就是这套(host:track-devices)。
 *
 * 设计:
 *   - 纯 Node net,无依赖,可在单测里用假 adb server 验证
 *   - 断线(adb kill-server / server 重启 / 驱动重启)自动重连,1s→5s 退避
 *   - 老版本 adb 不支持 -l 时,FAIL 后自动退回 host:track-devices(只有 id/state)
 *   - 两种 track 命令都被拒绝 → onFatal(),由上层永久回退轮询
 *   - 支持 ADB_SERVER_SOCKET=tcp:host:port(与 adb 官方环境变量一致)
 */

'use strict';

const net = require('net');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 5037;
const RETRY_MIN = 1000;
const RETRY_MAX = 5000;

/** 解析 `adb devices -l` 的行(或 host:track-devices 的短格式)。 */
function parseDeviceLines(text) {
  const list = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const state = parts[1];
    if (state !== 'device' && state !== 'offline' && state !== 'unauthorized') continue;
    const id = parts[0];
    const model = (parts.find(p => p.startsWith('model:')) || '').replace('model:', '') || undefined;
    const product = (parts.find(p => p.startsWith('product:')) || '').replace('product:', '') || undefined;
    list.push({ id, state, model, product });
  }
  return list;
}

/** 解析 ADB_SERVER_SOCKET("tcp:host:port" / "tcp:port") */
function parseServerSocket(raw) {
  const m = /^tcp:(?:([^:]+):)?(\d+)$/.exec(String(raw || '').trim());
  if (!m) return null;
  return { host: m[1] || DEFAULT_HOST, port: parseInt(m[2], 10) };
}

function encodeRequest(cmd) {
  const body = Buffer.from(cmd, 'utf8');
  return Buffer.concat([Buffer.from(body.length.toString(16).padStart(4, '0'), 'ascii'), body]);
}

class AdbTracker {
  /**
   * @param {object} opts
   * @param {string} [opts.host]
   * @param {number} [opts.port]
   * @param {(list: Array<{id:string,state:string,model?:string,product?:string}>) => void} [opts.onDevices]
   * @param {() => void} [opts.onConnect]
   * @param {(err: Error, info?: { fatal?: boolean }) => void} [opts.onError]
   * @param {(err: Error) => void} [opts.onFatal] 两种 track 命令都不支持
   * @param {(...args:any[]) => void} [opts.log]
   */
  constructor(opts = {}) {
    this.host = opts.host || DEFAULT_HOST;
    this.port = opts.port || DEFAULT_PORT;
    this.onDevices = opts.onDevices || (() => {});
    this.onConnect = opts.onConnect || (() => {});
    this.onError = opts.onError || (() => {});
    this.onFatal = opts.onFatal || (() => {});
    this.log = opts.log || (() => {});

    this.socket = null;
    this.connected = false;
    this.stopped = false;
    this.retryMs = RETRY_MIN;
    this._buf = Buffer.alloc(0);
    this._cmd = 'host:track-devices-l';
    this._triedShort = false;
    this._retryTimer = null;
  }

  start() {
    this.stopped = false;
    this._connect();
  }

  stop() {
    this.stopped = true;
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
    const s = this.socket;
    this.socket = null;
    this.connected = false;
    if (s) { try { s.destroy(); } catch (e) { /* ignore */ } }
  }

  _connect() {
    if (this.stopped) return;
    this._buf = Buffer.alloc(0);
    const s = net.createConnection({ host: this.host, port: this.port });
    this.socket = s;
    s.setNoDelay(true);
    s.on('connect', () => {
      this.log('[ADB] tracker connected, send ' + this._cmd);
      try { s.write(encodeRequest(this._cmd)); } catch (e) { /* close 会兜底 */ }
    });
    s.on('data', (chunk) => this._onData(chunk));
    s.on('error', (e) => {
      // 连接失败 / 中途出错:交给上层启用轮询兜底,close 里统一重连
      this.onError(e);
    });
    s.on('close', () => {
      if (this.stopped) return; // stop() 主动关闭,不要再触发兜底/重连
      const was = this.connected;
      this.connected = false;
      if (this.socket === s) this.socket = null;
      if (was) this.log('[ADB] tracker disconnected');
      // 通知上层启用轮询兜底(优雅断开时不会触发 error 事件)
      this.onError(new Error(was ? 'tracker disconnected' : 'tracker connection closed'));
      this._scheduleReconnect();
    });
  }

  _scheduleReconnect() {
    if (this.stopped || this._retryTimer) return;
    const delay = this.retryMs;
    this.retryMs = Math.min(RETRY_MAX, this.retryMs * 2);
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      this._connect();
    }, delay);
    if (typeof this._retryTimer.unref === 'function') this._retryTimer.unref();
  }

  _onData(chunk) {
    this._buf = Buffer.concat([this._buf, chunk]);
    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (!this.connected) {
        if (this._buf.length < 4) return;
        const status = this._buf.subarray(0, 4).toString('ascii');
        this._buf = this._buf.subarray(4);
        if (status === 'OKAY') {
          this.connected = true;
          this.retryMs = RETRY_MIN;
          this.onConnect();
          continue;
        }
        // FAIL + 4位十六进制长度 + 错误文本
        if (this._buf.length < 4) return;
        const len = parseInt(this._buf.subarray(0, 4).toString('ascii'), 16);
        if (!Number.isFinite(len)) { this._buf = Buffer.alloc(0); return; }
        if (this._buf.length < 4 + len) return;
        const msg = this._buf.subarray(4, 4 + len).toString('utf8');
        this._buf = this._buf.subarray(4 + len);
        const err = new Error('adb server rejected ' + this._cmd + ': ' + msg);
        this.log('[ADB] ' + err.message);
        if (this._cmd.endsWith('-l') && !this._triedShort) {
          // 老 platform-tools 不支持 track-devices-l → 退回短格式重连
          this._triedShort = true;
          this._cmd = 'host:track-devices';
          this.onError(err);
          try { this.socket && this.socket.destroy(); } catch (e) { /* ignore */ }
          return;
        }
        this.onError(err, { fatal: true });
        this.onFatal(err);
        this.stop();
        return;
      }
      // 数据帧:4位十六进制长度 + payload(可能是多条设备列表,逐帧解析)
      if (this._buf.length < 4) return;
      const len = parseInt(this._buf.subarray(0, 4).toString('ascii'), 16);
      if (!Number.isFinite(len)) { this._buf = Buffer.alloc(0); return; }
      if (this._buf.length < 4 + len) return;
      const payload = this._buf.subarray(4, 4 + len).toString('utf8');
      this._buf = this._buf.subarray(4 + len);
      this.onDevices(parseDeviceLines(payload));
    }
  }
}

module.exports = { AdbTracker, parseDeviceLines, parseServerSocket };