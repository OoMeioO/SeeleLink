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
const ACK_TIMEOUT = 300;

const sessions = new Map(); // connId -> { sp, port }
const knownBoards = new Set(); // 曾探测到 ACK 的串口(被占用时仍能识别为小板)
const leakedPorts = new Map(); // portPath -> SerialPort(close 出错,句柄可能仍在)
let busyPortsProvider = null; // 由 main 注入:返回 Serial 页正在使用的端口路径
let lastProbe = { at: 0, result: null };

function SerialPortCtor() {
  // 延迟加载原生模块(启动时不占时间)
  return require('serialport').SerialPort;
}

/** 组官方 5 字节帧:<header> F1 <addrHi> <addrLo> <cmd>
 *  例:通用电视上键 = A1 F1 00 BF 16(新批次红外头 header 用 FA)
 *  地址/键值来自《08 红外小板》说明书;header 也可为 FA/其他自定义值。 */
function buildFrame(header, addr, cmd) {
  const h = header & 0xFF;
  const a = addr & 0xFFFF;
  const c = cmd & 0xFF;
  return Buffer.from([h, 0xF1, (a >> 8) & 0xFF, a & 0xFF, c]);
}

/** 解析十六进制字符串("A1 F1 88 77 15 EA" / "a1f1887715ea" / "0xA1,0xF1...") */
function parseHex(input) {
  const cleaned = String(input || '')
    .replace(/0x/gi, '')
    .replace(/[^0-9a-fA-F]/g, '');
  if (!cleaned || cleaned.length % 2 !== 0) return null;
  return Buffer.from(cleaned, 'hex');
}

function listSerialPorts() {
  const { SerialPort } = require('serialport');
  return SerialPort.list().catch(() => []);
}

/** 探测单个串口:打开 9600 → 写 A1F1 00FF 00 → 等 F1 */
function probePort(portPath) {
  return new Promise((resolve) => {
    const SerialPort = SerialPortCtor();
    let sp;
    try {
      sp = new SerialPort({ path: portPath, baudRate: BAUD, autoOpen: false });
    } catch (e) {
      return resolve({ ok: false, reason: e.message });
    }
    let done = false;
    let rx = Buffer.alloc(0);
    const finish = (ok, reason) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // 必须等 close 真正完成再 resolve;close 出错说明句柄可能没释放,记录下来
      let settled = false;
      const complete = (err) => {
        if (settled) return;
        settled = true;
        if (err && !/not open/i.test(err.message || '')) leakedPorts.set(portPath, sp);
        else leakedPorts.delete(portPath);
        resolve({ ok, reason });
      };
      try { sp.close(complete); } catch (e) { complete(e); }
      setTimeout(() => complete(null), 1000);
    };
    const timer = setTimeout(() => finish(false, 'no ack'), PROBE_TIMEOUT);
    sp.on('data', (d) => {
      rx = Buffer.concat([rx, d]);
      if (rx.includes(ACK)) finish(true, 'ack');
    });
    sp.on('error', (e) => finish(false, e.message));
    sp.open((err) => {
      if (err) return finish(false, err.message);
      try { sp.write(buildFrame(0xA1, 0x00FF, 0x00)); } catch (e) { finish(false, e.message); }
    });
  });
}

/** 扫描所有串口并标记哪些是红外小板(5s 缓存,避免重复探测) */
async function list(opts = {}) {
  const now = Date.now();
  if (!opts.force && lastProbe.result && now - lastProbe.at < 5000) return lastProbe.result;
  const ports = await listSerialPorts();
  const openPorts = new Set(Array.from(sessions.values()).map(s => s.port));
  // Serial 页正在使用的端口不要探测(探测会短暂独占端口,造成误判/打断会话)
  const busyPorts = new Set(typeof busyPortsProvider === 'function' ? (busyPortsProvider() || []) : []);
  const out = [];
  for (const p of ports) {
    // 已被本模块打开(遥控器正在用)→ 直接判定为小板,不再抢端口
    if (openPorts.has(p.path)) {
      knownBoards.add(p.path);
      out.push({ path: p.path, manufacturer: p.manufacturer, isBoard: true, reason: 'connected' });
      continue;
    }
    if (busyPorts.has(p.path)) {
      out.push({ path: p.path, manufacturer: p.manufacturer, isBoard: knownBoards.has(p.path), reason: 'busy' });
      continue;
    }
    const desc = `${p.manufacturer || ''} ${p.pnpId || ''}`;
    const likely = /prolific|ch34|ch340|ch341|ftdi|silicon|cp210|usb.?serial/i.test(desc);
    if (!likely) {
      out.push({ path: p.path, manufacturer: p.manufacturer, isBoard: false, reason: 'not usb-serial' });
      continue;
    }
    const r = await probePort(p.path);
    if (r.ok) knownBoards.add(p.path);
    // 曾经确认过是小板、当前又被别的程序占用 → 仍标记为小板(UI 可提示"被占用")
    const busy = /access denied|busy|in use|占用/i.test(r.reason || '');
    const isBoard = r.ok || (busy && knownBoards.has(p.path));
    out.push({
      path: p.path,
      manufacturer: p.manufacturer,
      isBoard,
      // 被占用统一标成 busy(即使还没确认过是小板,侧栏也能提示"被占用")
      reason: r.ok ? 'ack' : busy ? 'busy' : r.reason,
    });
  }
  lastProbe = { at: now, result: out };
  return out;
}

