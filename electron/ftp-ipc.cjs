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

const net = require('net');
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

/** Minimal stateful FTP client. One instance per session. */
class FtpClient {
  constructor(log) {
    this.log = log || ((...args) => console.log('[FTP]', ...args));
    this.socket = null;
    this.host = '';
    this.port = DEFAULT_PORT;
    this.buffer = '';
    this.pending = null;   // { lines, multiline, resolve, reject, timer }
    this.cwd = '/';
    this.connected = false;
    this.lastCode = 0;
    this.lastText = '';
  }

  // ── Control connection ────────────────────────────────────────────
  connect(host, port) {
    this.host = host;
    this.port = port || DEFAULT_PORT;
    return new Promise((resolve, reject) => {
      // Wait for the server greeting (220) before resolving.
      this._arm({ resolve, reject, greeting: true });
      const sock = net.connect({ host: this.host, port: this.port });
      const timer = setTimeout(() => {
        try { sock.destroy(); } catch (e) {}
        reject(new FtpError('Connection to ' + this.host + ':' + this.port + ' timed out', 0));
      }, 20000);
      sock.on('error', (e) => {
        clearTimeout(timer);
        reject(new FtpError('Cannot connect to ' + this.host + ':' + this.port + ' - ' + e.message, 0));
      });
      sock.on('connect', () => {
        clearTimeout(timer);
        this.socket = sock;
        this.buffer = '';
        this.connected = true;
        sock.setNoDelay(true);
        sock.on('data', (d) => this._onData(d));
        sock.on('error', (e) => this._onSocketError(e));
        sock.on('close', () => this._onSocketClose());
        // Greeting reply will arrive asynchronously; resolve happens in _feedReply.
      });
    });
  }

  _arm({ resolve, reject, greeting }) {
    // Cancel any previously armed pending (should not happen with serial calls).
    if (this.pending) {
      if (this.pending.timer) clearTimeout(this.pending.timer);
      this.pending.reject(new FtpError('Superseded by new command', 0));
      this.pending = null;
    }
    this.pending = { lines: [], multiline: false, complete: false, resolve, reject, greeting: !!greeting };
    if (!greeting) {
      this.pending.timer = setTimeout(() => {
        if (this.pending && !this.pending.complete) {
          const p = this.pending;
          this.pending = null;
          p.reject(new FtpError('Command reply timeout', 0));
        }
      }, CONTROL_TIMEOUT);
    }
  }

  _onData(chunk) {
    this.buffer += chunk.toString('utf8');
    let idx;
    // Split into lines on \r\n or \n.
    while (this.buffer.length) {
      const cr = this.buffer.indexOf('\r\n');
      const lf = this.buffer.indexOf('\n');
      if (lf === -1 && cr === -1) break;
      const end = cr !== -1 && lf !== -1 ? Math.min(cr, lf) : (lf !== -1 ? lf : cr);
      const line = this.buffer.slice(0, end).replace(/\r$/, '');
      this.buffer = this.buffer.slice(end + (this.buffer[end + 1] === '\n' ? 2 : 1));
      if (line.trim()) this._feedReply(line);
    }
  }

  _feedReply(line) {
    if (!this.pending) return;
    const p = this.pending;
    // Code is the first 3 chars if they are digits.
    const codeMatch = line.match(/^(\d{3})([ -])(.*)$/);
    if (codeMatch) {
      const code = parseInt(codeMatch[1], 10);
      const sep = codeMatch[2];
      const text = codeMatch[3];
      // 1xx (100-199) are preliminary replies (e.g. "150 Opening data").
      // They are NEVER terminal: keep waiting for the final code.
      if (code >= 100 && code < 200) return;
      p.lines.push(line);
      if (!p.multiline && sep === '-') {
        p.multiline = true;
        return; // keep collecting the multiline body
      }
      if (p.multiline && sep === '-') return; // continued multiline line
      // Final reply line (2xx-5xx with space separator).
      this.pending = null;
      if (p.timer) clearTimeout(p.timer);
      this.lastCode = code;
      this.lastText = p.lines.join('\n');
      if (code >= 400) {
        p.reject(new FtpError(this.lastText, code));
      } else {
        p.resolve({ code, text: this.lastText });
      }
    } else {
      // Malformed line — usually a banner or trailing text. Skip quietly.
      this.log('[FTP] (skip malformed line)', line);
    }
  }

  _onSocketError(e) {
    this.connected = false;
    this._failPending(new FtpError('Connection error: ' + e.message, 0));
  }

  _onSocketClose() {
    this.connected = false;
    this._failPending(new FtpError('Connection closed', 0));
  }

  _failPending(err) {
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
  }

