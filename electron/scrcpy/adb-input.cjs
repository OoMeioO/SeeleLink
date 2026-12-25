/**
 * adb-input.cjs — low-fidelity control fallback via `adb shell input`.
 *
 * Used when scrcpy's control socket is unavailable (or as the control
 * companion fallback in screenrecord mode). `input` spawns a Java process per
 * command on the device (~0.5-1s on Android TV), so gestures are coalesced:
 * a touch DOWN..MOVE..UP becomes one `input tap` (short) or one `input swipe`
 * (drag). Key events are sent on action DOWN only, because renderer sends
 * separate DOWN/UP messages while `input keyevent` is already a full press.
 */
'use strict';

const { execFile } = require('child_process');

/** Parse `wm size` output (prefers Override size when present). */
function parseWmSize(output) {
  const text = String(output || '');
  const override = /Override size:\s*(\d+)\s*x\s*(\d+)/i.exec(text);
  const physical = /Physical size:\s*(\d+)\s*x\s*(\d+)/i.exec(text);
  const m = override || physical;
  if (!m) return null;
  const width = parseInt(m[1], 10);
  const height = parseInt(m[2], 10);
  if (!(width > 0 && height > 0)) return null;
  return { width, height };
}

/** Escape text for `input text` (spaces must be %s; strip shell metacharacters). */
function escapeInputText(text) {
  return String(text || '')
    .replace(/%/g, '\\%')
    .replace(/ /g, '%s')
    .replace(/[\\'"`$&|;<>()*?[\]{}~#]/g, '');
}

class AdbInputController {
  constructor({
    adbPath,
    serial,
    screenSize = null,
    resolveScreenSize = null,
    execFileImpl = execFile,
    log = () => {},
    tapThreshold = 16,
    tapDurationMs = 350,
  } = {}) {
    this.adbPath = adbPath;
    this.serial = serial;
    this.screenSize = screenSize || null;
    this.resolveScreenSize = resolveScreenSize;
    this.execFileImpl = execFileImpl;
    this.log = log;
    this.tapThreshold = tapThreshold;
    this.tapDurationMs = tapDurationMs;
    this.gesture = null;
    this._queue = Promise.resolve();
  }

  _runInput(args, timeout = 8000) {
    return new Promise((resolve) => {
      try {
        this.execFileImpl(
          this.adbPath,
          ['-s', this.serial, 'shell', 'input', ...args],
          { timeout, windowsHide: true },
          (err, stdout, stderr) => {
            if (err) {
              const detail = (stderr || stdout || err.message || '').toString().trim();
              resolve({ ok: false, error: detail || err.message });
            } else {
              resolve({ ok: true });
            }
          }
        );
      } catch (e) {
        resolve({ ok: false, error: e.message });
      }
    });
  }

  async ensureScreenSize() {
    if (this.screenSize) return this.screenSize;
    if (typeof this.resolveScreenSize === 'function') {
      try {
        const size = await this.resolveScreenSize();
        if (size && size.width > 0 && size.height > 0) {
          this.screenSize = size;
          return size;
        }
      } catch (e) { /* fall through */ }
    }
    return null;
  }

  _mapPoint(msg) {
    const size = this.screenSize;
    const x = Number(msg.x) || 0;
    const y = Number(msg.y) || 0;
    if (!size || !(msg.width > 0) || !(msg.height > 0)) {
      return { x: Math.round(x), y: Math.round(y) };
    }
    return {
      x: Math.round((x * size.width) / msg.width),
      y: Math.round((y * size.height) / msg.height),
    };
  }

  _enqueue(fn) {
    const next = this._queue.then(fn, fn);
    this._queue = next.then(() => {}, () => {});
    return next;
  }

  /** Handle one scrcpy-style control message. Returns a Promise<{ok, ...}>. */
  handle(msg) {
    if (!msg || typeof msg !== 'object' || !msg.type) {
      return Promise.resolve({ ok: false, error: 'invalid control event' });
    }
    return this._enqueue(async () => {
      await this.ensureScreenSize();
      switch (msg.type) {
        case 'key':
          // DOWN/UP arrive separately; `input keyevent` already sends both.
          if (msg.action !== 0) return { ok: true, ignored: true };
          return this._runInput(['keyevent', String(msg.keycode)]);
        case 'text':
          return this._runInput(['text', escapeInputText(msg.text)]);
        case 'touch':
          return this._handleTouch(msg);
        case 'scroll':
          return this._handleScroll(msg);
        case 'backOrScreenOn':
          if (msg.action !== 0) return { ok: true, ignored: true };
          return this._runInput(['keyevent', '4']);
        case 'power':
          return this._runInput(['keyevent', msg.on ? '224' : '26']);
        case 'rotate':
          return { ok: true, ignored: true };
        default:
          return { ok: false, error: 'unknown control message: ' + msg.type };
      }
    });
  }

  async _handleTouch(msg) {
    const p = this._mapPoint(msg);
    if (msg.action === 0) { // DOWN
      this.gesture = { x1: p.x, y1: p.y, x2: p.x, y2: p.y, t0: Date.now() };
      return { ok: true, queued: true };
    }
    if (msg.action === 2) { // MOVE
      if (this.gesture) {
        this.gesture.x2 = p.x;
        this.gesture.y2 = p.y;
      }
      return { ok: true, queued: true };
    }
    if (msg.action === 1) { // UP
      const g = this.gesture || { x1: p.x, y1: p.y, x2: p.x, y2: p.y, t0: Date.now() };
      this.gesture = null;
      const dx = g.x2 - g.x1;
      const dy = g.y2 - g.y1;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const duration = Date.now() - g.t0;
      if (dist <= this.tapThreshold && duration <= this.tapDurationMs) {
        return this._runInput(['tap', String(g.x1), String(g.y1)]);
      }
      const swipeMs = Math.max(50, Math.min(2000, duration || 200));
      return this._runInput([
        'swipe', String(g.x1), String(g.y1), String(g.x2), String(g.y2), String(swipeMs),
      ]);
    }
    return { ok: true, ignored: true };
  }

  async _handleScroll(msg) {
    const p = this._mapPoint(msg);
    const dy = Number(msg.scrollY) || 0;
    if (!dy) return { ok: true, ignored: true };
    const h = (this.screenSize && this.screenSize.height) || msg.height || 1080;
    const y2 = Math.max(0, Math.min(h, p.y - Math.sign(dy) * 200));
    return this._runInput(['swipe', String(p.x), String(p.y), String(p.x), String(y2), '200']);
  }
}

module.exports = { AdbInputController, parseWmSize, escapeInputText };
