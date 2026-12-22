/**
 * ftp-ipc.cjs — FTP client backend for SeeleLink (zero external dependency).
 *
 * Minimal FTP client implemented directly over Node's `net` socket, plus
 * `ftp:*` IPC handlers so the renderer can browse / upload / download files
 * on remote FTP servers (e.g. an Atlas TV FTP service or any plain FTP daemon).
 *
 * Protocol notes (RFC 959):
 *   - Control channel: line-based, one reply per command (multiline handled)
 *   - Data channel: passive (PASV) only — IPv4 port math
 *   - Strictly serial command pipeline: one pending control reply at a time
 *
 * Wire into electron/main.cjs:
 *   const { registerFtpIpc } = require('./ftp-ipc.cjs');
 *   registerFtpIpc({ ipcMain, log });
 *
 * For WebBridge (browser) mode, the control-API handler in main.cjs delegates
 * to the same ops set (see "ftp:*" cases in handleControlCommand).
 */

'use strict';


const fs = require('fs');
const path = require('path');

const DEFAULT_PORT = 21;
const CONTROL_TIMEOUT = 30000;  // reply timeout for control commands (ms)
const DATA_TIMEOUT = 30000;     // data connection timeout (ms)
const DATA_SETTLE = 1500;       // grace period after "226" for data EOF (ms)

class FtpError extends Error {
  constructor(message, ftpCode) {
    super(message);
    this.name = 'FtpError';
    this.ftpCode = ftpCode || 0;
  }
}

/** FTP client backed by basic-ftp(成熟库,替代自研 RFC959 状态机)。
 * 对外方法面与原实现一致,createFtpOps / registerFtpIpc / e2e 契约不变。 */
class FtpClient {
  constructor(log) {
    this.log = log || ((...a) => console.log('[FTP]', ...a));
    this.host = '';
    this.port = DEFAULT_PORT;
    this.cwd = '/';
    this.connected = false;
    this.lastCode = 0;
    this._c = null;
    this._auth = null;   // { user, password } — 断线自动重连用
    this._busy = 0;      // 正在执行的命令数(basic-ftp 不允许并发任务)
    this._chain = Promise.resolve(); // 命令串行队列(防并发把客户端踢关)
  }

  _client() {
    if (!this._c) {
      const { Client } = require('basic-ftp');
      this._c = new Client(60000);
      this._c.ftp.verbose = false;
    }
    return this._c;
  }

  async connect(host, port) {
    this.host = host;
    this.port = port || DEFAULT_PORT;
    this._client();
    // 真正的握手/登录在 login()(basic-ftp access)完成;这里先不发起 I/O,
    // 保证 connect→login 两步调用与旧行为一致。
    return;
  }

  async login(user, password) {
    this._auth = { user: user || 'anonymous', password: password || '' };
    const c = this._client();
    try {
      await c.access({ host: this.host, port: this.port, user: this._auth.user, password: this._auth.password, secure: false });
      // 部分服务器(如Serv-U v15)的 MLSD 只返回文件名、不含 type/size
      // 事实(basic-ftp 全解析成 Unknown → 前端把目录显示成文件,无法进入/下载)。
      // LIST 输出是标准 Unix/DOS 格式,类型解析可靠,因此强制走 LIST。
      c.availableListCommands = ['LIST'];
      this.connected = true;
      this.lastCode = c.lastResponse?.code || 220;
      try { this.cwd = await c.pwd(); } catch (e) { this.cwd = '/'; }
    } catch (e) {
      const msg = String((e && e.message) || e || '');
      const friendly = /SSH-|HTTP|TLS/.test(msg)
        ? '端口不是 FTP 服务(收到: ' + msg.slice(0, 80) + ')'
        : msg;
      throw new FtpError(friendly, (e && e.code) || 0);
    }
  }

  /** 连接是否还活着(控制 socket 未被服务器/超时关闭) */
  get alive() {
    return !!(this.connected && this._c && !this._c.closed);
  }

  /** 是否有命令正在执行(basic-ftp 同一时刻只允许一个任务) */
  get busy() { return this._busy > 0; }

  /** 串行执行一条命令并标记 busy。
   *  basic-ftp 同一时刻只允许一个任务,并发会直接关闭客户端;这里用 promise
   *  链把命令排队(连点文件夹 / keepalive 撞上业务命令都不会断线)。 */
  run(fn) {
    this._busy++;
    const exec = this._chain.then(fn);
    this._chain = exec.then(() => undefined, () => undefined);
    return exec.finally(() => { this._busy--; });
  }

