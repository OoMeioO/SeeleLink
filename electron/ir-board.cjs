/**
 * ir-board.cjs — USB 红外小板(PL2303/CH340 等 USB 转串口 + NEC 发射)
 *
 * 协议(实测):
 *   9600 8N1,官方 5 字节帧 = <header> F1 <addrHi> <addrLo> <cmd>
 *   例:通用电视上键 = A1 F1 00 BF 16;新批次红外头 header 用 FA。
 *   必须一次连续写出;小板收到后回 0xF1(ACK)。
 *
 * 能力:
 *   - list():  扫描串口并用 A1 F1 00 FF 00 探测,能回 F1 的判定为红外小板
 *   - connect(connId, port): 以 9600 打开并保持
 *   - send(connId, addr, cmd): 组 NEC 帧发送,等待 ACK
 *   - sendRaw(connId, hex): 发送任意十六进制字节(调试/自定义协议)
 *   - disconnect(connId)
 *
 * 注意:探测会对每个 USB 串口写 5 字节(9600)。电视 UART 等非小板设备
 * 不会回 F1,只会被判为非小板;写入量极小,不影响正常串口会话。
 */

'use strict';

const BAUD = 9600;
const ACK = 0xF1;
const PROBE_TIMEOUT = 500;
const OPEN_TIMEOUT = 800;
const ACK_TIMEOUT = 300;
const KNOWN_TTL = 10 * 60 * 1000; // 曾确认是小板的记忆时间,过期后重新探测

const sessions = new Map(); // connId -> { sp, port }
const knownBoards = new Map(); // portPath -> 最近一次确认是小板的时间戳
const leakedPorts = new Map(); // portPath -> SerialPort(close 出错,句柄可能仍在)
let busyPortsProvider = null; // 由 main 注入:返回 Serial 页正在使用的端口路径
let leakHandler = null; // 由 main 注入:close 失败时把句柄交给 main 的 suspect 表
let onCreate = null; // 由 main 注入:记录每个实例,便于统一强关遗留句柄
let lastProbe = { at: 0, result: null };
let listInFlight = null; // 并发调用 irboard:list 时共享同一次探测,避免同一端口被重复打开
// Injectable for tests / arbitration wiring (set via registerIrBoard deps).
let serialPortCtorOverride = null;
let listPortsOverride = null;
let validatePortFn = null;
let allowProbeProvider = null;
let arbiterRef = null;

function isKnownBoard(portPath) {
  const at = knownBoards.get(portPath);
  if (!at) return false;
  if (Date.now() - at > KNOWN_TTL) { knownBoards.delete(portPath); return false; }
  return true;
}

function rememberBoard(portPath) { knownBoards.set(portPath, Date.now()); }
function forgetBoard(portPath) { knownBoards.delete(portPath); }

/**
 * 判断收到的数据是否是红外小板 ACK。
 *
 * 关键:只认"以 0xF1 开头、长度 ≤ 2"的短响应。
 * 旧实现用 rx.includes(0xF1),会把设备回显的探测帧(A1 F1 00 FF 00)
 * 也当成 ACK——帧里第 2 个字节就是 F1,这是 Serial 口被误判成 IR 的根因。
 */
function classifyAck(buf) {
  if (!buf || buf.length < 1 || buf.length > 2) return false;
  return buf[0] === ACK;
}

function isBusyError(message) {
  return /access denied|busy|in use|占用|cannot lock|lock port|error 5\b/i.test(String(message || ''));
}

function SerialPortCtor() {
  if (serialPortCtorOverride) return serialPortCtorOverride;
  // 延迟加载原生模块(启动时不占时间)
  return require('serialport').SerialPort;
}

function isValidBoardPort(portPath) {
  if (typeof validatePortFn === 'function') {
    try { return !!validatePortFn(portPath); } catch (e) { return false; }
  }
  return typeof portPath === 'string' && portPath.length > 0;
}

/**
 * 解析单个帧参数:接受 number(兼容旧调用)或十六进制字符串(MCP schema 形态)。
 *  - header: 1 字节(0..0xFF),缺省 0xA1
 *  - addr:   2 字节(0..0xFFFF)
 *  - cmd:    1 字节(0..0xFF)
 * 非法值(非整数、超范围、坏 hex、过长)直接抛错,不再静默 NaN/截断成坏帧。
 */
