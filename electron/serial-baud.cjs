/**
 * serial-baud.cjs — 串口波特率自动探测
 *
 * 背景:很多设备的 console 不是 115200(常见 921600 / 57600 / 9600),
 * 固定用 115200 打开会看到乱码或完全没数据。
 *
 * 策略:
 *   1. 先试 115200(绝大多数设备)
 *   2. 不通再按常见档位扫一轮:921600 / 460800 / 230400 / 57600 / 38400 / 19200 / 9600
 *   3. 有能"通"的档位就用它;全都不通则兜底 115200(保持旧行为)
 *
 * "通"的判定:
 *   打开端口 → 等一小段(抓设备主动输出的启动日志)→ 写 "\r\n"
 *   → 再等一小段,检查收到的字节是否像正常文本(可打印 ASCII 占比 ≥ 90%)。
 *   波特率不对时收到的是乱码,可打印占比通常只有 ~37%,会被排除;
 *   纯二进制协议的设备不会误判,走兜底 115200。
 *
 * 探测会短暂独占端口,因此只在用户点开串口时调用;探测结束必须等
 * close 回调完成,close 失败时通过 onLeak 交给 main 的僵尸句柄表处理。
 */

'use strict';

const DEFAULT_BAUD = 115200;
// 顺序即优先级:115200 先试,命中就结束;其余为常见 console/调试口档位
const CANDIDATES = [115200, 921600, 460800, 230400, 57600, 38400, 19200, 9600];

const OPEN_TIMEOUT = 900;       // 打开端口超时
const INITIAL_WAIT = 70;        // 打开后先抓主动输出(启动日志)
const RESPONSE_WAIT = 260;      // 写 "\r\n" 后等响应
const CLOSE_TIMEOUT = 1000;     // close 卡住时的兜底
const DETECTED_TTL = 10 * 60 * 1000; // 探测成功的缓存时间
const FALLBACK_TTL = 30 * 1000;      // 兜底结果的缓存时间(短一些,设备可能后插)

const cache = new Map(); // portPath -> { at, ttl, result }

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPrintableByte(b) {
  return b === 0x09 || b === 0x0A || b === 0x0D || (b >= 0x20 && b <= 0x7E);
}

/**
 * 给一段接收数据打分。ok=true 表示这个波特率"通":
 * 至少 2 字节、可打印字符占比 ≥ 90%,且长度 ≥ 4 或至少有一个换行
 * (只回显一个 "\r\n" 也算通,避免把静默设备误判成不通)。
 */
function scoreBytes(buf) {
  const len = buf ? buf.length : 0;
  if (!len) {
    return { ok: false, len: 0, printable: 0, ratio: 0, hasLineBreak: false, sample: '' };
  }
  let printable = 0;
  let hasLineBreak = false;
  for (const b of buf) {
    if (isPrintableByte(b)) {
      printable++;
      if (b === 0x0A || b === 0x0D) hasLineBreak = true;
    }
  }
  const ratio = printable / len;
  const ok = len >= 2 && ratio >= 0.9 && (len >= 4 || hasLineBreak);
  return {
    ok,
    len,
    printable,
    ratio: Number(ratio.toFixed(3)),
    hasLineBreak,
    sample: buf.slice(0, 64).toString('latin1'),
  };
}

function isBusyError(message) {
  return /access denied|busy|in use|占用|cannot lock|lock port|error 5\b|error 16\b|error 32\b/i.test(String(message || ''));
}

function isFatalOpenError(message) {
  return /cannot find|file not found|not found|no such file|does not exist|error 2\b|ENOENT/i.test(String(message || ''));
}