  // ── Command plumbing ──────────────────────────────────────────────
  async _command(cmd) {
    if (!this.socket || !this.connected) throw new FtpError('Not connected', 0);
    const result = await new Promise((resolve, reject) => {
      this._arm({ resolve, reject });
      this.log('[FTP] C:', cmd);
      this.socket.write(cmd + '\r\n');
    });
    return result;
  }

  // ── Auth ──────────────────────────────────────────────────────────
  async login(username, password) {
    const user = await this._command('USER ' + (username || 'anonymous'));
    if (user.code === 331 || user.code === 332) {
      await this._command('PASS ' + (password || ''));
    }
    this.cwd = '/';
    return this.lastCode;
  }

  async pwd() {
    const res = await this._command('PWD');
    const m = res.text.match(/"([^"]+)"/);
    if (m) this.cwd = m[1];
    return this.cwd;
  }

  /** Change working directory. */
  async cd(dir) {
    await this._command('CWD ' + dir);
    try { await this.pwd(); } catch (e) {}
    return this.cwd;
  }

  async mkdir(dir) {
    return this._command('MKD ' + dir);
  }

  async rmdir(dir) {
    return this._command('RMD ' + dir);
  }

  async delFile(file) {
    return this._command('DELE ' + file);
  }

  // ── Passive data connection ───────────────────────────────────────
  async _openPassive() {
    const reply = await this._command('PASV');
    if (reply.code !== 227) throw new FtpError('PASV rejected: ' + reply.text, reply.code);
    const m = reply.text.match(/\((\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3})\)/);
    if (!m) throw new FtpError('Cannot parse PASV reply: ' + reply.text, reply.code);
    const a = m[1], b = m[2], c = m[3], d = m[4];
    const dataHost = a + '.' + b + '.' + c + '.' + d;
    const dataPort = parseInt(m[5], 10) * 256 + parseInt(m[6], 10);
    // Some servers advertise 0.0.0.0 meaning "use the control host".
    const useHost = (dataHost === '0.0.0.0') ? this.host : dataHost;

    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: useHost, port: dataPort });
      const timer = setTimeout(() => {
        try { sock.destroy(); } catch (e) {}
        reject(new FtpError('Data connection to ' + useHost + ':' + dataPort + ' timed out', 0));
      }, DATA_TIMEOUT);
      sock.on('error', (e) => {
        clearTimeout(timer);
        reject(new FtpError('Data connection error: ' + e.message, 0));
      });
      sock.on('connect', () => {
        clearTimeout(timer);
        sock.setNoDelay(true);
        resolve(sock);
      });
    });
  }

  // ── File listing ──────────────────────────────────────────────────
  _parseMlsd(line) {
    const split = line.indexOf(' ');
    if (split === -1) return null;
    const facts = line.slice(0, split);
    const name = line.slice(split + 1);
    const get = (k) => {
      const m = facts.match(new RegExp('[; ]?' + k + '=([^; ]*)'));
      return m ? m[1] : undefined;
    };
    if (!name) return null;
    const type = get('type');
    const size = parseInt(get('size') || '0', 10);
    const mod = get('modify');
    return {
      name,
      type: type === 'dir' ? 'dir' : (type === 'file' ? 'file' : 'unknown'),
      size: isNaN(size) ? 0 : size,
      mtime: mod ? mod.replace(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3 $4:$5:$6') : '',
    };
  }

  _parseList(line) {
    const m = line.match(/^([-d])([rwxstST-]{9})\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}:\d{2}|\d{4})\s+(.+)$/);
    if (!m) return { name: line.trim(), type: 'unknown', size: 0, mtime: '' };
    return {
      name: m[7],
      type: m[1] === 'd' ? 'dir' : 'file',
      size: parseInt(m[3], 10) || 0,
      mtime: m[4] + ' ' + m[5] + ' ' + m[6],
    };
  }

  async list(dir) {
    const target = dir && dir.length ? dir : (this.cwd || '/');
    let data;
    // Prefer MLSD; fall back to LIST on servers that reject it.
    try {
      data = await this._transfer('MLSD ' + target);
    } catch (e) {
      if (e instanceof FtpError && [500, 501, 502, 504, 425].includes(e.ftpCode)) {
        data = await this._transfer('LIST ' + target);
      } else {
        throw e;
      }
    }
    const text = (data || Buffer.alloc(0)).toString('utf8');
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    const mlsdMode = lines.some((l) => l.includes('type=')) || (text.trim() !== '' && lines[0] && /^type=/.test(lines[0].split(' ')[0]));
    const items = [];
    for (const line of lines) {
      const entry = mlsdMode ? this._parseMlsd(line) : this._parseList(line);
      if (!entry) continue;
      if (entry.name === '.' || entry.name === '..') continue;
      items.push(entry);
    }
    return items;
  }

  // Run a transfer command on a passive data connection; returns Buffer.
  async _transfer(cmd) {
    const dataSock = await this._openPassive();
    const chunks = [];
    let dataErr = null;
    dataSock.on('data', (d) => chunks.push(d));
    dataSock.on('error', (e) => { dataErr = e; });
    // Wait for the command reply (150 ... 226) while data streams in.
    await this._command(cmd);
    await this._awaitDataEnd(dataSock, { quietMs: 800, maxMs: 20000 });
    if (dataErr) throw new FtpError('Data error: ' + dataErr.message, 0);
    return Buffer.concat(chunks);
  }

  // Wait until the data socket finished delivering bytes.
  // Signal: 'end'/'close', or a quiet period after the last chunk,
  // or the hard ceiling — whichever comes first.
  // When closeOnEnd is set, terminate our side of the data socket after the
  // peer signals EOF, so the server observes close and completes (226).
  async _awaitDataEnd(dataSock, { quietMs = 800, maxMs = 15000, closeOnEnd = false } = {}) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          clearTimeout(hard);
          if (quiet) clearTimeout(quiet);
          if (closeOnEnd) { try { dataSock.end(); } catch (e) {} }
          resolve();
        }
      };
      const hard = setTimeout(finish, maxMs);
      let quiet = null;
      const armQuiet = () => {
        if (quiet) clearTimeout(quiet);
        quiet = setTimeout(finish, quietMs);
      };
      dataSock.on('data', armQuiet);
      dataSock.on('end', finish);
      dataSock.on('close', finish);
      armQuiet();
    });
  }

  // ── Upload / Download ─────────────────────────────────────────────
  async upload(localFile, remotePath, onProgress) {
    const stat = fs.statSync(localFile);
    await this._command('TYPE I');
    const dataSock = await this._openPassive();
    // Issue STOR; server begins accepting bytes once it answers 150.
    const stCmd = this._command('STOR ' + remotePath);
    const rs = fs.createReadStream(localFile);
    let sent = 0;
    let uploadErr = null;
    rs.on('error', (e) => { uploadErr = e; try { dataSock.destroy(); } catch (e2) {} });
    rs.on('data', (d) => { sent += d.length; if (onProgress) onProgress(sent, stat.size); });
    rs.pipe(dataSock);
    try {
      const res = await stCmd;
      await this._awaitDataEnd(dataSock, { quietMs: 500, maxMs: 20000 });
      if (uploadErr) return { ok: false, error: 'Upload failed: ' + uploadErr.message, sent };
      return { ok: true, code: res.code, sent };
    } catch (e) {
      try { dataSock.destroy(); } catch (e2) {}
      throw e;
    }
  }

  async download(remoteFile, localPath, onProgress) {
    await this._command('TYPE I');
    const dataSock = await this._openPassive();

    // Wire the data consumer BEFORE issuing RETR: bytes may arrive (and the
    // socket may half-close) while the 226 reply is still in flight. Missing
    // the 'end' event would deadlock the data wait.
    const ws = fs.createWriteStream(localPath);
    let writeErr = null;
    ws.on('error', (e) => { writeErr = e; });
    let received = 0;
    let total = 0;
    dataSock.on('data', (d) => { received += d.length; if (onProgress) onProgress(received, total); });
    dataSock.pipe(ws);

    const retrCmd = this._command('RETR ' + remoteFile);

    // Wait for data completion: server half-closes (dataSock 'end') when the
    // file is fully transmitted. Only then do we close our side, which lets
    // the server emit 226 for retrCmd.
    await this._awaitDataEnd(dataSock, { quietMs: 3000, maxMs: 60000, closeOnEnd: true });
    if (writeErr) throw new FtpError('Write error: ' + writeErr.message, 0);

    const res = await retrCmd;
    return { ok: true, code: res.code, received };
  }

  async quit() {
    try { await this._command('QUIT'); } catch (e) {}
    this.disconnect();
  }

  disconnect() {
    try {
      if (this.socket) { this.socket.destroy(); this.socket = null; }
    } catch (e) {}
    this.connected = false;
    this._failPending(new FtpError('Disconnected', 0));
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

  async function download(connId, remotePath, localDir) {
    const client = getClient(connId);
    const base = path.posix.basename(remotePath);
    if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
    const localPath = path.join(localDir, base.replace(/[/\\]/g, '_'));
    const res = await client.download(remotePath, localPath, (received, total) => {
      emitProgress(connId, { op: 'download', file: base, sent: received, total, size: sizeStr(total || received), pct: total ? Math.round((received / total) * 100) : 0 });
    });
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
    try { return await ops.download(connId, params && params.remotePath, params && params.localDir); }
    catch (e) { return { ok: false, error: e.message, ftpCode: e.ftpCode || 0 }; }
  });

  ipcMain.handle('ftp:disconnect', (event, params) => ops.disconnect(params && params.connId));

  // Expose ops for main.cjs WebBridge delegation.
  return ops;
}

module.exports = { registerFtpIpc, createFtpOps, FtpClient, FtpError };