function parseFrameParam(value, name, max, defaultValue) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    if (defaultValue !== undefined) return defaultValue;
    throw new Error(`${name} is required`);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new Error(`${name} must be a finite integer, got ${String(value)}`);
    }
    if (value < 0 || value > max) {
      throw new Error(`${name} out of range (0..0x${max.toString(16).toUpperCase()}), got ${value}`);
    }
    return value;
  }
  if (typeof value === 'string') {
    let s = value.trim();
    if (/^0x/i.test(s)) s = s.slice(2);
    const maxDigits = max > 0xFF ? 4 : 2;
    if (!/^[0-9a-fA-F]+$/.test(s)) {
      throw new Error(`${name} must be a hex string (max ${maxDigits} hex digits), got "${value}"`);
    }
    if (s.length > maxDigits) {
      throw new Error(`${name} hex string too long (max ${maxDigits} hex digits), got "${value}"`);
    }
    const n = parseInt(s, 16);
    if (!Number.isFinite(n) || n < 0 || n > max) {
      throw new Error(`${name} out of range (0..0x${max.toString(16).toUpperCase()}), got "${value}"`);
    }
    return n;
  }
  throw new Error(`${name} must be a number or hex string, got ${typeof value}`);
}

function normalizeFrameParams(header, addr, cmd) {
  return {
    header: parseFrameParam(header, 'header', 0xFF, 0xA1),
    addr: parseFrameParam(addr, 'addr', 0xFFFF),
    cmd: parseFrameParam(cmd, 'cmd', 0xFF),
  };
}

/** 组官方 5 字节帧:<header> F1 <addrHi> <addrLo> <cmd>
 *  例:通用电视上键 = A1 F1 00 BF 16(新批次红外头 header 用 FA)
 *  地址/键值来自《08 红外小板》说明书;header 也可为 FA/其他自定义值。 */
function buildFrame(header, addr, cmd) {
  const p = normalizeFrameParams(header, addr, cmd);
  return Buffer.from([p.header, 0xF1, (p.addr >> 8) & 0xFF, p.addr & 0xFF, p.cmd]);
}

/** 解析十六进制字符串("A1 F1 88 77 15 EA" / "a1f1887715ea" / "0xA1,0xF1...") */
function parseHex(input) {
  const cleaned = String(input || '')
    .replace(/0x/gi, '')
    .replace(/[\s,;:-]+/g, '');
  if (!cleaned || !/^[0-9a-fA-F]+$/.test(cleaned) || cleaned.length % 2 !== 0) return null;
  return Buffer.from(cleaned, 'hex');
}

/** 兼容 MCP 调用方把 port 路径直接当 connId 传入:UI 会话用 "irboard:<port>"。 */
function resolveConnId(connId) {
  if (typeof connId !== 'string') return connId;
  const id = connId.trim();
  if (!id) return id;
  if (sessions.has(id)) return id;
  if (!id.startsWith('irboard:') && sessions.has('irboard:' + id)) return 'irboard:' + id;
  return id;
}

function notConnectedResult(connId) {
  const active = [...sessions.keys()];
  const hint = active.length
    ? `call irboard_connect first or use an active connId: ${active.join(', ')}`
    : 'call irboard_connect with connId and port first';
  return {
    ok: false,
    error: `not connected: no IR board session for connId "${connId || ''}"`,
    code: 'NOT_CONNECTED',
    hint,
  };
}

function dropSession(connId, s) {
  if (sessions.get(connId) !== s) return;
  sessions.delete(connId);
  if (arbiterRef) {
    try { arbiterRef.release(s.port, s.owner || `ir:${connId}`); } catch (e) { /* ignore */ }
  }
}

function listSerialPorts() {
  if (typeof listPortsOverride === 'function') return Promise.resolve(listPortsOverride());
  const { SerialPort } = require('serialport');
  return SerialPort.list().catch(() => []);
}