  /** 断线后按登录凭据自动重连,并尽量回到断线前目录(失败则留在登录目录) */
  async reconnect() {
    if (!this._auth) throw new FtpError('Not connected (no credentials)', 0);
    const prevCwd = this.cwd;
    try { if (this._c) this._c.close(); } catch (e) { /* ignore */ }
    this._c = null;
    this.connected = false;
    await this.login(this._auth.user, this._auth.password);
    if (prevCwd && prevCwd !== '/' && prevCwd !== this.cwd) {
      try { await this.cd(prevCwd); } catch (e) { /* 原目录可能已被删除 */ }
    }
    return this.cwd;
  }

  async pwd() {
    const c = this._client();
    try {
      this.cwd = await c.pwd();
    } catch (e) {
      // 部分服务器（测试桩/精简实现）PWD 返回不可解析的 250 文本。
      // 此时保留 CWD 推导出的路径，不让整个会话失败。
      if (!this.cwd) throw e;
    }
    return this.cwd;
  }

  async cd(dir) {
    const c = this._client();
    const target = dir || '/';
    await c.cd(target);
    try {
      this.cwd = await c.pwd();
    } catch (e) {
      // 同上：PWD 不可解析时用 CWD 目标推导绝对路径
      this.cwd = require('path').posix.resolve(this.cwd || '/', target);
    }
    return this.cwd;
  }

  async mkdir(dir) {
    // 必须等服务器响应：ftp.send() 是 fire-and-forget，随后读 lastResponse 会拿到旧响应
    const res = await this._client().ftp.request('MKD ' + dir);
    this.lastCode = res.code;
    if (res.code >= 400) throw new FtpError('MKD failed: ' + res.code, res.code);
  }

  async list(dir) {
    const c = this._client();
    // LIST <绝对路径> 不会改变服务器当前目录,导致 client.cwd 永远停在登录值;
    // 先 CWD 进入目标目录再列当前目录,路径框/上层按钮才能跟随真实绝对路径。
    if (dir && dir !== this.cwd) {
      await c.cd(dir);
      this.cwd = await c.pwd();
    }
    try {
      return await this._listOnce(c, '');
    } catch (e) {
      // 个别 FTP 服务器在连续数据连接下 PASV 偶发失败,重试一次
      try { return await this._listOnce(c, ''); }
      catch (e2) { throw e2; }
    }
  }

  async _listOnce(c, dir) {
    const files = await c.list(dir || '');
    return files.map(f => ({
      name: f.name,
      type: f.type === 2 ? 'dir' : (f.type === 1 ? 'file' : 'unknown'),
      size: f.size || 0,
      mtime: f.rawModifiedAt ? (typeof f.rawModifiedAt.getTime === 'function' ? f.rawModifiedAt.getTime() : 0) : 0,
    }));
  }

  async delFile(remotePath) {
    const res = await this._client().ftp.request('DELE ' + remotePath);
    this.lastCode = res.code;
    if (res.code >= 400) throw new FtpError('DELE failed: ' + res.code, res.code);
    return { ok: true, code: res.code };
  }

  async rmdir(dir) {
    const res = await this._client().ftp.request('RMD ' + dir);
    this.lastCode = res.code;
    if (res.code >= 400) throw new FtpError('RMD failed: ' + res.code, res.code);
    return { ok: true, code: res.code };
  }

  async upload(localPath, remotePath, progressCb) {
    const c = this._client();
    const total = (() => { try { return fs.statSync(localPath).size; } catch (e) { return 0; } })();
    await c.uploadFrom(localPath, remotePath, {
      progress: (info) => {
        const n = info.bytesOverall || info.bytes || 0;
        if (progressCb) progressCb(n, total);
      },
    });
    // 以磁盘实际大小为权威(部分服务器不推送 SIZE/进度)
    const sent = total;
    if (progressCb) progressCb(sent, total);
    return { ok: true, code: 226, sent };
  }

