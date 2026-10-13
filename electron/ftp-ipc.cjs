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
    const c = this._client();
    try {
      await c.access({ host: this.host, port: this.port, user: user || 'anonymous', password: password || '', secure: false });
      // 部分服务器(如本内网 Serv-U v15)的 MLSD 只返回文件名、不含 type/size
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

  async pwd() {
    const c = this._client();
    this.cwd = await c.pwd();
    return this.cwd;
  }

  async cd(dir) {
    const c = this._client();
    await c.cd(dir || '/');
    this.cwd = await c.pwd();
    return this.cwd;
  }

  async mkdir(dir) {
    await this._client().ftp.send('MKD ' + dir);
    const res = this._c.lastResponse || { code: 226 };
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
    await this._client().ftp.send('DELE ' + remotePath);
    const res = this._c.lastResponse || { code: 250 };
    this.lastCode = res.code;
    if (res.code >= 400) throw new FtpError('DELE failed: ' + res.code, res.code);
    return { ok: true, code: res.code };
  }

  async rmdir(dir) {
    await this._client().ftp.send('RMD ' + dir);
    const res = this._c.lastResponse || { code: 250 };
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

  async function connect(connId, params) {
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
    ftpSessions.set(connId, { client });
    return { ok: true, code: client.lastCode, cwd: client.cwd };
  }

  function getClient(connId) {
    const s = ftpSessions.get(connId);
    if (!s || !s.client || !s.client.connected) throw new FtpError('Not connected (connId ' + connId + ')', 0);
    return s.client;
  }

  function emitProgress(connId, evt) {
    const s = ftpSessions.get(connId);
    if (s && s.webContents && typeof s.webContents.send === 'function' && !s.webContents.isDestroyed()) {
      s.webContents.send('ftp:progress:' + connId, evt);
    }
  }

  async function list(connId, dir) {
    const client = getClient(connId);
    const items = await client.list(dir || '');
    return { ok: true, cwd: client.cwd, items };
  }

  async function pwd(connId) {
    const client = getClient(connId);
    await client.pwd();
    return { ok: true, cwd: client.cwd };
  }

  async function cwd(connId, dir) {
    const client = getClient(connId);
    await client.cd(dir);
    return { ok: true, cwd: client.cwd };
  }

  async function mkdir(connId, dir) {
    const client = getClient(connId);
    await client.mkdir(dir);
    return { ok: true };
  }

  async function del(connId, remotePathStr) {
    const client = getClient(connId);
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
  }

  async function upload(connId, localPath, remoteDir) {
    const client = getClient(connId);
    const base = path.basename(localPath);
    const targetDir = resolveRemoteDir(client, remoteDir);
    const remotePath = (targetDir === '/' ? '/' : targetDir + '/') + base;
    const res = await client.upload(localPath, remotePath, (sent, total) => {
      emitProgress(connId, { op: 'upload', file: base, sent, total, size: sizeStr(total || sent), pct: total ? Math.round((sent / total) * 100) : 0 });
    });
    return { ok: res.ok, error: res.error || undefined, file: base, remotePath };
  }

  async function download(connId, remotePath, localDir, expectedSize) {
    const client = getClient(connId);
    const base = path.posix.basename(remotePath);
    if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
    const localPath = path.join(localDir, base.replace(/[/\\]/g, '_'));
    const res = await client.download(remotePath, localPath, (received, total) => {
      const t = total || expectedSize || received;
      emitProgress(connId, { op: 'download', file: base, sent: received, total: t, size: sizeStr(t), pct: t ? Math.min(100, Math.round((received / t) * 100)) : 0 });
    }, expectedSize);
    return { ok: res.ok, error: res.error || undefined, file: base, localPath };
  }

  function disconnect(connId) {
    const s = ftpSessions.get(connId);
    if (s) { try { s.client.disconnect(); } catch (e) {} ftpSessions.delete(connId); }
    return { ok: true };
  }

  function cleanupAll() {
    for (const [, s] of ftpSessions) { try { s.client.disconnect(); } catch (e) {} }
    ftpSessions.clear();
  }

  return {
    connect, list, pwd, cwd, mkdir, del, upload, download, disconnect,
    emitProgress, cleanupAll, sessions: ftpSessions, getClient,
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
    trackSender(event, connId);
    try { return await ops.connect(connId, params); }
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
    try { return await ops.download(connId, params && params.remotePath, params && params.localDir, params && params.expectedSize); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:disconnect', (event, params) => ops.disconnect(params && params.connId));

  // Expose ops for main.cjs WebBridge delegation.
  return ops;
}

module.exports = { registerFtpIpc, createFtpOps, FtpClient, FtpError };