/** 探测单个串口:打开 9600 → 写 A1F1 00FF 00 → 等 F1(严格短 ACK) */
function probePort(portPath) {
  return new Promise((resolve) => {
    // B-02: validate the endpoint BEFORE opening/writing.
    if (!isValidBoardPort(portPath)) {
      return resolve({ ok: false, reason: 'invalid-port', busy: false, invalid: true });
    }
    const SerialPort = SerialPortCtor();
    let sp;
    try {
      sp = new SerialPort({ path: portPath, baudRate: BAUD, autoOpen: false, lock: true });
    } catch (e) {
      return resolve({ ok: false, reason: e.message, busy: isBusyError(e.message) });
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
    let timer = null;
    let openTimer = null;
    // 交给 main 的实例表:open 超时竞态万一漏了句柄,下次连接还能强关
    if (typeof onCreate === 'function') {
      try { onCreate(portPath, sp); } catch (e) { /* ignore */ }
    }
    const cleanupListeners = () => {
      try { sp.removeAllListeners('data'); } catch (e) { /* ignore */ }
      try { sp.removeAllListeners('error'); } catch (e) { /* ignore */ }
    };
    // 必须等 close 真正完成再 resolve;close 出错说明句柄可能没释放,记录下来
    const closeAndSettle = (result) => {
      let settled = false;
      const complete = (err, timedOut = false) => {
        if (settled) return;
        settled = true;
        // close 超时也按句柄未释放处理:否则探测后端口会一直 Access denied
        if (timedOut || (err && !/not open/i.test(err.message || ''))) {
          leakedPorts.set(portPath, sp);
          if (typeof leakHandler === 'function') {
            try { leakHandler(portPath, sp); } catch (e) { /* ignore */ }
          }
        } else {
          leakedPorts.delete(portPath);
        }
        settle(result);
      };
      try { sp.close(complete); } catch (e) { complete(e); }
      setTimeout(() => complete(null, true), 1000);
    };
    const finish = (ok, reason, extra = {}) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (openTimer) clearTimeout(openTimer);
      cleanupListeners();
      const result = { ok, reason, busy: isBusyError(reason), ...extra };
      if (openPending) {
        // open 还没落定:现在 close 会报 "not open",而后台 open 稍后仍会成功,
        // 句柄就没人引用了。等 open 回调里再关闭。
        pendingResult = result;
        return;
      }
      closeAndSettle(result);
    };
    openTimer = setTimeout(() => finish(false, 'open timeout'), OPEN_TIMEOUT);
    sp.on('data', (d) => {
      rx = Buffer.concat([rx, d]);
      // 严格判定:回显帧(A1 F1 00 FF 00)不以 F1 开头,不会被误认为 ACK
      if (classifyAck(rx)) finish(true, 'ack');
    });
    sp.on('error', (e) => finish(false, e.message));
    sp.open((err) => {
      openPending = false;
      if (openTimer) { clearTimeout(openTimer); openTimer = null; }
      if (done) {
        // 超时之后 open 才落定:成功则必须真正关闭
        if (!err) closeAndSettle(pendingResult);
        else settle(pendingResult);
        return;
      }
      if (err) return finish(false, err.message);
      try { sp.write(buildFrame(0xA1, 0x00FF, 0x00)); } catch (e) { return finish(false, e.message); }
      timer = setTimeout(() => finish(false, 'no ack'), PROBE_TIMEOUT);
    });
    // 兜底:open 回调始终不来时不要挂死;实例留给 main 的实例表处理
    setTimeout(() => {
      if (resolved) return;
      if (typeof leakHandler === 'function') {
        try { leakHandler(portPath, sp); } catch (e) { /* ignore */ }
      }
      settle(pendingResult || { ok: false, reason: 'open callback timeout', busy: false });
    }, OPEN_TIMEOUT + 2500);
  });
}

/** 扫描所有串口并标记哪些是红外小板(5s 缓存,避免重复探测) */
async function list(opts = {}) {
  const now = Date.now();
  if (!opts.force && opts.probe !== true && lastProbe.result && now - lastProbe.at < 5000) return lastProbe.result;
  // 并发调用(IR 页自动探测 + 手动点检测)共享同一次扫描:
  // 否则同一个端口会被两个 probe 同时打开,既误判又容易留下僵尸句柄。
  if (listInFlight) return listInFlight;
  listInFlight = doList(now, opts).finally(() => { listInFlight = null; });
  return listInFlight;
}