  async download(remotePath, localPath, progressCb, expectedSize) {
    const c = this._client();
    // basic-ftp 通过 trackProgress 约每 500ms 上报 bytesOverall(不带 total 字段),
    // 用 UI 传入的列表大小(expectedSize)换算百分比,让进度条跟随真实下载进度。
    const onProg = (info) => {
      if (progressCb && info && typeof info.bytesOverall === 'number') {
        progressCb(info.bytesOverall, expectedSize || 0);
      }
    };
    c.trackProgress(onProg);
    try {
      await c.downloadTo(localPath, remotePath);
    } finally {
      c.trackProgress(); // 传 undefined handler 即停止上报
    }
    const received = (() => { try { return fs.statSync(localPath).size; } catch (e) { return 0; } })();
    if (progressCb) progressCb(received, received);
    return { ok: true, code: 226, received };
  }

  async quit() {
    try { await this._client().close(); } catch (e) { /* ignore */ }
    this.connected = false;
  }

  disconnect() {
    try { this._client().close(); } catch (e) { /* ignore */ }
    this.connected = false;
  }
}

// ── Session store & ops ─────────────────────────────────────────────
const ftpSessions = new Map();   // connId -> { client, webContents }

// 正在下载的任务:transferId -> { connId, client, localPath, partPath, cancelled }
// 每个下载使用独立 FTP 控制连接,因此可以并发下载同名文件、单独取消,
// 取消某个下载不会影响文件浏览或其它传输。
const activeTransfers = new Map();

// R2-05/R4/R5: connIds with an FTP login in flight. Entries carry a token so
// a cancelled/stale attempt can be superseded by a newer owner and its late
// completion cannot overwrite/delete the newer session.
const connectingFtp = new Map(); // connId -> { token, cancelled }
let ftpConnectTokenSeq = 0;

// 已被本次进程预留的本地路径(小写),用于并发下载同名文件时去重。
const reservedLocalPaths = new Set();

/**
 * 为 localDir/base 生成不冲突的本地路径:
 *   已存在 payload.bin 时依次尝试 "payload (1).bin"、"payload (2).bin"…
 * 同时避开其它正在下载、尚未落盘的同名文件(并发下载同一文件)。
 */
function reserveUniqueLocalPath(localDir, base) {
  const safe = String(base || 'download').replace(/[/\\]/g, '_');
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  let candidate = path.join(localDir, safe);
  let n = 1;
  while (fs.existsSync(candidate) || reservedLocalPaths.has(candidate.toLowerCase())) {
    candidate = path.join(localDir, stem + ' (' + n + ')' + ext);
    n++;
  }
  reservedLocalPaths.add(candidate.toLowerCase());
  return candidate;
}

function releaseLocalPath(p) {
  if (p) reservedLocalPaths.delete(p.toLowerCase());
}

/** .part 下载完成后再改成正式文件名;目标被抢占时再换一个不冲突的名字 */
function commitPartFile(partPath, desiredPath) {
  try {
    fs.renameSync(partPath, desiredPath);
    return desiredPath;
  } catch (e) {
    const alt = reserveUniqueLocalPath(path.dirname(desiredPath), path.basename(desiredPath));
    fs.renameSync(partPath, alt);
    return alt;
  }
}

function resolveRemoteDir(client, dir) {
  if (!dir) return client.cwd || '/';
  if (dir.startsWith('/')) return dir;
  return ((client.cwd === '/' || !client.cwd) ? '/' : client.cwd + '/') + dir;
}

