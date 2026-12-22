/**
 * log-session.cjs — Log capture/session management for SeeleLink.
 *
 * The "log save scheme" is the core value here: when capturing device logs
 * (logcat via adb, serial logs, debug output) the amount can explode for a
 * TV under load (noisy system services spam millions of lines). This module owns the
 * storage lifecycle so a debug session never grows unbounded:
 *
 *   - Per-device session dir:  <logsRoot>/<device>/<sessionId>/
 *       sessionId = YYYYMMDD-HHMMSS[-suffix]
 *   - Single-file SIZE ROLLOVER: when the active capture file reaches
 *       maxFileMb it rolls to seg-0001.log, seg-0002.log, …
 *   - GLOBAL QUOTA + CLEANUP: total <logsRoot> must stay under maxTotalMb.
 *       When exceeded, oldest sessions are removed (LRU by mtime) until
 *       back under quota. This is the "超出要清理" requirement.
 *   - Tag filtering on ingest: captureLogcat(deviceId, {tags, excludeTags})
 *       applies tag whitelist/blacklist BEFORE writing, so spam never
 *       lands on disk.
 *
 * IPC surface (registered via registerLogSessionIpc):
 *   log-session:start      -> runs logcat continuously (child process), rollout + quota
 *   log-session:stop       -> stops active capture, returns final session info
 *   log-session:list       -> sessions under logsRoot (with sizes)
 *   log-session:sessions   -> alias of list
 *   log-session:open       -> open session folder in OS file manager
 *   log-session:delete     -> delete one session dir
 *   log-session:cleanup    -> enforce quota now
 *   log-session:config     -> get/set { logsRoot, maxFileMb, maxTotalMb }
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { ensurePrivateDir, hardenFile } = require('./secure-fs.cjs');
const { redactText } = require('./log-redact.cjs');

// ── Defaults (all overridable via config) ────────────────────────────
const DEF_LOGS_ROOT = path.join(os.homedir(), '.seelelink', 'logs');
const DEF_MAX_FILE_MB = 50;     // per capture file before rollout
const DEF_MAX_TOTAL_MB = 500;   // whole logs dir quota
const MB = 1024 * 1024;

function dirSizeMb(dir) {
  let bytes = 0;
  try {
    const walk = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full);
        else bytes += fs.statSync(full).size;
      }
    };
    if (fs.existsSync(dir)) walk(dir);
  } catch (e) { /* ignore */ }
  return bytes / MB;
}

function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; }
}

function safeName(s) {
  return String(s || '').replace(/[^a-zA-Z0-9._-]/g, '_') || 'device';
}