async function doList(now, opts = {}) {
  // 上一轮探测如果有 close 失败留下的句柄,先尝试回收,避免这次探测全被判 busy
  if (leakedPorts.size) releaseLeaked();
  const ports = await listSerialPorts();
  const openPorts = new Set(Array.from(sessions.values()).map(s => s.port));
  // Serial 页正在使用的端口不要探测(探测会短暂独占端口,造成误判/打断会话)
  const busyPorts = new Set(typeof busyPortsProvider === 'function' ? (busyPortsProvider() || []) : []);
  // B-02: probing opens ports and writes bytes; require explicit opt-in
  // (opts.probe === true from an explicit user action, or config opt-in).
  const allowProbe = opts.probe === true
    || (typeof allowProbeProvider === 'function' && allowProbeProvider() === true);
  const out = [];
  for (const p of ports) {
    // 已被本模块打开(遥控器正在用)→ 直接判定为小板,不再抢端口
    if (openPorts.has(p.path)) {
      rememberBoard(p.path);
      out.push({ path: p.path, manufacturer: p.manufacturer, isBoard: true, reason: 'connected' });
      continue;
    }
    if (busyPorts.has(p.path)) {
      out.push({ path: p.path, manufacturer: p.manufacturer, isBoard: isKnownBoard(p.path), reason: 'busy' });
      continue;
    }
    const desc = `${p.manufacturer || ''} ${p.pnpId || ''} ${p.friendlyName || ''} ${p.serialNumber || ''} ${p.path || ''}`;
    const likely = /prolific|ch34|ch340|ch341|ftdi|silicon|cp210|usb.?serial/i.test(desc)
      || (process.platform === 'darwin' && /^\/dev\/cu\.(usb|wchusbserial|SLAB_USBtoUART)/i.test(p.path || ''));
    if (!likely) {
      out.push({ path: p.path, manufacturer: p.manufacturer, isBoard: false, reason: 'not usb-serial' });
      continue;
    }
    if (!isValidBoardPort(p.path)) {
      out.push({ path: p.path, manufacturer: p.manufacturer, isBoard: false, reason: 'invalid-port' });
      continue;
    }
    if (!allowProbe) {
      out.push({ path: p.path, manufacturer: p.manufacturer, isBoard: isKnownBoard(p.path), reason: 'probe-disabled' });
      continue;
    }
    // B-02: serialize probe with Serial/IR via shared arbiter; never probe a busy port.
    const probeOwner = `ir-probe:${p.path}`;
    if (arbiterRef) {
      const acq = arbiterRef.acquire(p.path, { owner: probeOwner, kind: 'probe', baudRate: 0 });
      if (!acq.ok) {
        out.push({ path: p.path, manufacturer: p.manufacturer, isBoard: isKnownBoard(p.path), reason: 'busy' });
        continue;
      }
    }
    let r;
    try {
      r = await probePort(p.path);
    } finally {
      if (arbiterRef) arbiterRef.release(p.path, probeOwner);
    }
    if (r.ok) {
      rememberBoard(p.path);
    } else if (!r.busy) {
      // 明确探测过且没有 ACK → 清掉旧记忆,避免一次误判永久生效
      forgetBoard(p.path);
    }
    // 曾经确认过是小板、当前又被别的程序占用 → 仍标记为小板(UI 可提示"被占用")
    const isBoard = r.ok || (r.busy && isKnownBoard(p.path));
    out.push({
      path: p.path,
      manufacturer: p.manufacturer,
      isBoard,
      // 被占用统一标成 busy(即使还没确认过是小板,侧栏也能提示"被占用")
      reason: r.ok ? 'ack' : r.busy ? 'busy' : r.reason,
    });
  }
  lastProbe = { at: now, result: out };
  return out;
}