/** 等 close 真正完成;失败时把句柄交给调用方记录(与 main 的 suspect 表联动) */
function closePort(sp, portPath, opts = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (err, timedOut = false) => {
      if (settled) return;
      settled = true;
      const msg = err && err.message ? err.message : '';
      // close 超时也按"句柄可能没释放"处理:旧实现直接当成功,探测后端口
      // 会一直 Access denied,只能重启。必须交给 main 的 suspect 表强关。
      if (timedOut || (err && !/not open/i.test(msg))) {
        if (typeof opts.onLeak === 'function') {
          try { opts.onLeak(portPath, sp); } catch (e) { /* ignore */ }
        }
        if (typeof opts.log === 'function') {
          opts.log('[serial-baud] close failed for', portPath, ':', timedOut ? 'timeout' : msg);
        }
      }
      resolve();
    };
    try { sp.close(done); } catch (e) { done(e); }
    setTimeout(() => done(null, true), CLOSE_TIMEOUT);
  });
}

/** 以某个波特率打开端口,写 "\r\n" 并判断响应是否像正常文本 */
function probeBaud(SerialPortCtor, portPath, baudRate, opts = {}) {
  return new Promise((resolve) => {
    let sp;
    try {
      // lock: OS-level exclusivity (flock on POSIX / exclusive open on Windows)
      sp = new SerialPortCtor({ path: portPath, baudRate, autoOpen: false, lock: opts.lock !== false });
    } catch (e) {
      return resolve({
        ok: false, baudRate, error: e.message,
        busy: isBusyError(e.message), fatal: isFatalOpenError(e.message),
      });
    }

    let done = false;
    let openPending = true;
    let pendingResult = null;
    let resolved = false;
    const settle = (result) => {
      if (resolved) return;
      resolved = true;
      resolve(result);
    };
    let rx = Buffer.alloc(0);
    let openTimer = null;
    let initialTimer = null;
    let responseTimer = null;
    const openTimeout = opts.openTimeout ?? OPEN_TIMEOUT;
    const initialWait = opts.initialWait ?? INITIAL_WAIT;
    const responseWait = opts.responseWait ?? RESPONSE_WAIT;

    // 交给 main 的实例表:open 超时竞态万一漏了句柄,下次连接还能强关
    if (typeof opts.onCreate === 'function') {
      try { opts.onCreate(portPath, sp); } catch (e) { /* ignore */ }
    }

    const cleanup = () => {
      try { sp.removeAllListeners('data'); } catch (e) { /* ignore */ }
      try { sp.removeAllListeners('error'); } catch (e) { /* ignore */ }
    };
    const finish = async (result) => {
      if (done) return;
      done = true;
      if (openTimer) clearTimeout(openTimer);
      if (initialTimer) clearTimeout(initialTimer);
      if (responseTimer) clearTimeout(responseTimer);
      cleanup();
      if (openPending) {
        // open 还没落定:此时 close 会报 "not open",而后台 open 稍后仍会成功,
        // 留下一个没人引用的句柄。等 open 回调里再关闭。
        pendingResult = result;
        return;
      }
      await closePort(sp, portPath, opts);
      settle(result);
    };

    sp.on('data', (d) => { rx = Buffer.concat([rx, d]); });
    sp.on('error', (e) => finish({
      ok: false, baudRate, error: e.message,
      busy: isBusyError(e.message), fatal: isFatalOpenError(e.message),
    }));

    openTimer = setTimeout(() => finish({ ok: false, baudRate, error: 'open timeout' }), openTimeout);

    sp.open((err) => {
      openPending = false;
      if (openTimer) { clearTimeout(openTimer); openTimer = null; }
      if (done) {
        // 已经超时/出错:open 最终成功时必须真正关闭,否则句柄成僵尸
        if (!err) {
          closePort(sp, portPath, opts).then(() => settle(pendingResult));
        } else {
          settle(pendingResult);
        }
        return;
      }
      if (err) {
        return finish({
          ok: false, baudRate, error: err.message,
          busy: isBusyError(err.message), fatal: isFatalOpenError(err.message),
        });
      }
      initialTimer = setTimeout(() => {
        try {
          sp.write('\r\n');
        } catch (e) {
          return finish({ ok: false, baudRate, error: e.message });
        }
        responseTimer = setTimeout(() => {
          const score = scoreBytes(rx);
          finish({ ok: score.ok, baudRate, ...score });
        }, responseWait);
      }, initialWait);
    });

    // 兜底:open 回调始终不来时不要让调用方挂死;实例仍留在 main 的实例表里
    setTimeout(() => {
      if (resolved) return;
      if (typeof opts.onLeak === 'function') {
        try { opts.onLeak(portPath, sp); } catch (e) { /* ignore */ }
      }
      settle(pendingResult || { ok: false, baudRate, error: 'open callback timeout' });
    }, openTimeout + CLOSE_TIMEOUT + 2000);
  });
}