function connect(connId, portPath) {
  return new Promise((resolve) => {
    if (!connId || !portPath) return resolve({ ok: false, error: 'connId/port required' });
    const old = sessions.get(connId);
    if (old) { try { old.sp.close(); } catch (e) { /* ignore */ } sessions.delete(connId); }
    const SerialPort = SerialPortCtor();
    const sp = new SerialPort({ path: portPath, baudRate: BAUD, autoOpen: false });
    sp.open((err) => {
      if (err) return resolve({ ok: false, error: err.message });
      sessions.set(connId, { sp, port: portPath });
      resolve({ ok: true, port: portPath });
    });
  });
}

/** 发送一帧 NEC 命令,等 ACK(300ms 内) */
function send(connId, header, addr, cmd) {
  return new Promise((resolve) => {
    const s = sessions.get(connId);
    if (!s) return resolve({ ok: false, error: 'not connected' });
    const frame = buildFrame(header, addr, cmd);
    let ack = false;
    const onData = (d) => { if (d.includes(ACK)) ack = true; };
    s.sp.on('data', onData);
    try {
      s.sp.write(frame);
    } catch (e) {
      s.sp.removeListener('data', onData);
      return resolve({ ok: false, error: e.message });
    }
    setTimeout(() => {
      s.sp.removeListener('data', onData);
      resolve({ ok: true, ack, frame: frame.toString('hex').toUpperCase() });
    }, ACK_TIMEOUT);
  });
}

/** 发送任意十六进制字节 */
function sendRaw(connId, hex) {
  return new Promise((resolve) => {
    const s = sessions.get(connId);
    if (!s) return resolve({ ok: false, error: 'not connected' });
    const buf = parseHex(hex);
    if (!buf || !buf.length) return resolve({ ok: false, error: 'invalid hex' });
    try {
      s.sp.write(buf);
      resolve({ ok: true, bytes: buf.length, hex: buf.toString('hex').toUpperCase() });
    } catch (e) {
      resolve({ ok: false, error: e.message });
    }
  });
}

function disconnect(connId) {
  const s = sessions.get(connId);
  if (s) { try { s.sp.close(); } catch (e) { /* ignore */ } sessions.delete(connId); }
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
  for (const [, s] of sessions) { try { s.sp.close(); } catch (e) { /* ignore */ } }
  sessions.clear();
  releaseLeaked();
}

/** 注册 irboard:* IPC,返回 ops 供 Control API/测试复用 */
function registerIrBoard(deps = {}) {
  const { ipcMain, log } = deps;
  if (typeof deps.getBusyPorts === 'function') busyPortsProvider = deps.getBusyPorts;
  if (ipcMain) {
    ipcMain.handle('irboard:list', (event, opts) => list(opts || {}));
    ipcMain.handle('irboard:connect', (event, params) => connect(params && params.connId, params && params.port));
    ipcMain.handle('irboard:send', (event, params) => send(params && params.connId, params && params.header, params && params.addr, params && params.cmd));
    ipcMain.handle('irboard:sendRaw', (event, params) => sendRaw(params && params.connId, params && params.hex));
    ipcMain.handle('irboard:disconnect', (event, params) => disconnect(params && params.connId));
  }
  if (log) log('[IRBoard] registered');
  return { list, connect, send, sendRaw, disconnect, cleanupAll, releaseLeaked, sessions, leakedPorts, buildFrame, parseHex };
}

module.exports = { registerIrBoard, buildFrame, parseHex, probePort };