function connect(connId, portPath) {
  return new Promise((resolve) => {
    if (!connId || !portPath) return resolve({ ok: false, error: 'connId/port required' });
    if (!isValidBoardPort(portPath)) return resolve({ ok: false, error: 'invalid serial port' });
    const owner = `ir:${connId}`;
    const old = sessions.get(connId);
    if (old) {
      // close 失败也要记账,否则旧句柄会变成没人引用的僵尸
      try {
        old.sp.close((err) => {
          if (err && !/not open/i.test(err.message || '')) {
            leakedPorts.set(old.port, old.sp);
            if (typeof leakHandler === 'function') {
              try { leakHandler(old.port, old.sp); } catch (e) { /* ignore */ }
            }
          }
        });
      } catch (e) { /* ignore */ }
      sessions.delete(connId);
      if (arbiterRef) arbiterRef.release(old.port, old.owner || owner);
    }
    if (arbiterRef) {
      const acq = arbiterRef.acquire(portPath, { owner, kind: 'ir', baudRate: BAUD });
      if (!acq.ok) return resolve({ ok: false, error: acq.error, code: acq.code });
    }
    let SerialPort;
    let sp;
    try {
      SerialPort = SerialPortCtor();
      sp = new SerialPort({ path: portPath, baudRate: BAUD, autoOpen: false, lock: true });
    } catch (e) {
      if (arbiterRef) arbiterRef.release(portPath, owner);
      return resolve({ ok: false, error: e.message });
    }
    if (typeof onCreate === 'function') {
      try { onCreate(portPath, sp); } catch (e) { /* ignore */ }
    }
    sp.open((err) => {
      if (err) {
        if (arbiterRef) arbiterRef.release(portPath, owner);
        return resolve({ ok: false, error: err.message });
      }
      sessions.set(connId, { sp, port: portPath, owner });
      resolve({ ok: true, port: portPath });
    });
  });
}

/** 发送一帧 NEC 命令,等 ACK(300ms 内) */
function send(connId, header, addr, cmd) {
  return new Promise((resolve) => {
    const s = sessions.get(connId);
    if (!s) return resolve(notConnectedResult(connId));
    let frame;
    try {
      frame = buildFrame(header, addr, cmd);
    } catch (e) {
      return resolve({ ok: false, error: e.message, code: 'INVALID_PARAMS' });
    }
    if (!s.sp || !s.sp.isOpen) {
      dropSession(connId, s);
      return resolve({ ok: false, error: 'serial port is not open (IR board disconnected)', code: 'PORT_CLOSED', hint: 'reconnect with irboard_connect' });
    }
    let settled = false;
    let ack = false;
    let rx = Buffer.alloc(0);
    let timer = null;
    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      try {
        s.sp.removeListener('data', onData);
        s.sp.removeListener('error', onError);
        s.sp.removeListener('close', onClose);
      } catch (e) { /* ignore */ }
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onData = (d) => {
      rx = Buffer.concat([rx, d]);
      // 若小板回显整帧,先剥掉回显,只认独立的 0xF1 短 ACK(避免 includes(0xF1) 误判)。
      while (rx.length >= frame.length && rx.subarray(0, frame.length).equals(frame)) {
        rx = rx.subarray(frame.length);
      }
      if (classifyAck(rx)) {
        ack = true;
        finish({ ok: true, ack: true, frame: frame.toString('hex').toUpperCase() });
      }
    };
    const onError = (e) => {
      finish({ ok: false, error: 'serial write error: ' + ((e && e.message) || e), code: 'WRITE_ERROR' });
    };
    const onClose = () => {
      dropSession(connId, s);
      finish({ ok: false, error: 'serial port closed (IR board disconnected)', code: 'PORT_CLOSED' });
    };
    s.sp.on('data', onData);
    s.sp.on('error', onError);
    s.sp.on('close', onClose);
    timer = setTimeout(() => {
      finish({ ok: true, ack, frame: frame.toString('hex').toUpperCase() });
    }, ACK_TIMEOUT);
    try {
      s.sp.write(frame, (err) => {
        if (err) finish({ ok: false, error: 'serial write failed: ' + (err.message || err), code: 'WRITE_FAILED' });
      });
    } catch (e) {
      finish({ ok: false, error: 'serial write failed: ' + (e.message || e), code: 'WRITE_FAILED' });
    }
  });
}

