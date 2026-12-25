/**
 * screenrecord.cjs — video fallback for devices where scrcpy's Java
 * MediaCodec path fails (e.g. Hisense VIDAA Android 11: vendor MediaCodec
 * sets sys.his.mm.appname from /proc/self/cmdline, whose NUL bytes are invalid
 * UTF-8, so MediaCodec.<init> throws "failed to set system property").
 *
 * Video: `adb exec-out screenrecord --output-format=h264 --size WxH
 *         --bit-rate N --time-limit 170 -` -> raw Annex B H.264 -> AnnexBParser
 *         -> same `session` / `config` / `data` events as ScrcpySession
 *         (~30fps on VIDAA_TV 1080p, first frame ~400ms).
 * Control: companion scrcpy server in control-only mode (`video=false`, no
 *          MediaCodec) gives low-latency INJECT_* events; if that is
 *          unavailable, fall back to `adb shell input` (AdbInputController).
 */
'use strict';

const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const proto = require('./protocol.cjs');
const { AnnexBParser } = require('./annexb.cjs');
const { AdbInputController, parseWmSize } = require('./adb-input.cjs');
const { ScrcpyControlSession } = require('./control-session.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SR_TIME_LIMIT_SEC = 170; // device screenrecord max is 180s; restart before limit

function computeVideoSize(screen, maxSize) {
  let w = Number(screen && screen.width) || 1920;
  let h = Number(screen && screen.height) || 1080;
  const max = Number(maxSize) || 0;
  if (max > 0 && Math.max(w, h) > max) {
    const scale = max / Math.max(w, h);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }
  w = Math.max(2, w - (w % 2));
  h = Math.max(2, h - (h % 2));
  return { width: w, height: h };
}

function execAdb(adbPath, args, timeout = 10000) {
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

class ScreenRecordSession extends EventEmitter {
  constructor({
    adbPath,
    serial,
    serverPath,
    options = {},
    log,
    createControlSession,
    execFileImpl,
  }) {
    super();
    this.adbPath = adbPath;
    this.serial = serial;
    this.serverPath = serverPath;
    this.options = options;
    this.log = log || (() => {});
    this.createControlSession = createControlSession || null;
    this.execFileImpl = execFileImpl || execFile;
    this.proc = null;
    this.control = null;
    this.input = null;
    this.screenSize = null;
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.codecString = 'avc1.42E01E';
    this.lastConfig = null;
    this.lastKeyframe = null;
    this.started = false;
    this.stopping = false;
    this.info = null;
    this._restartTimer = null;
    this._restartFailures = 0;
    this._sessionEmitted = false;
    this._controlRestarting = false;
  }

  _log(...args) {
    try { this.log('[screenrecord:' + this.serial + ']', ...args); } catch (e) { /* ignore */ }
  }

  _emit(ev) {
    this.emit('event', ev);
  }

  async _adb(args, timeout = 10000) {
    return new Promise((resolve, reject) => {
      this.execFileImpl(this.adbPath, ['-s', this.serial, ...args], {
        timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      }, (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || stdout || err.message || '').toString().trim();
          reject(new Error(detail || err.message));
        } else {
          resolve((stdout || '').toString());
        }
      });
    });
  }

  async detectScreenSize() {
    try {
      const out = await this._adb(['shell', 'wm', 'size'], 5000);
      const size = parseWmSize(out);
      if (size) return size;
    } catch (e) {
      this._log('wm size failed:', e.message);
    }
    return { width: 1920, height: 1080 };
  }

  async _startControl() {
    if (!this.serverPath) return;
    try {
      const control = this.createControlSession
        ? this.createControlSession({ screenSize: this.screenSize })
        : new ScrcpyControlSession({
            adbPath: this.adbPath,
            serial: this.serial,
            serverPath: this.serverPath,
            log: this.log,
            // control-only server 直接按设备像素注入坐标; 传入 wm size 让
            // 发送前把 720p/1080p 流坐标映射到设备坐标(与 adb-input 一致)。
            screenSize: this.screenSize,
          });
      await control.start();
      if (this.stopping) {
        try { await control.stop(); } catch (e) { /* ignore */ }
        return;
      }
      this.control = control;
      this._log('control-only scrcpy ready');
    } catch (e) {
      this._log('control-only scrcpy unavailable, using adb input:', e.message);
      this.control = null;
    }
  }

  /** 控制通道断开后后台重建 control-only 会话（不阻塞当前事件，当前事件回退 adb input）。 */
  _scheduleControlRestart() {
    if (this.stopping || this._controlRestarting || !this.serverPath) return;
    this._controlRestarting = true;
    const old = this.control;
    this.control = null;
    Promise.resolve(old && typeof old.stop === 'function' ? old.stop() : null)
      .catch(() => {})
      .then(async () => {
        if (this.stopping) return;
        try {
          await this._startControl();
        } catch (e) { /* _startControl already logs */ }
      })
      .finally(() => { this._controlRestarting = false; });
  }

  _spawnOnce() {
    return new Promise((resolve, reject) => {
      const bitrate = Math.max(100000, Number(this.options.videoBitRate) || 4000000);
      const args = [
        '-s', this.serial, 'exec-out', 'screenrecord',
        '--output-format=h264',
        '--size', `${this.videoWidth}x${this.videoHeight}`,
        '--bit-rate', String(bitrate),
        '--time-limit', String(SR_TIME_LIMIT_SEC),
        '-',
      ];
      this._log('spawn', args.slice(3).join(' '));
      const proc = spawn(this.adbPath, args, { windowsHide: true });
      this.proc = proc;
      let settled = false;
      let stderr = '';
      let timer = null;
      const settle = (err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (err) reject(err); else resolve();
      };
      const parser = new AnnexBParser({
        onConfig: (cfg) => {
          this.lastConfig = cfg;
          this.codecString = proto.spsToCodecString(cfg);
          if (!this._sessionEmitted) {
            this._sessionEmitted = true;
            this._emit({ type: 'session', width: this.videoWidth, height: this.videoHeight });
          }
          this._emit({ type: 'config', data: cfg, codec: this.codecString });
        },
        onFrame: (frame) => {
          if (!this._sessionEmitted) {
            this._sessionEmitted = true;
            this._emit({ type: 'session', width: this.videoWidth, height: this.videoHeight });
          }
          if (frame.keyframe) this.lastKeyframe = { data: frame.data, pts: frame.pts };
          this._emit({ type: 'data', keyframe: frame.keyframe, pts: frame.pts, data: frame.data, codec: this.codecString });
          if (!settled) {
            this._restartFailures = 0;
            settle();
          }
        },
      });
      // 这台电视 screenrecord 只在画面变化时出帧: 静态画面起流可能长时间没有首帧,
      // 只要采集进程还活着就不能当失败(否则静态起流会误报「投屏失败/重试」)。
      // 给 1.5s 首帧窗口; 无帧但进程存活 → 视为已启动, 等画面变化后由 parser 继续发帧。
      timer = setTimeout(() => {
        if (this.proc === proc && !this.stopping && proc.exitCode === null && proc.signalCode === null) {
          this._log('screenrecord alive, no frame yet (static screen), continuing');
          settle();
          return;
        }
        try { proc.kill(); } catch (e) { /* ignore */ }
        settle(new Error('screenrecord 启动超时 (未收到视频帧)'));
      }, 1500);
      proc.stdout.on('data', (d) => parser.push(d));
      proc.stderr.on('data', (d) => { stderr += d.toString(); });
      proc.on('error', (e) => {
        if (this.proc === proc) this.proc = null;
        settle(e);
      });
      proc.on('exit', (code) => {
        try { parser.flush(); } catch (e) { /* ignore */ }
        if (this.proc === proc) this.proc = null;
        if (!settled) {
          const detail = stderr.trim() ? ': ' + stderr.trim().slice(-200) : '';
          settle(new Error(`screenrecord 退出 (code ${code})${detail}`));
          return;
        }
        if (!this.stopping && this.started) {
          // 170s time-limit reached or encoder stopped: restart transparently.
          this._log('screenrecord exited (code', code, '), restarting');
          this._scheduleRestart(200);
        }
      });
    });
  }

  _scheduleRestart(delayMs) {
    if (this.stopping) return;
    if (this._restartTimer) clearTimeout(this._restartTimer);
    this._restartTimer = setTimeout(async () => {
      this._restartTimer = null;
      if (this.stopping) return;
      try {
        await this._spawnOnce();
        this._log('screenrecord restarted');
      } catch (e) {
        this._restartFailures += 1;
        this._log('screenrecord restart failed:', e.message);
        if (this._restartFailures >= 5) {
          this._emit({ type: 'error', error: 'screenrecord 重启失败: ' + e.message });
        } else {
          this._scheduleRestart(Math.min(2000, 400 * this._restartFailures));
        }
      }
    }, delayMs);
  }

  async start() {
    if (this.started) return this.info;
    if (this.stopping) throw new Error('已取消');
    this._log('starting');
    this.screenSize = await this.detectScreenSize();
    const size = computeVideoSize(this.screenSize, this.options.maxSize);
    this.videoWidth = size.width;
    this.videoHeight = size.height;
    this._sessionEmitted = false;
    this._restartFailures = 0;
    // 立刻广播逻辑分辨率：静态画面起流时 screenrecord 可能长时间不出帧，
    // 渲染端必须先用该尺寸做坐标换算，否则点击会因 size=0 被丢弃。
    this._sessionEmitted = true;
    this._emit({ type: 'session', width: this.videoWidth, height: this.videoHeight });

    const controlPromise = this._startControl();
    try {
      await this._spawnOnce();
    } catch (e) {
      await this.stop();
      throw e;
    }
    this.started = true;
    this.info = {
      deviceName: (this.control && this.control.deviceName) || '',
      codec: this.codecString,
      width: this.videoWidth,
      height: this.videoHeight,
      mode: 'screenrecord',
    };
    // Give the control companion a short chance to come up before returning;
    // it keeps initializing in the background if slower than this.
    await Promise.race([controlPromise, sleep(2500)]);
    if (this.control && this.control.deviceName && !this.info.deviceName) {
      this.info.deviceName = this.control.deviceName;
    }
    return this.info;
  }

  getBootstrap() {
    return {
      ok: !!this.started,
      codec: this.codecString,
      width: this.videoWidth,
      height: this.videoHeight,
      config: this.lastConfig,
      keyframe: this.lastKeyframe,
    };
  }

  sendControl(msg) {
    if (this.control && typeof this.control.sendControl === 'function') {
      const r = this.control.sendControl(msg);
      if (r && r.ok) return r;
      // control socket 已断（例如 control-only server 退出）：后台重建，避免之后所有点击
      // 都静默落到 0.5–1s 的 adb input 上（表现为点击很卡）。
      this._scheduleControlRestart();
    }
    if (!this.input) {
      this.input = new AdbInputController({
        adbPath: this.adbPath,
        serial: this.serial,
        screenSize: this.screenSize,
        log: this.log,
      });
    }
    return this.input.handle(msg);
  }

  /** screenrecord 采集进程是否存活(重启间隙为 false, 看门狗连续确认才判中断) */
  isCaptureAlive() {
    const p = this.proc;
    return !!(this.started && !this.stopping && p && p.exitCode === null && p.signalCode === null && !p.killed);
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    this._log('stopping');
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    if (this.proc) {
      try { this.proc.kill(); } catch (e) { /* ignore */ }
      this.proc = null;
    }
    if (this.control) {
      const c = this.control;
      this.control = null;
      try { await c.stop(); } catch (e) { /* ignore */ }
    }
    // Local adb child kill does not always terminate device-side screenrecord.
    try {
      await this._adb(['shell', 'pkill', '-x', 'screenrecord'], 3000);
    } catch (e) { /* best effort */ }
    this._emit({ type: 'closed' });
  }
}

module.exports = { ScreenRecordSession, computeVideoSize, SR_TIME_LIMIT_SEC };
