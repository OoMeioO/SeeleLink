/**
 * session.cjs — 一个设备一条 scrcpy 会话(视频 + 控制)
 *
 * 流程(已在 Android 12 TV 上实测):
 *   adb push scrcpy-server → adb forward tcp:0 localabstract:scrcpy_<scid>
 *   → adb shell CLASSPATH=... app_process / com.genymobile.scrcpy.Server 4.1 ...
 *   → 连视频 socket(读 1 字节 dummy) → 连控制 socket
 *   → 读 64 字节设备名 + u32 codec → 12 字节包头循环
 *
 * 注意: server 会先 accept video/audio/control 三个连接, 再发设备名。
 *       audio=false 时第二个连接就是 control, 必须连上才能读到设备名。
 */
'use strict';

const { spawn, execFile } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const { EventEmitter } = require('events');
const proto = require('./protocol.cjs');
const { AdbInputController, parseWmSize } = require('./adb-input.cjs');
const { ScreenRecordSession } = require('./screenrecord.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// scrcpy 只在画面变化时发帧:静止画面(电视停在同一个界面)可能几十秒甚至
// 几分钟没有任何数据。30s 读超时会把健康会话误杀成"连接异常",所以只保留
// 一个很长的空闲兜底;真正的断线由 socket close/error 立即感知。
const VIDEO_IDLE_TIMEOUT = 10 * 60 * 1000;

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message || `timeout after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function execAdb(adbPath, args, timeout = 20000) {
  return new Promise((resolve, reject) => {
    execFile(adbPath, args, { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || stdout || err.message || '').toString().trim();
        reject(new Error(detail || err.message));
      } else {
        resolve((stdout || '').toString());
      }
    });
  });
}

/**
 * 多显示器电视(如内置屏 + HDMI)上,display 0 可能是 OFF,
 * 直接抓 display 0 会得到全黑/无帧。这里从 dumpsys display 里
 * 找第一个 state=ON 且非 VIRTUAL 的显示 id;找不到就回退 undefined(display 0)。
 */
function parseActiveDisplay(out) {
  const blocks = String(out || '').split(/\n\s{2}Display \d+:/).slice(1);
  const list = [];
  for (const block of blocks) {
    const idM = /mDisplayId=(\d+)/.exec(block);
    const infoM = /mBaseDisplayInfo=DisplayInfo\{[^\n]*?\bstate (ON|OFF|UNKNOWN)[^\n]*?\btype (INTERNAL|EXTERNAL|VIRTUAL)/.exec(block);
    if (idM && infoM) list.push({ id: Number(idM[1]), state: infoM[1], type: infoM[2] });
  }
  const active = list.find((c) => c.state === 'ON' && c.type !== 'VIRTUAL') || list.find((c) => c.state === 'ON');
  return active ? active.id : undefined;
}

async function detectActiveDisplay(adbPath, serial, log) {
  try {
    const out = await execAdb(adbPath, ['-s', serial, 'shell', 'dumpsys', 'display'], 15000);
    const id = parseActiveDisplay(out);
    if (id !== undefined) log('active display', id);
    return id;
  } catch (e) {
    log('detect display failed:', e.message);
    return undefined;
  }
}

/**
 * 按块缓冲的精确读取器。视频帧可达几百 KB, 用块队列 + 一次拷贝,
 * 避免 Buffer.concat 在 30fps 下反复搬大 buffer。
 */
class ByteReader {
  constructor(socket) {
    this.socket = socket;
    this.chunks = [];
    this.length = 0;
    this.error = null;
    this.ended = false;
    this.waiters = [];
    this._onData = (d) => { this.chunks.push(d); this.length += d.length; this._flush(); };
    this._onError = (e) => { this.error = e; this._flush(); };
    this._onEnd = () => { this.ended = true; this._flush(); };
    socket.on('data', this._onData);
    socket.on('error', this._onError);
    socket.on('end', this._onEnd);
    socket.on('close', this._onEnd);
  }

  _flush() {
    while (this.waiters.length) {
      const w = this.waiters[0];
      if (this.length >= w.n) {
        this.waiters.shift();
        w.resolve(this._read(w.n));
      } else if (this.error) {
        this.waiters.shift();
        w.reject(this.error);
      } else if (this.ended) {
        this.waiters.shift();
        w.reject(new Error('socket closed'));
      } else {
        break;
      }
    }
  }

  _read(n) {
    const out = Buffer.allocUnsafe(n);
    let off = 0;
    while (off < n) {
      const c = this.chunks[0];
      const take = Math.min(c.length, n - off);
      c.copy(out, off, 0, take);
      off += take;
      if (take === c.length) this.chunks.shift();
      else this.chunks[0] = c.subarray(take);
    }
    this.length -= n;
    return out;
  }

  read(n) {
    if (this.error) return Promise.reject(this.error);
    if (this.length >= n) return Promise.resolve(this._read(n));
    if (this.ended) return Promise.reject(new Error('socket closed'));
    return new Promise((resolve, reject) => this.waiters.push({ n, resolve, reject }));
  }

  destroy() {
    this.socket.removeListener('data', this._onData);
    this.socket.removeListener('error', this._onError);
    this.socket.removeListener('end', this._onEnd);
    this.socket.removeListener('close', this._onEnd);
    for (const w of this.waiters) w.reject(new Error('reader destroyed'));
    this.waiters = [];
    this.chunks = [];
    this.length = 0;
  }
}

function connectTcp(port, timeout = 5000) {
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

class ScrcpySession extends EventEmitter {
  constructor({ adbPath, serial, serverPath, options = {}, log }) {
    super();
    this.adbPath = adbPath;
    this.serial = serial;
    this.serverPath = serverPath;
    this.remotePath = proto.DEFAULT_REMOTE_PATH;
    this.options = options;
    this.log = log || (() => {});
    // scrcpy server 用 Integer.parseInt(scid, 16) 解析, 必须 <= 0x7fffffff
    this.scid = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0');
    this.forwardPort = 0;
    this.proc = null;
    this.videoSocket = null;
    this.videoReader = null;
    this.controlSocket = null;
    this._fallbackInput = null;
    this._screenSize = null;
    this.started = false;
    this.stopping = false;
    this.info = null;
    this.codecString = 'avc1.42E01E';
    // 最近一次 config / 关键帧: 渲染端晚订阅时用它补发, 避免错过 SPS/PPS
    this.lastConfig = null;
    this.lastKeyframe = null;
    this._serverLines = [];
    this._fatalError = null;
    this._firstSession = null;
  }

  _log(...args) {
    try { this.log('[scrcpy:' + this.serial + ']', ...args); } catch (e) { /* ignore */ }
  }

  _emit(event) {
    this.emit('event', event);
  }

  _fail(err) {
    if (this._fatalError) return;
    this._fatalError = err instanceof Error ? err : new Error(String(err));
    this._log('fatal:', this._fatalError.message);
    if (this._firstSession) {
      this._firstSession.reject(this._fatalError);
      this._firstSession = null;
    }
    this._emit({ type: 'error', error: this._fatalError.message });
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
      this._log('pushing server', this.serverPath, '->', this.remotePath);
      await this._adb(['push', this.serverPath, this.remotePath], 60000);
    }
  }

  async _forward() {
    const out = await this._adb(['forward', 'tcp:0', `localabstract:scrcpy_${this.scid}`], 10000);
    const port = parseInt(out.trim(), 10);
    if (!port) throw new Error('adb forward 失败: ' + out.trim());
    this._log('forward port', port);
    return port;
  }

  /** 删除 forward 规则;adb server 忙时重试一次,避免规则泄漏。 */
  async _removeForward(port) {
    if (!port) return;
    const args = ['-s', this.serial, 'forward', '--remove', `tcp:${port}`];
    try {
      await execAdb(this.adbPath, args, 10000);
    } catch (e) {
      try { await execAdb(this.adbPath, args, 10000); }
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
      ...proto.buildServerArgs({ scid: this.scid, ...this.options }),
    ];
    this._log('spawn server', args.slice(4).join(' '));
    this.proc = spawn(this.adbPath, args, { windowsHide: true });
    const onData = (d) => {
      const text = d.toString();
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        this._serverLines.push(line);
        if (this._serverLines.length > 60) this._serverLines.shift();
        this._log('server:', line);
      }
    };
    this.proc.stdout.on('data', onData);
    this.proc.stderr.on('data', onData);
    this.proc.on('error', (e) => this._fail(e));
    this.proc.on('exit', (code) => {
      if (this.stopping) return;
      const tail = this._serverLines.slice(-3).join(' | ');
      const all = this._serverLines.join('\n');
      const hint = /failed to set system property/i.test(all)
        ? ' [MediaCodec failed to set system property]'
        : '';
      this._fail(new Error(`scrcpy server 退出 (code ${code})${hint}${tail ? ': ' + tail : ''}`));
    });
  }

  async _connectVideo() {
    const deadline = Date.now() + 15000;
    let lastError = null;
    while (Date.now() < deadline) {
      if (this._fatalError) throw this._fatalError;
      if (this.stopping) throw new Error('已取消');
      let socket;
      try {
        socket = await connectTcp(this.forwardPort, 3000);
        try { socket.setNoDelay(true); } catch (e) { /* ignore */ }
        const reader = new ByteReader(socket);
        try {
          // dummy byte: adb forward 的本地连接会立即成功, 收到它才说明
          // 真的连到了设备端的 scrcpy server。TV 上 app_process 启动较慢,
          // 800ms 偶尔不够会导致误重连(第二次连接可能被当成 control),
          // 这里放宽到 2s;整体仍有 15s 的重试窗口。
          await withTimeout(reader.read(1), 2000, 'dummy byte timeout');
          this._log('video socket ready');
          return { socket, reader };
        } catch (e) {
          reader.destroy();
          socket.destroy();
          lastError = e;
        }
      } catch (e) {
        lastError = e;
        if (socket) socket.destroy();
      }
      await sleep(150);
    }
    throw new Error('连接 scrcpy 视频流超时' + (lastError ? ': ' + lastError.message : ''));
  }

  async _connectControl() {
    const socket = await connectTcp(this.forwardPort, 5000);
    try { socket.setNoDelay(true); } catch (e) { /* ignore */ }
    socket.on('error', (e) => this._log('control socket error:', e.message));
    socket.on('close', () => {
      if (!this.stopping) this._log('control socket closed');
    });
    this._log('control socket ready');
    return socket;
  }

  _readVideo(n, timeout = 10000) {
    return withTimeout(this.videoReader.read(n), timeout, `读取视频流超时 (${n} bytes)`);
  }

  async _loop() {
    try {
      for (;;) {
        const header = await this._readVideo(12, VIDEO_IDLE_TIMEOUT);
        const pkt = proto.parsePacketHeader(header);
        if (pkt.type === 'session') {
          this._log('session', pkt.width + 'x' + pkt.height);
          this._emit({ type: 'session', width: pkt.width, height: pkt.height, clientResize: pkt.clientResize });
          if (this._firstSession) {
            this._firstSession.resolve({ width: pkt.width, height: pkt.height });
            this._firstSession = null;
          }
          continue;
        }
        const data = await this._readVideo(pkt.size, 30000);
        if (pkt.type === 'config') {
          this.lastConfig = data;
          this.codecString = proto.spsToCodecString(data);
          this._emit({ type: 'config', data, codec: this.codecString });
        } else {
          if (pkt.keyframe) this.lastKeyframe = { data, pts: pkt.pts };
          this._emit({ type: 'data', keyframe: pkt.keyframe, pts: pkt.pts, data, codec: this.codecString });
        }
      }
    } catch (e) {
      if (!this.stopping) this._fail(e);
    }
  }

  async start() {
    if (this.started) return this.info;
    if (this.stopping) throw new Error('已取消');
    this._log('starting');

    const sdkOut = await this._adb(['shell', 'getprop', 'ro.build.version.sdk'], 10000);
    const sdk = parseInt(sdkOut.trim(), 10);
    if (!(sdk >= 21)) {
      throw new Error(`设备 Android API ${sdk || '?'} 过低, scrcpy 需要 5.0+ (API 21)`);
    }

    await this._ensureServer();
    if (this.stopping) throw new Error('已取消');
    // 未显式指定 display_id 时,自动选当前 ON 的显示(USB TV 的 display 0 可能关着)
    if (this.options.displayId === undefined) {
      const displayId = await detectActiveDisplay(this.adbPath, this.serial, this._log);
      if (displayId !== undefined) this.options.displayId = displayId;
    }
    this.forwardPort = await this._forward();
    // 启动过程中用户已经 stop:刚创建的 forward 必须自己删掉,否则规则泄漏
    if (this.stopping) {
      await this._removeForward(this.forwardPort);
      this.forwardPort = 0;
      throw new Error('已取消');
    }
    this._spawnServer();
    if (this.stopping) {
      try { if (this.proc) this.proc.kill(); } catch (e) { /* ignore */ }
      this.proc = null;
      throw new Error('已取消');
    }

    const video = await this._connectVideo();
    if (this.stopping) {
      try { video.reader.destroy(); } catch (e) { /* ignore */ }
      try { video.socket.destroy(); } catch (e) { /* ignore */ }
      throw new Error('已取消');
    }
    this.videoSocket = video.socket;
    this.videoReader = video.reader;

    // 关键: 先连 control, server 才会发设备名
    this.controlSocket = await this._connectControl();
    if (this.stopping) {
      try { this.controlSocket.destroy(); } catch (e) { /* ignore */ }
      this.controlSocket = null;
      throw new Error('已取消');
    }

    let nameBuf;
    try {
      nameBuf = await this._readVideo(64, 8000);
    } catch (e) {
      // Server may have crashed in MediaCodec after accepting the sockets.
      // Wait briefly for its stderr lines so the caller gets a useful reason.
      await sleep(150);
      const all = this._serverLines.join('\n');
      if (/failed to set system property/i.test(all)) {
        throw new Error('设备 MediaCodec 限制: failed to set system property');
      }
      throw e;
    }
    const deviceName = proto.parseDeviceName(nameBuf);
    let codecBuf;
    try {
      codecBuf = await this._readVideo(4, 8000);
    } catch (e) {
      await sleep(150);
      const all = this._serverLines.join('\n');
      if (/failed to set system property/i.test(all)) {
        throw new Error('设备 MediaCodec 限制: failed to set system property');
      }
      throw e;
    }
    const codecId = codecBuf.readUInt32BE(0);
    const codec = proto.codecName(codecId) || 'unknown';
    this._log('device', deviceName, 'codec', codec);

    if (this.stopping) throw new Error('已取消');
    const firstSession = new Promise((resolve, reject) => {
      this._firstSession = { resolve, reject };
    });
    this._loop();
    const size = await withTimeout(firstSession, 10000, '等待视频流超时');

    if (this.stopping) throw new Error('已取消');
    this.started = true;
    this.info = { deviceName, codec, width: size.width, height: size.height, mode: 'scrcpy' };
    return this.info;
  }

  /** 渲染端订阅后补发最近的 config + 关键帧(启动/重连时避免黑屏等待) */
  getBootstrap() {
    return {
      ok: !!this.started,
      codec: this.codecString,
      config: this.lastConfig,
      keyframe: this.lastKeyframe,
    };
  }

  sendControl(msg) {
    if (this.controlSocket && !this.controlSocket.destroyed && this.controlSocket.writable) {
      let buf;
      try {
        switch (msg && msg.type) {
          case 'touch': buf = proto.encodeTouch(msg); break;
          case 'key': buf = proto.encodeKey(msg); break;
          case 'scroll': buf = proto.encodeScroll(msg); break;
          case 'backOrScreenOn': buf = proto.encodeBackOrScreenOn(msg.action || 0); break;
          case 'power': buf = proto.encodeSetDisplayPower(!!msg.on); break;
          case 'rotate': buf = proto.encodeRotateDevice(); break;
          case 'text': buf = proto.encodeText(msg.text || ''); break;
          default: return { ok: false, error: 'unknown control message: ' + (msg && msg.type) };
        }
        this.controlSocket.write(buf);
        return { ok: true };
      } catch (e) {
        this._log('control write failed, falling back to adb input:', e.message);
      }
    }
    // Control socket broken/missing: transparent adb input fallback so key
    // presses and taps still work instead of silently disappearing.
    if (!this._fallbackInput) {
      this._fallbackInput = new AdbInputController({
        adbPath: this.adbPath,
        serial: this.serial,
        resolveScreenSize: async () => {
          if (this._screenSize) return this._screenSize;
          try {
            const out = await this._adb(['shell', 'wm', 'size'], 5000);
            this._screenSize = parseWmSize(out);
          } catch (e) { /* ignore */ }
          return this._screenSize;
        },
        log: this.log,
      });
    }
    this._fallbackInput.handle(msg).catch((e) => this._log('adb input fallback error:', e.message));
    return { ok: true, fallback: true };
  }

  /** 视频 socket 是否仍存活(看门狗用) */
  isCaptureAlive() {
    return !!(this.started && !this.stopping && this.videoSocket && !this.videoSocket.destroyed);
  }

  async stop(options = {}) {
    if (this.stopping) return;
    this.stopping = true;
    this._log('stopping');
    if (this.videoReader) {
      try { this.videoReader.destroy(); } catch (e) { /* ignore */ }
      this.videoReader = null;
    }
    if (this.videoSocket) {
      try { this.videoSocket.destroy(); } catch (e) { /* ignore */ }
      this.videoSocket = null;
    }
    if (this.controlSocket) {
      try { this.controlSocket.destroy(); } catch (e) { /* ignore */ }
      this.controlSocket = null;
    }
    if (this.proc) {
      try { this.proc.kill(); } catch (e) { /* ignore */ }
      this.proc = null;
    }
    if (this.forwardPort) {
      const port = this.forwardPort;
      this.forwardPort = 0;
      const args = ['-s', this.serial, 'forward', '--remove', `tcp:${port}`];
      if (options.sync) {
        // will-quit 里异步清理来不及执行, 保留同步路径
        try {
          const { execFileSync } = require('child_process');
          execFileSync(this.adbPath, args, { timeout: 8000, windowsHide: true, stdio: 'ignore' });
        } catch (e) {
          this._log('forward cleanup (sync) failed:', e.message);
        }
      } else {
        // 正常 stop 用异步: 不阻塞主线程; adb server 忙时重试一次,避免 forward 泄漏
        await this._removeForward(port);
      }
    }
    this._emit({ type: 'closed' });
  }
}

class ScrcpyManager {
  constructor({ getAdbPath, getServerPath, log, onEvent, createSession, createFallbackSession }) {
    this.getAdbPath = getAdbPath;
    this.getServerPath = getServerPath;
    this.log = log || (() => {});
    this.onEvent = onEvent || (() => {});
    this.createSession = createSession || null;
    this.createFallbackSession = createFallbackSession || null;
    this.sessions = new Map();
    // 每个设备当前会话的原始帧统计(看门狗用: 区分静态画面 vs 有原始帧但 UI 不更新)
    this.health = new Map();
  }

  _attach(deviceId, session) {
    // Do not forward events until the session is actually chosen/started:
    // a failed scrcpy attempt must not push an error frame to the renderer
    // right before the screenrecord fallback succeeds.
    session._forwardEvents = false;
    this.sessions.set(deviceId, session);
    this.health.set(deviceId, { rawFrames: 0, lastRawFrameAt: 0, attachedAt: Date.now() });
    session.on('event', (ev) => {
      // 会话已经停止/被替换时不再向外发
      if (this.sessions.get(deviceId) !== session) return;
      if (session._forwardEvents !== false) {
        if (ev.type === 'data') {
          const h = this.health.get(deviceId);
          if (h) {
            h.rawFrames += 1;
            h.lastRawFrameAt = Date.now();
          }
        }
        this.onEvent(deviceId, ev);
      }
      if (ev.type === 'error' || ev.type === 'closed') {
        // 旧会话被新会话替换后,它的 closed/error 不能把新会话从 map 里删掉
        if (this.sessions.get(deviceId) === session) this.sessions.delete(deviceId);
      }
    });
    return () => { session._forwardEvents = true; };
  }

  async start(deviceId, options = {}) {
    if (!deviceId) return { ok: false, error: 'deviceId required' };
    await this.stop(deviceId);

    const adbPath = this.getAdbPath();
    if (!adbPath) return { ok: false, error: '找不到 adb' };
    const serverPath = this.getServerPath();
    if (!serverPath || !fs.existsSync(serverPath)) {
      return { ok: false, error: 'scrcpy-server 不存在: ' + (serverPath || '(empty)') };
    }

    const sessionOptions = {
      maxSize: Number(options.maxSize) || 0,
      maxFps: Number(options.maxFps) || 0,
      videoBitRate: Number(options.videoBitRate) || 0,
      videoCodec: options.videoCodec || 'h264',
      logLevel: options.logLevel || 'info',
      displayId: options.displayId !== undefined && options.displayId !== null
        ? Number(options.displayId)
        : undefined,
    };
    const session = this.createSession
      ? this.createSession({ adbPath, serial: deviceId, serverPath, options: sessionOptions, log: this.log })
      : new ScrcpySession({
      adbPath,
      serial: deviceId,
      serverPath,
      options: sessionOptions,
      log: this.log,
    });
    const enableForward = this._attach(deviceId, session);

    try {
      const info = await session.start();
      // 启动期间被另一个 start() 替换:旧会话自己收尾,不要返回 ok 让调用方误以为在用旧会话
      if (this.sessions.get(deviceId) !== session) {
        try { await session.stop(); } catch (err) { /* ignore */ }
        return { ok: false, error: '投屏会话已被新的启动请求替换' };
      }
      enableForward();
      return { ok: true, ...info, mode: info.mode || 'scrcpy' };
    } catch (e) {
      if (this.sessions.get(deviceId) === session) this.sessions.delete(deviceId);
      try { await session.stop(); } catch (err) { /* ignore */ }
      const scrcpyError = e.message || String(e);
      const noFallback = options.fallback === false
        || /已取消|deviceId required|找不到 adb|scrcpy-server 不存在|已被新的启动请求替换/.test(scrcpyError);
      if (noFallback) return { ok: false, error: scrcpyError };

      // scrcpy video failed (e.g. Hisense VIDAA MediaCodec property crash):
      // fall back to screenrecord raw H.264 + control-only scrcpy/adb input.
      this.log('[scrcpy] full session failed, trying screenrecord fallback:', scrcpyError);
      const fallback = this.createFallbackSession
        ? this.createFallbackSession({ adbPath, serial: deviceId, serverPath, options: sessionOptions, log: this.log })
        : new ScreenRecordSession({
            adbPath,
            serial: deviceId,
            serverPath,
            options: sessionOptions,
            log: this.log,
          });
      const enableFallbackForward = this._attach(deviceId, fallback);
      try {
        const info = await fallback.start();
        if (this.sessions.get(deviceId) !== fallback) {
          try { await fallback.stop(); } catch (err) { /* ignore */ }
          return { ok: false, error: '投屏会话已被新的启动请求替换' };
        }
        enableFallbackForward();
        return { ok: true, ...info, mode: info.mode || 'screenrecord', fallbackReason: scrcpyError };
      } catch (e2) {
        if (this.sessions.get(deviceId) === fallback) this.sessions.delete(deviceId);
        try { await fallback.stop(); } catch (err) { /* ignore */ }
        return { ok: false, error: `scrcpy 失败: ${scrcpyError}; screenrecord 回退失败: ${e2.message}` };
      }
    }
  }

  async stop(deviceId) {
    const session = this.sessions.get(deviceId);
    if (!session) return { ok: true };
    this.sessions.delete(deviceId);
    this.health.delete(deviceId);
    await session.stop();
    return { ok: true };
  }

  sendControl(deviceId, msg) {
    const session = this.sessions.get(deviceId);
    if (!session) return { ok: false, error: 'not streaming' };
    return session.sendControl(msg);
  }

  getBootstrap(deviceId) {
    const session = this.sessions.get(deviceId);
    if (!session) return { ok: false, error: 'not streaming' };
    const boot = session.getBootstrap();
    if (session.info) {
      return { ...boot, width: session.info.width, height: session.info.height, mode: session.info.mode };
    }
    return boot;
  }

  status(deviceId) {
    const session = this.sessions.get(deviceId);
    if (!session || !session.info) return { ok: true, streaming: false };
    const h = this.health.get(deviceId) || { rawFrames: 0, lastRawFrameAt: 0 };
    let captureAlive;
    try {
      captureAlive = typeof session.isCaptureAlive === 'function' ? session.isCaptureAlive() : undefined;
    } catch (e) { captureAlive = false; }
    return {
      ok: true,
      streaming: true,
      ...session.info,
      mode: session.info.mode || 'scrcpy',
      rawFrames: h.rawFrames,
      lastRawFrameAt: h.lastRawFrameAt,
      captureAlive,
    };
  }

  stopAll() {
    for (const [deviceId, session] of this.sessions) {
      this.sessions.delete(deviceId);
      try { session.stop({ sync: true }); } catch (e) { /* ignore */ }
    }
  }
}

module.exports = { ScrcpySession, ScrcpyManager, ByteReader };