function sizeStr(n) {
  if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

/** Build the FTP operation set. deps: { log, broadcast } */
function createFtpOps(deps) {
  const log = deps.log || ((...a) => console.log('[FTP]', ...a));

  async function connect(connId, params, options = {}) {
    if (!connId) throw new FtpError('connId is required', 0);
    const existingAttempt = connectingFtp.get(connId);
    if (existingAttempt && !existingAttempt.cancelled) {
      return { ok: false, error: 'connection already in progress: ' + connId };
    }
    const token = options && options.token !== undefined ? options.token : (++ftpConnectTokenSeq);
    const attempt = { token, cancelled: false };
    connectingFtp.set(connId, attempt);
    const isCurrent = () => {
      if (connectingFtp.get(connId) !== attempt || attempt.cancelled) return false;
      if (options && typeof options.guard === 'function') {
        try { return options.guard() === true; } catch (e) { return false; }
      }
      return true;
    };
    try {
      if (options && typeof options.guard === 'function' && !isCurrent()) {
        return { ok: false, error: 'connection ownership lost: ' + connId };
      }
      // Reconnect replaces any existing session with the same connId.
      if (ftpSessions.has(connId)) {
        try { ftpSessions.get(connId).client.disconnect(); } catch (e) {}
        ftpSessions.delete(connId);
      }
      const client = new FtpClient(log);
      const host = params && params.host;
      const port = parseInt((params && params.port) || DEFAULT_PORT, 10);
      if (!host) throw new FtpError('host is required', 0);
      await client.connect(host, port);
      await client.login((params && params.username) || '', (params && params.password) || '');
      if (!isCurrent()) {
        try { client.disconnect(); } catch (e) { /* ignore */ }
        return { ok: false, error: 'connection ownership lost: ' + connId };
      }
      const entry = { client };
      ftpSessions.set(connId, entry);
      if (options && typeof options.onEntry === 'function') options.onEntry(entry);
      return { ok: true, code: client.lastCode, cwd: client.cwd };
    } finally {
      if (connectingFtp.get(connId) === attempt) connectingFtp.delete(connId);
    }
  }

  /** R5: cancel an in-flight connect attempt (used on WebBridge disconnect). */
  function cancelPendingConnect(connId, token) {
    const a = connectingFtp.get(connId);
    if (!a) return false;
    if (token !== undefined && a.token !== token) return false;
    a.cancelled = true;
    connectingFtp.delete(connId);
    return true;
  }

  async function getClient(connId) {
    const s = ftpSessions.get(connId);
    if (!s || !s.client) throw new FtpError('Not connected (connId ' + connId + ')', 0);
    const client = s.client;
    // 空闲被服务器踢掉 / 控制连接超时关闭后,下一次操作自动重连(用户无感)
    if (!client.alive) {
      await client.run(async () => {
        if (client.alive) return; // 排队期间已被别的操作重连好
        log('[FTP] reconnect ' + connId);
        await client.reconnect();
      });
    }
    return client;
  }

  function emitProgress(connId, evt) {
    const s = ftpSessions.get(connId);
    if (s && s.webContents && typeof s.webContents.send === 'function' && !s.webContents.isDestroyed()) {
      s.webContents.send('ftp:progress:' + connId, evt);
    }
  }

  async function list(connId, dir) {
    const client = await getClient(connId);
    const items = await client.run(() => client.list(dir || ''));
    return { ok: true, cwd: client.cwd, items };
  }

  async function pwd(connId) {
    const client = await getClient(connId);
    await client.run(() => client.pwd());
    return { ok: true, cwd: client.cwd };
  }

  async function cwd(connId, dir) {
    const client = await getClient(connId);
    await client.run(() => client.cd(dir));
    return { ok: true, cwd: client.cwd };
  }

  async function mkdir(connId, dir) {
    const client = await getClient(connId);
    await client.run(() => client.mkdir(dir));
    return { ok: true };
  }

  async function del(connId, remotePathStr) {
    const client = await getClient(connId);
    return client.run(async () => {
      const parent = path.posix.dirname(remotePathStr);
      const base = path.posix.basename(remotePathStr);
      let items = [];
      try { items = await client.list(parent || '/'); } catch (e) { items = []; }
      const found = items.find((i) => i.name === base);
      if (found && found.type === 'dir') {
        await client.rmdir(remotePathStr);
        return { ok: true, kind: 'dir' };
      }
      try {
        await client.delFile(remotePathStr);
        return { ok: true, kind: 'file' };
      } catch (e) {
        try { await client.rmdir(remotePathStr); return { ok: true, kind: 'dir' }; } catch (e2) { throw e; }
      }
    });
  }

  async function upload(connId, localPath, remoteDir) {
    const client = await getClient(connId);
    const base = path.basename(localPath);
    const targetDir = resolveRemoteDir(client, remoteDir);
    const remotePath = (targetDir === '/' ? '/' : targetDir + '/') + base;

    // 同名文件不覆盖:先列目录确认,存在就直接返回明确错误。
    // 之前直接 STOR,部分 FTP 服务器遇到已存在文件会一直挂起,UI 看起来"没响应"。
    let exists = false;
    try {
      const entries = await client.list(targetDir);
      exists = entries.some((e) => e.name === base);
    } catch (e) {
      return {
        ok: false,
        error: '无法检查远端目录: ' + ((e && e.message) || e),
        file: base,
        remotePath,
      };
    }
    if (exists) {
      return {
        ok: false,
        code: 'EEXIST',
        error: '同名文件已存在，无法上传',
        file: base,
        remotePath,
      };
    }

    const res = await client.run(() => client.upload(localPath, remotePath, (sent, total) => {
      emitProgress(connId, { op: 'upload', file: base, sent, total, size: sizeStr(total || sent), pct: total ? Math.round((sent / total) * 100) : 0 });
    }));
    return { ok: res.ok, error: res.error || undefined, file: base, remotePath };
  }

  async function download(connId, remotePath, localDir, expectedSize, transferId) {
    const session = ftpSessions.get(connId);
    if (!session || !session.client) throw new FtpError('Not connected (connId ' + connId + ')', 0);
    const src = session.client;
    const tid = transferId || ('dl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    const base = path.posix.basename(remotePath);
    if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });

    // 同名文件不覆盖:自动使用 "name (1).ext" / "name (2).ext"…
    const reservedPath = reserveUniqueLocalPath(localDir, base);
    // 先写 .part,成功后才改成正式文件名 → 取消/失败不会留下半截的正式文件
    const partPath = reservedPath + '.part';
    const dlClient = new FtpClient(log);
    const entry = { connId, client: dlClient, localPath: reservedPath, partPath, cancelled: false };
    activeTransfers.set(tid, entry);
    let committedPath = null;

    try {
      if (entry.cancelled) throw new FtpError('已取消', 0);
      await dlClient.connect(src.host, src.port);
      await dlClient.login(
        (src._auth && src._auth.user) || 'anonymous',
        (src._auth && src._auth.password) || '',
      );
      if (entry.cancelled) throw new FtpError('已取消', 0);
      await dlClient.download(remotePath, partPath, (received, total) => {
        const t = total || expectedSize || received;
        emitProgress(connId, {
          id: tid, op: 'download', file: base, sent: received, total: t,
          size: sizeStr(t), pct: t ? Math.min(100, Math.round((received / t) * 100)) : 0,
        });
      }, expectedSize);
      if (entry.cancelled) throw new FtpError('已取消', 0);

      const localPath = commitPartFile(partPath, reservedPath);
      committedPath = localPath;
      const received = (() => { try { return fs.statSync(localPath).size; } catch (e) { return 0; } })();
      return { ok: true, file: path.basename(localPath), localPath, received };
    } catch (e) {
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (e2) { /* ignore */ }
      if (entry.cancelled) return { ok: false, cancelled: true, error: '已取消', file: base };
      return { ok: false, error: (e && e.message) || '下载失败', file: base };
    } finally {
      activeTransfers.delete(tid);
      releaseLocalPath(reservedPath);
      // commitPartFile 在目标被抢占时会换名,释放那个预留名
      if (committedPath && committedPath !== reservedPath) releaseLocalPath(committedPath);
      try { dlClient.disconnect(); } catch (e) { /* ignore */ }
    }
  }

  /** 取消一个正在下载的任务(只关闭该下载自己的连接,不影响会话)。
   *  R2-05: when ownerConnId is supplied, only cancel transfers belonging to
   *  that FTP connection (WebBridge ownership / cross-client protection). */
  function cancel(transferId, ownerConnId) {
    const t = activeTransfers.get(transferId);
    if (!t) return { ok: false, error: 'transfer not found' };
    if (ownerConnId !== undefined && ownerConnId !== null && t.connId !== ownerConnId) {
      return { ok: false, error: 'transfer not owned by this connection' };
    }
    t.cancelled = true;
    try { t.client.disconnect(); } catch (e) { /* ignore */ }
    return { ok: true };
  }

  function disconnect(connId) {
    const expectedEntry = arguments.length > 1 ? arguments[1] : undefined;
    const s = ftpSessions.get(connId);
    // R5: stale rollback must not cancel a newer owner's transfers/session.
    if (expectedEntry !== undefined && s !== expectedEntry) {
      return { ok: false, stale: true, error: 'stale connection' };
    }
    // 关标签/断开连接时,把该会话下正在下载的任务一并取消
    for (const [tid, t] of activeTransfers) {
      if (t.connId === connId) cancel(tid);
    }
    if (s) { try { s.client.disconnect(); } catch (e) {} ftpSessions.delete(connId); }
    return { ok: true };
  }

  // 空闲保活:每 30s 发一次 PWD(等效 NOOP),避免服务器把长时间无命令的
// 控制连接踢掉(Serv-U 常见 5~10 分钟空闲超时)。basic-ftp 同一时刻
// 只允许一个任务,所以只在没有业务命令执行时发;失败则标记断线,下一次
// 操作由 getClient() 自动重连。
const KEEPALIVE_MS = 30000;
const keepaliveTimer = setInterval(async () => {
  for (const [connId, s] of ftpSessions) {
    const c = s.client;
    if (!c || !c.connected || c.busy) continue;
    try {
      await c.run(() => c.pwd());
    } catch (e) {
      c.connected = false;
      log('[FTP] keepalive failed (' + connId + '): ' + ((e && e.message) || e));
    }
  }
}, KEEPALIVE_MS);
if (typeof keepaliveTimer.unref === 'function') keepaliveTimer.unref();

function cleanupAll() {
    clearInterval(keepaliveTimer);
    for (const tid of Array.from(activeTransfers.keys())) cancel(tid);
    for (const [, s] of ftpSessions) { try { s.client.disconnect(); } catch (e) {} }
    ftpSessions.clear();
  }

  return {
    connect, list, pwd, cwd, mkdir, del, upload, download, cancel, disconnect,
    cancelPendingConnect,
    emitProgress, cleanupAll, sessions: ftpSessions, getClient,
    activeTransfers,
  };
}