/**
 * 探测端口波特率。
 * @param {string} portPath  例如 "COM11"
 * @param {object} opts      { force, SerialPortCtor, log, onLeak, signal }
 * @returns {{ baud:number, reason:string, error?:string, cached?:boolean, score?:object }}
 */
async function detectBaud(portPath, opts = {}) {
  if (!portPath) return { baud: DEFAULT_BAUD, reason: 'invalid-port' };
  // B-02: validate the endpoint BEFORE opening/probing (no probing arbitrary paths).
  if (typeof opts.validatePort === 'function' && !opts.validatePort(portPath)) {
    return { baud: DEFAULT_BAUD, reason: 'invalid-port', error: 'invalid serial port' };
  }

  const now = Date.now();
  const cached = cache.get(portPath);
  if (!opts.force && cached && now - cached.at < cached.ttl) {
    return { ...cached.result, cached: true };
  }

  const SerialPortCtor = opts.SerialPortCtor || require('serialport').SerialPort;
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  let lastError = null;

  // B-02: serialize with Serial/IR via the shared arbiter. A probe takes an
  // exclusive lease and refuses to touch a port another owner is using.
  let leaseOwner = null;
  if (opts.arbiter) {
    leaseOwner = opts.owner || `probe:${portPath}`;
    const acq = opts.arbiter.acquire(portPath, { owner: leaseOwner, kind: 'probe', baudRate: 0 });
    if (!acq.ok) {
      return { baud: DEFAULT_BAUD, reason: 'busy', error: acq.error };
    }
  }

  try {
    for (let i = 0; i < CANDIDATES.length; i++) {
      const baud = CANDIDATES[i];
      if (opts.signal && opts.signal.aborted) break;

      const r = await probeBaud(SerialPortCtor, portPath, baud, opts);
      log('[serial-baud]', portPath, baud, r.ok ? 'OK' : (r.error || 'no response'));

      if (r.ok) {
        const result = { baud, reason: 'detected', score: r };
        cache.set(portPath, { at: Date.now(), ttl: DETECTED_TTL, result });
        return result;
      }
      if (r.busy) {
        // 端口被别的程序占用:继续扫没有意义,交给 connect 报友好错误
        return { baud: DEFAULT_BAUD, reason: 'busy', error: r.error };
      }
      if (r.fatal) {
        // 端口不存在/已拔出:不用再试其他波特率
        return { baud: DEFAULT_BAUD, reason: 'open-failed', error: r.error };
      }
      lastError = r.error || null;
      // 让驱动有时间完全释放上一次打开的句柄
      if (i < CANDIDATES.length - 1) await delay(40);
    }

    const result = { baud: DEFAULT_BAUD, reason: 'fallback', error: lastError || undefined };
    cache.set(portPath, { at: Date.now(), ttl: FALLBACK_TTL, result });
    return result;
  } finally {
    if (opts.arbiter && leaseOwner) opts.arbiter.release(portPath, leaseOwner);
  }
}

function clearCache(portPath) {
  if (portPath) cache.delete(portPath);
  else cache.clear();
}

module.exports = {
  DEFAULT_BAUD,
  CANDIDATES,
  detectBaud,
  probeBaud,
  scoreBytes,
  clearCache,
};