/** 发送任意十六进制字节 */
function sendRaw(connId, hex) {
  return new Promise((resolve) => {
    const s = sessions.get(connId);
    if (!s) return resolve(notConnectedResult(connId));
    const buf = parseHex(hex);
    if (!buf || !buf.length) {
      return resolve({ ok: false, error: 'invalid hex: expected hex bytes like "A1 F1 00 BF 16"', code: 'INVALID_PARAMS' });
    }
    if (!s.sp || !s.sp.isOpen) {
      dropSession(connId, s);
      return resolve({ ok: false, error: 'serial port is not open (IR board disconnected)', code: 'PORT_CLOSED', hint: 'reconnect with irboard_connect' });
    }
    let settled = false;
    const cleanup = () => {
      try {
        s.sp.removeListener('error', onError);
        s.sp.removeListener('close', onClose);
      } catch (e) { /* ignore */ }
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onError = (e) => {
      finish({ ok: false, error: 'serial write error: ' + ((e && e.message) || e), code: 'WRITE_ERROR' });
    };
    const onClose = () => {
      dropSession(connId, s);
      finish({ ok: false, error: 'serial port closed (IR board disconnected)', code: 'PORT_CLOSED' });
    };
    s.sp.on('error', onError);
    s.sp.on('close', onClose);
    try {
      s.sp.write(buf, (err) => {
        if (err) return finish({ ok: false, error: 'serial write failed: ' + (err.message || err), code: 'WRITE_FAILED' });
        finish({ ok: true, bytes: buf.length, hex: buf.toString('hex').toUpperCase() });
      });
    } catch (e) {
      finish({ ok: false, error: 'serial write failed: ' + (e.message || e), code: 'WRITE_FAILED' });
    }
  });
}

function disconnect(connId) {
  const s = sessions.get(connId);
  if (s) {
    try {
      s.sp.close((err) => {
        if (err && !/not open/i.test(err.message || '')) {
          leakedPorts.set(s.port, s.sp);
          if (typeof leakHandler === 'function') {
            try { leakHandler(s.port, s.sp); } catch (e) { /* ignore */ }
          }
        }
      });
    } catch (e) { /* ignore */ }
    if (arbiterRef) arbiterRef.release(s.port, s.owner || `ir:${connId}`);
    sessions.delete(connId);
  }
  return { ok: true };
}

/** 尝试回收探测时 close 失败留下的句柄 */
function releaseLeaked() {
  const released = [];
  for (const [portPath, sp] of leakedPorts) {
    try {
      sp.close((err) => {
        if (!err) leakedPorts.delete(portPath);
      });
      released.push(portPath);
    } catch (e) {
      leakedPorts.delete(portPath);
    }
  }
  return released;
}

function cleanupAll() {
  for (const [connId, s] of sessions) {
    try { s.sp.close(); } catch (e) { /* ignore */ }
    if (arbiterRef) arbiterRef.release(s.port, s.owner || `ir:${connId}`);
  }
  sessions.clear();
  releaseLeaked();
}

/** 注册 irboard:* IPC,返回 ops 供 Control API/测试复用 */
function registerIrBoard(deps = {}) {
  const { ipcMain, log } = deps;
  if (typeof deps.getBusyPorts === 'function') busyPortsProvider = deps.getBusyPorts;
  if (typeof deps.onLeak === 'function') leakHandler = deps.onLeak;
  if (typeof deps.onCreate === 'function') onCreate = deps.onCreate;
  // B-02 arbitration / validation / explicit opt-in wiring (also injectable for tests).
  serialPortCtorOverride = deps.SerialPortCtor || null;
  listPortsOverride = deps.listPorts || null;
  validatePortFn = deps.validatePort || null;
  allowProbeProvider = deps.allowProbe || null;
  arbiterRef = deps.arbiter || null;
  if (ipcMain) {
    ipcMain.handle('irboard:list', (event, opts) => list(opts || {}));
    ipcMain.handle('irboard:connect', (event, params) => connect(params && params.connId, params && params.port));
    ipcMain.handle('irboard:send', (event, params) => send(params && params.connId, params && params.header, params && params.addr, params && params.cmd));
    ipcMain.handle('irboard:sendRaw', (event, params) => sendRaw(params && params.connId, params && params.hex));
    ipcMain.handle('irboard:disconnect', (event, params) => disconnect(params && params.connId));
  }
  if (log) log('[IRBoard] registered');
  return {
    list, connect, send, sendRaw, disconnect, cleanupAll, releaseLeaked, sessions, leakedPorts,
    buildFrame, parseHex, normalizeFrameParams, resolveConnId,
  };
}

module.exports = { registerIrBoard, buildFrame, parseHex, probePort, classifyAck, normalizeFrameParams, resolveConnId };