/**
 * Register ftp:* IPC handlers.
 * deps: { ipcMain, log }
 * Optionally override progress broadcasting with deps.broadcast(connId, evt).
 */
function registerFtpIpc(deps) {
  if (!deps || !deps.ipcMain) throw new Error('ftp-ipc: ipcMain is required');
  const ops = createFtpOps(deps);
  const { ipcMain } = deps;

  if (typeof deps.broadcast === 'function') {
    // Caller-provided broadcaster wins (e.g. WebBridge fan-out).
    const customBroadcast = deps.broadcast;
    ops.emitProgress = (connId, evt) => customBroadcast(connId, { type: 'ftp:progress', data: evt });
  }

  function trackSender(event, connId) {
    const s = ops.sessions.get(connId);
    if (s) s.webContents = event.sender;
    else ops.sessions.set(connId, { webContents: event.sender });
  }

  ipcMain.handle('ftp:connect', async (event, params) => {
    const connId = params && params.connId;
    if (!connId) return { ok: false, error: 'connId required' };
    let connectParams = params;
    if (params && params.connectionId && (params.password === undefined || params.password === '')
        && typeof deps.resolveConnectionPassword === 'function') {
      const pw = deps.resolveConnectionPassword(params.connectionId, params.password);
      if (!pw || !pw.ok) return { ok: false, error: (pw && pw.error) || 'connection password unavailable' };
      connectParams = { ...params, password: pw.password };
    }
    trackSender(event, connId);
    try { return await ops.connect(connId, connectParams); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:list', async (event, params) => {
    try { return await ops.list(params && params.connId, params && params.dir); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:pwd', async (event, params) => {
    try { return await ops.pwd(params && params.connId); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:cwd', async (event, params) => {
    try { return await ops.cwd(params && params.connId, params && params.dir); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:mkdir', async (event, params) => {
    try { return await ops.mkdir(params && params.connId, params && params.dir); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:delete', async (event, params) => {
    try { return await ops.del(params && params.connId, params && params.path); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:upload', async (event, params) => {
    const connId = params && params.connId;
    if (!connId) return { ok: false, error: 'connId required' };
    trackSender(event, connId);
    try { return await ops.upload(connId, params && params.localPath, params && params.remoteDir); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:download', async (event, params) => {
    const connId = params && params.connId;
    if (!connId) return { ok: false, error: 'connId required' };
    trackSender(event, connId);
    try { return await ops.download(connId, params && params.remotePath, params && params.localDir, params && params.expectedSize, params && params.transferId); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:cancel', (event, params) => {
    try { return ops.cancel(params && params.transferId, params && params.connId); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('ftp:disconnect', (event, params) => ops.disconnect(params && params.connId));

  // Expose ops for main.cjs WebBridge delegation.
  return ops;
}

module.exports = { registerFtpIpc, createFtpOps, FtpClient, FtpError };