function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function createLogSessionOps(deps) {
  const log = deps.log || ((...a) => console.log('[log-session]', ...a));
  const findAdb = deps.findAdbPath || (() => 'adb');
  // Test hook: override how the logcat child is spawned (e.g. inject a fake
  // logcat stepper). Called as spawnAdb(device, args?) -> ChildProcess.
  const spawnAdbOverride = deps.spawnAdb || null;
  // Open a folder in the OS file manager. Main passes Electron shell.openPath;
  // the default keeps this module usable in offline tests.
  const openFolder = deps.openFolder || ((dir) => {
    const cmd = process.platform === 'win32' ? 'explorer' : (process.platform === 'darwin' ? 'open' : 'xdg-open');
    try { execFile(cmd, [dir], () => {}); } catch (e) { /* ignore */ }
  });

  let config = { logsRoot: DEF_LOGS_ROOT, maxFileMb: DEF_MAX_FILE_MB, maxTotalMb: DEF_MAX_TOTAL_MB };
  const active = new Map(); // connId -> { proc, sessionDir, seg, bytes, device, tags, startedAt }

  function ensureRoot() {
    // D-01: logs root is 0700.
    ensurePrivateDir(config.logsRoot);
  }

  /** Enforce total quota: delete oldest sessions until under maxTotalMb. */
  function cleanup() {
    ensureRoot();
    // Collect all session dirs (logsRoot/<device>/<session>)
    const sessions = []; // { device, session, dir, mtime, sizeMb }
    for (const devEnt of listDir(config.logsRoot)) {
      if (!devEnt.isDirectory()) continue;
      const devDir = path.join(config.logsRoot, devEnt.name);
      for (const sesEnt of listDir(devDir)) {
        if (!sesEnt.isDirectory()) continue;
        const dir = path.join(devDir, sesEnt.name);
        try {
          sessions.push({ device: devEnt.name, session: sesEnt.name, dir, mtime: fs.statSync(dir).mtime.getTime(), sizeMb: dirSizeMb(dir) });
        } catch (e) { sessions.push({ device: devEnt.name, session: sesEnt.name, dir, mtime: 0, sizeMb: 0 }); }
      }
    }
    let total = sessions.reduce((a, s) => a + s.sizeMb, 0);
    const over = total - config.maxTotalMb;
    if (over <= 0) return { ok: true, totalMb: total, removed: [], before: total, over: false };

    sessions.sort((a, b) => a.mtime - b.mtime); // oldest first
    const removed = [];
    let i = 0;
    while (total > config.maxTotalMb && i < sessions.length) {
      const s = sessions[i++];
      try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch (e) { continue; }
      total = dirSizeMb(config.logsRoot);
      removed.push({ session: s.session, device: s.device, sizeMb: s.sizeMb });
    }
    return { ok: true, totalMb: total, removed, before: total + removed.reduce((a, r) => a + r.sizeMb, 0), over: true };
  }

  /** Roll the active session file to seg-NNN if it exceeds maxFileMb. */
  function maybeRoll(sess) {
    if (sess.bytes > config.maxFileMb * MB) {
      sess.seg += 1;
      const segFile = path.join(sess.sessionDir, 'seg-' + String(sess.seg).padStart(4, '0') + '.log');
      sess.ws.close();
      sess.ws = fs.createWriteStream(segFile, { flags: 'a', mode: 0o600 });
      hardenFile(segFile);
      sess.bytes = 0;
      log('[log-session] rolled to', segFile);
    }
  }

  function matchesTags(line, tags, excludeTags) {
    if (excludeTags && excludeTags.length) {
      for (const t of excludeTags) if (line.includes(t)) return false;
    }
    if (tags && tags.length) {
      for (const t of tags) if (line.includes(t)) return true;
      return false;
    }
    return true;
  }

  /** Start a logcat capture for a device. Writes to a managed session dir. */
  function startLogcat(connId, params) {
    if (active.has(connId)) { stopLogcat(connId); }
    const device = safeName(params && params.device);
    const tags = Array.isArray(params && params.tags) ? params.tags : [];
    const excludeTags = Array.isArray(params && params.excludeTags) ? params.excludeTags : [];
    const suffix = params && params.suffix ? String(params.suffix) : '';
    const sesId = nowStamp() + (suffix ? '-' + suffix : '');

    ensureRoot();
    const devDir = path.join(config.logsRoot, device);
    ensurePrivateDir(devDir);
    const sessionDir = path.join(devDir, sesId);
    ensurePrivateDir(sessionDir);
    const firstFile = path.join(sessionDir, (params && params.fileName) || 'seg-0001.log');
    const ws = fs.createWriteStream(firstFile, { flags: 'a', mode: 0o600 });
    hardenFile(firstFile);

    const adbPath = findAdb();
    let proc;
    if (spawnAdbOverride) {
      proc = spawnAdbOverride(device);
    } else {
      proc = spawn(adbPath, ['-s', device, 'logcat', '-v', 'time'], { windowsHide: true });
    }
    const sess = { proc, ws, bytes: 0, seg: 1, sessionDir, firstFile, device, sesId, startedAt: new Date().toISOString() };
    active.set(connId, sess);

    sess.stopped = false;
    const ingest = (chunk) => {
      if (sess.stopped) return; // stopLogcat() may not kill the child instantly on
      // Windows — buffered stdout still fires after kill; ignore it once stopped
      const text = chunk.toString();
      const lines = text.split('\n');
      for (const line of lines) {
        if (!line) continue;
        if (!matchesTags(line, tags, excludeTags)) continue;
        const safeLine = redactText(line);
        sess.ws.write(safeLine + '\n');
        sess.bytes += safeLine.length + 1;
        maybeRoll(sess);
      }
    };
    proc.stdout.on('data', ingest);
    proc.stderr.on('data', (d) => {
      if (sess.stopped) return;
      const line = redactText(d.toString());
      if (matchesTags(line, tags, excludeTags)) { sess.ws.write('[stderr] ' + line); sess.bytes += line.length; maybeRoll(sess); }
    });
    proc.on('error', (e) => { log('[log-session] logcat error', e.message); });
    proc.on('close', () => { try { sess.ws.end(); } catch (e) {} });

    // Opportunistic quota cleanup after starting a session (keep logs bounded).
    cleanup();

    return {
      ok: true, connId, sessionId: sesId, device, sessionDir,
      startedAt: sess.startedAt, tags, excludeTags, seg: 1,
    };
  }

  function stopLogcat(connId) {
    const s = active.get(connId);
    if (!s) return { ok: true, running: false };
    s.stopped = true; // gate off further ingest before kill (Windows kill is async)
    try { s.proc.kill(); } catch (e) {}
    try { s.ws.end(); } catch (e) {}
    active.delete(connId);
    return { ok: true, running: false, sessionDir: s.sessionDir, sessionId: s.sesId, device: s.device, sizeMb: dirSizeMb(s.sessionDir) };
  }

  /** List sessions (recursive under logsRoot) with sizes, newest first. */
  function list() {
    ensureRoot();
    const out = [];
    for (const devEnt of listDir(config.logsRoot)) {
      if (!devEnt.isDirectory()) continue;
      const devDir = path.join(config.logsRoot, devEnt.name);
      for (const sesEnt of listDir(devDir)) {
        if (!sesEnt.isDirectory()) continue;
        const dir = path.join(devDir, sesEnt.name);
        try {
          const st = fs.statSync(dir);
          out.push({ device: devEnt.name, session: sesEnt.name, sessionDir: dir, sizeMb: dirSizeMb(dir), mtime: st.mtime });
        } catch (e) { /* ignore */ }
      }
    }
    out.sort((a, b) => b.mtime - a.mtime);
    return { ok: true, sessions: out, totalMb: dirSizeMb(config.logsRoot), config: { ...config, logsRoot: config.logsRoot } };
  }

  function delSession(device, session) {
    const dir = path.join(config.logsRoot, safeName(device), safeName(session));
    if (!dir.startsWith(config.logsRoot)) return { ok: false, error: 'bad path' };
    if (!fs.existsSync(dir)) return { ok: false, error: 'not found' };
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: true, session }; // use top-level fs; rmSync imported via 'fs' above
  }

  function openSession(device, session) {
    const dir = path.join(config.logsRoot, safeName(device), safeName(session));
    if (!fs.existsSync(dir)) return { ok: false, error: 'not found' };
    try { openFolder(dir); } catch (e) { log('[log-session] open folder err', e.message); }
    return { ok: true };
  }

  function getSetConfig(newCfg) {
    if (newCfg && typeof newCfg === 'object') {
      if (typeof newCfg.logsRoot === 'string') config.logsRoot = newCfg.logsRoot;
      if (typeof newCfg.maxFileMb === 'number') config.maxFileMb = newCfg.maxFileMb;
      if (typeof newCfg.maxTotalMb === 'number') config.maxTotalMb = newCfg.maxTotalMb;
      ensureRoot();
    }
    return { ok: true, config: { ...config, logsRoot: config.logsRoot } };
  }

  return {
    startLogcat, stopLogcat, list, cleanup, delSession, openSession, getSetConfig,
    activeRunning: () => Array.from(active.keys()),
  };
}

function registerLogSessionIpc(deps) {
  if (!deps || !deps.ipcMain) throw new Error('log-session: ipcMain is required');
  const ops = createLogSessionOps(deps);
  const { ipcMain } = deps;

  ipcMain.handle('log-session:start', (event, params) => {
    try { return ops.startLogcat(params && params.connId, params); }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('log-session:stop', (event, connId) => {
    try { return ops.stopLogcat(connId); }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('log-session:list', () => ops.list());
  ipcMain.handle('log-session:cleanup', () => ops.cleanup());
  ipcMain.handle('log-session:delete', (event, params) => ops.delSession(params && params.device, params && params.session));
  ipcMain.handle('log-session:open', (event, params) => ops.openSession(params && params.device, params && params.session));
  ipcMain.handle('log-session:config', (event, cfg) => ops.getSetConfig(cfg));

  return ops;
}

module.exports = { registerLogSessionIpc, createLogSessionOps };