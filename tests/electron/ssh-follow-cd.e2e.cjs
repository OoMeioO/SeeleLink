#!/usr/bin/env node
/**
 * ssh-follow-cd.e2e.cjs — SSH right-side file panel / Omni Inspector folder
 * click sends an absolute, shell-quoted `cd -- '<abs>'\r` to the SSH stream
 * and immediately refreshes the panel (run seelelink-crash-cd-20261225).
 *
 * Uses a local mock SSH server (password auth + shell + minimal SFTP) so the
 * exact bytes written by the main process can be asserted, including spaces,
 * single quotes, `$`, CJK and `..`.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE node tests/electron/ssh-follow-cd.e2e.cjs
 */
'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const pathPosix = require('path').posix;
const H = require('./interaction-helpers.cjs');

const EVIDENCE_DIR = process.env.INTERACTION_EVIDENCE_DIR || path.join(os.tmpdir(), 'seelelink-ssh-follow-cd-evidence');
const rec = H.createRecorder('ssh-follow-cd', EVIDENCE_DIR);
const check = (id, title, cond, expected, actual, extra) => rec.record(id, title, cond ? 'PASS' : 'FAIL', expected, actual, extra);

const MOCK_TREE = {
  '/': [
    { name: 'home', dir: true },
    { name: 'etc', dir: true },
    { name: 'tmp', dir: true },
  ],
  '/home': [
    { name: 'tester', dir: true },
    { name: 'shared dir', dir: true },
  ],
  '/home/shared dir': [
    { name: 'note.txt', dir: false, size: 12 },
  ],
  '/home/tester': [
    { name: 'project', dir: true },
    { name: "it's", dir: true },
    { name: 'a b', dir: true },
    { name: 'readme.txt', dir: false, size: 42 },
  ],
  '/home/tester/project': [
    { name: 'src', dir: true },
    { name: 'README.md', dir: false, size: 64 },
  ],
  "/home/tester/it's": [
    { name: 'inner', dir: true },
  ],
  '/home/tester/a b': [
    { name: 'x$y', dir: true },
  ],
  '/home/tester/a b/x$y': [],
  '/home/tester/project/src': [],
  '/etc': [],
  '/tmp': [],
};

function startMockSshServer() {
  const { Server } = require('ssh2');
  const { STATUS_CODE } = require('ssh2/lib/protocol/SFTP.js');
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const chunks = [];
  const shellStreams = [];
  const sftpDirsRead = [];
  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'TEST_PASSWORD') return ctx.accept();
      return ctx.reject();
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acc) => { try { acc && acc(); } catch (e) { /* ignore */ } });
        session.on('shell', (acceptShell) => {
          const stream = acceptShell();
          shellStreams.push(stream);
          stream.write('mock-ssh-ready\r\n');
          stream.on('data', (data) => {
            chunks.push(data.toString('utf8'));
            // Emulate a pty echoing input back (also exercises maybeFollowSshCwd).
            try { stream.write(data); } catch (e) { /* ignore */ }
          });
          stream.on('error', () => {});
        });
        session.on('sftp', (acceptSftp) => {
          const sftp = acceptSftp();
          let nextHandle = 1;
          const handles = new Map();
          sftp.on('OPENDIR', (reqid, p) => {
            const norm = pathPosix.normalize(String(p || '/'));
            if (!Object.prototype.hasOwnProperty.call(MOCK_TREE, norm)) return sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
            const handle = Buffer.alloc(4);
            handle.writeUInt32BE(nextHandle, 0);
            handles.set(nextHandle, { path: norm, sent: false });
            nextHandle += 1;
            sftpDirsRead.push(norm);
            sftp.handle(reqid, handle);
          });
          sftp.on('READDIR', (reqid, handle) => {
            const id = handle.readUInt32BE(0);
            const st = handles.get(id);
            if (!st) return sftp.status(reqid, STATUS_CODE.FAILURE);
            if (st.sent) return sftp.status(reqid, STATUS_CODE.EOF);
            st.sent = true;
            const list = MOCK_TREE[st.path] || [];
            sftp.name(reqid, list.map(it => ({
              filename: it.name,
              longname: `${it.dir ? 'drwxr-xr-x' : '-rw-r--r--'} 1 tester tester ${it.size || 0} Jan 1 00:00 ${it.name}`,
              attrs: {
                mode: (it.dir ? 0o040000 : 0o100000) | (it.dir ? 0o755 : 0o644),
                size: it.size || 0,
                mtime: 1766620800,
              },
            })));
          });
          sftp.on('CLOSE', (reqid, handle) => {
            handles.delete(handle.readUInt32BE(0));
            sftp.status(reqid, STATUS_CODE.OK);
          });
          sftp.on('REALPATH', (reqid, p) => {
            const norm = pathPosix.normalize(String(p || '/'));
            sftp.name(reqid, [{ filename: norm, longname: norm, attrs: { mode: 0o040755 } }]);
          });
          const onStat = (reqid, p) => {
            const norm = pathPosix.normalize(String(p || '/'));
            const exists = norm === '/' || Object.prototype.hasOwnProperty.call(MOCK_TREE, norm);
            if (!exists) return sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
            sftp.attrs(reqid, { mode: 0o040755, size: 0, mtime: 1766620800 });
          };
          sftp.on('STAT', onStat);
          sftp.on('LSTAT', onStat);
        });
      });
    });
    client.on('error', () => {});
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      receivedText: () => chunks.join(''),
      shellCount: () => shellStreams.length,
      sftpDirsRead,
      close: () => new Promise((r) => { try { server.close(() => r()); } catch (e) { r(); } }),
    }));
  });
}

function seedConfig(port, layoutPreset) {
  return {
    settings: {
      ui: { zoom: 100, layoutPreset },
      serial: { autoProbe: true },
      log: { enabled: true, path: null },
      followPath: { enabled: true },
      device: { allowLocalNetwork: false, lanAllowlist: [], tls: false },
      startup: { autoLaunch: false, launchHidden: false, minimizeToTray: false },
      update: { autoCheck: false },
    },
    connections: [
      { id: 'c-ssh', name: 'Mock SSH', type: 'ssh', host: '127.0.0.1', port: String(port), username: 'tester', password: 'TEST_PASSWORD' },
    ],
    data: {},
  };
}

async function openSshSession(win) {
  await H.goHome(win);
  const mode = await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode');
  if (mode !== 'expanded') {
    await win.click('[data-testid="global-sidebar-toggle"]');
    await H.sleep(250);
  }
  const cur = await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel').catch(() => '');
  if (cur !== 'ssh') {
    await win.click('[data-testid="domain-rail-ssh"]');
    await H.waitFor(async () => (await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) === 'ssh', 4000);
    await H.sleep(250);
  }
  await win.locator('[data-lib-item="c-ssh"]').click();
  await win.waitForSelector('[data-testid="pane-header"]', { timeout: 8000 });
  await H.waitFor(async () => (await win.locator('[data-pane-status="connected"]').count()) > 0, 10000);
  await H.sleep(350);
}

async function openClassicSshSession(win) {
  await win.waitForSelector('[data-testid="classic-conn-c-ssh"]', { timeout: 12000 });
  await win.click('[data-testid="classic-conn-c-ssh"]');
  await win.waitForSelector('[data-testid="ssh-follow-panel"]', { timeout: 8000 });
  await win.waitForSelector('[data-testid="ssh-follow-item-home"]', { timeout: 8000 });
  await H.sleep(350);
}

async function waitForNewBytes(ssh, beforeLen, expected, timeout = 5000) {
  await H.waitFor(() => ssh.receivedText().slice(beforeLen).includes(expected), timeout);
  return ssh.receivedText().slice(beforeLen);
}

async function clickAndExpect({ win, ssh, clickSel, pathSel, expectedBytes, expectedPath, expectedItemSel }) {
  const beforeLen = ssh.receivedText().length;
  await win.click(clickSel);
  const delta = await waitForNewBytes(ssh, beforeLen, expectedBytes);
  await H.waitFor(async () => (await win.locator(pathSel).innerText()).trim() === expectedPath, 5000);
  if (expectedItemSel) {
    await win.locator(expectedItemSel).waitFor({ state: 'visible', timeout: 5000 });
  }
  const pathText = (await win.locator(pathSel).innerText()).trim();
  return { delta, pathText };
}

async function runClassic(ssh) {
  let app = null;
  try {
    app = await H.launchApp({ name: 'ssh-follow-cd-classic', config: seedConfig(ssh.port, 'classic'), waitForGlobalBar: false });
    const { win } = app;
    await openClassicSshSession(win);
    await win.waitForSelector('[data-testid="ssh-follow-panel"]', { timeout: 6000 });
    await win.locator('[data-testid="ssh-follow-item-home"]').waitFor({ state: 'visible', timeout: 6000 });
    const initialPath = (await win.locator('[data-testid="ssh-follow-path"]').innerText()).trim();
    check('CLASSIC-PANEL-OPEN', 'classic layout SSH follow panel shows root entries after connect',
      initialPath === '/' && (await win.locator('[data-testid="ssh-follow-item-home"]').count()) === 1,
      { path: '/', homeItem: true }, { initialPath, sshShells: ssh.shellCount() });

    // click home: /home
    let r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="ssh-follow-item-home"]',
      pathSel: '[data-testid="ssh-follow-path"]',
      expectedBytes: "cd -- '/home'\r",
      expectedPath: '/home',
      expectedItemSel: '[data-testid="ssh-follow-item-tester"]',
    });
    check('CLASSIC-CLICK-HOME-ABS', 'classic panel click sends absolute cd -- \'/home\' and immediately refreshes to /home',
      r.pathText === '/home' && r.delta.includes("cd -- '/home'\r") && (await win.locator('[data-testid="ssh-follow-item-shared dir"]').count()) === 1,
      { bytes: "cd -- '/home'\\r", path: '/home', entries: ['tester', 'shared dir'] },
      { path: r.pathText, delta: r.delta });

    // click folder with space
    r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="ssh-follow-item-shared dir"]',
      pathSel: '[data-testid="ssh-follow-path"]',
      expectedBytes: "cd -- '/home/shared dir'\r",
      expectedPath: '/home/shared dir',
      expectedItemSel: '[data-testid="ssh-follow-item-note.txt"]',
    });
    check('CLASSIC-CLICK-SPACE', 'folder with space sends quoted absolute path and panel enters it',
      r.pathText === '/home/shared dir' && r.delta.includes("cd -- '/home/shared dir'\r"),
      { bytes: "cd -- '/home/shared dir'\\r", path: '/home/shared dir' }, { path: r.pathText, delta: r.delta });

    // up button: .. resolves to /home
    r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="ssh-follow-up"]',
      pathSel: '[data-testid="ssh-follow-path"]',
      expectedBytes: "cd -- '/home'\r",
      expectedPath: '/home',
      expectedItemSel: '[data-testid="ssh-follow-item-tester"]',
    });
    check('CLASSIC-UP-ABS', 'up button (..) resolves to absolute parent path',
      r.pathText === '/home' && r.delta.includes("cd -- '/home'\r"),
      { bytes: "cd -- '/home'\\r", path: '/home' }, { path: r.pathText, delta: r.delta });

    // tester -> it's (single quote escaping)
    r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="ssh-follow-item-tester"]',
      pathSel: '[data-testid="ssh-follow-path"]',
      expectedBytes: "cd -- '/home/tester'\r",
      expectedPath: '/home/tester',
      expectedItemSel: "[data-testid=\"ssh-follow-item-it's\"]",
    });
    check('CLASSIC-CLICK-TESTER', 'classic panel enters /home/tester',
      r.pathText === '/home/tester' && r.delta.includes("cd -- '/home/tester'\r"),
      { bytes: "cd -- '/home/tester'\\r", path: '/home/tester' }, { path: r.pathText, delta: r.delta });

    r = await clickAndExpect({
      win, ssh,
      clickSel: "[data-testid=\"ssh-follow-item-it's\"]",
      pathSel: '[data-testid="ssh-follow-path"]',
      expectedBytes: "cd -- '/home/tester/it'\\''s'\r",
      expectedPath: "/home/tester/it's",
      expectedItemSel: '[data-testid="ssh-follow-item-inner"]',
    });
    check('CLASSIC-CLICK-QUOTE', "folder with single quote is POSIX-escaped ('\\'' ) and panel enters it",
      r.pathText === "/home/tester/it's" && r.delta.includes("cd -- '/home/tester/it'\\''s'\r"),
      { bytes: "cd -- '/home/tester/it'\\''s'\\r", path: "/home/tester/it's" }, { path: r.pathText, delta: r.delta });

    // up then folder with space + $ metachar
    r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="ssh-follow-up"]',
      pathSel: '[data-testid="ssh-follow-path"]',
      expectedBytes: "cd -- '/home/tester'\r",
      expectedPath: '/home/tester',
      expectedItemSel: '[data-testid="ssh-follow-item-a b"]',
    });
    check('CLASSIC-UP-FROM-QUOTE', 'up from quoted folder resolves back to /home/tester',
      r.pathText === '/home/tester' && r.delta.includes("cd -- '/home/tester'\r"),
      { bytes: "cd -- '/home/tester'\\r", path: '/home/tester' }, { path: r.pathText, delta: r.delta });

    r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="ssh-follow-item-a b"]',
      pathSel: '[data-testid="ssh-follow-path"]',
      expectedBytes: "cd -- '/home/tester/a b'\r",
      expectedPath: '/home/tester/a b',
      expectedItemSel: '[data-testid="ssh-follow-item-x$y"]',
    });
    check('CLASSIC-CLICK-SPACE2', 'folder "a b" sends absolute quoted path',
      r.pathText === '/home/tester/a b' && r.delta.includes("cd -- '/home/tester/a b'\r"),
      { bytes: "cd -- '/home/tester/a b'\\r", path: '/home/tester/a b' }, { path: r.pathText, delta: r.delta });

    r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="ssh-follow-item-x$y"]',
      pathSel: '[data-testid="ssh-follow-path"]',
      expectedBytes: "cd -- '/home/tester/a b/x$y'\r",
      expectedPath: '/home/tester/a b/x$y',
    });
    check('CLASSIC-CLICK-DOLLAR', 'folder with $ is single-quoted (no shell expansion)',
      r.pathText === '/home/tester/a b/x$y' && r.delta.includes("cd -- '/home/tester/a b/x$y'\r"),
      { bytes: "cd -- '/home/tester/a b/x$y'\\r", path: '/home/tester/a b/x$y' }, { path: r.pathText, delta: r.delta });

    const all = ssh.receivedText();
    const cdLines = all.split('\r').filter((s) => s.startsWith('cd'));
    check('CLASSIC-NO-RELATIVE-CD', 'every cd sent from classic panel is absolute + single-quoted',
      cdLines.length >= 8 && cdLines.every((l) => /^cd -- '\/.*'$/.test(l)),
      { allAbsoluteQuoted: true, count: cdLines.length }, { cdLines });

    const errors = app.errors();
    check('CLASSIC-NO-PAGE-ERRORS', 'no renderer page errors during classic follow clicks', errors.length === 0, [], errors);
  } catch (e) {
    check('CLASSIC-FATAL', 'classic follow panel E2E', false, 'no exception', e.stack || e.message);
  } finally {
    if (app) { try { await app.cleanup(); } catch (e) { /* ignore */ } }
  }
}

async function runOmni(ssh) {
  let app = null;
  try {
    app = await H.launchApp({ name: 'ssh-follow-cd-omni', config: seedConfig(ssh.port, 'omni') });
    const { win } = app;
    await openSshSession(win);
    if ((await win.locator('[data-testid="inspector"]').count()) === 0) {
      await win.click('[data-testid="pane-inspector"]');
    }
    await win.waitForSelector('[data-testid="inspector"]', { timeout: 5000 });
    await win.click('[data-testid="inspector-tab-files"]');
    await win.waitForSelector('[data-testid="inspector-follow-item-home"]', { timeout: 6000 });
    const initialPath = (await win.locator('[data-testid="inspector-follow-path"]').innerText()).trim();
    check('OMNI-INSPECTOR-FILES', 'Omni Inspector 文件 tab shows follow panel at / with root entries',
      initialPath === '/' && (await win.locator('[data-testid="inspector-follow-item-home"]').count()) === 1,
      { path: '/', homeItem: true }, { initialPath });

    let r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="inspector-follow-item-home"]',
      pathSel: '[data-testid="inspector-follow-path"]',
      expectedBytes: "cd -- '/home'\r",
      expectedPath: '/home',
      expectedItemSel: '[data-testid="inspector-follow-item-tester"]',
    });
    check('OMNI-CLICK-HOME-ABS', 'Omni Inspector folder click sends absolute cd -- \'/home\' and refreshes path',
      r.pathText === '/home' && r.delta.includes("cd -- '/home'\r")
        && (await win.locator('[data-testid="inspector-follow-item-shared dir"]').count()) === 1,
      { bytes: "cd -- '/home'\\r", path: '/home' }, { path: r.pathText, delta: r.delta });

    r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="inspector-follow-item-tester"]',
      pathSel: '[data-testid="inspector-follow-path"]',
      expectedBytes: "cd -- '/home/tester'\r",
      expectedPath: '/home/tester',
      expectedItemSel: "[data-testid=\"inspector-follow-item-it's\"]",
    });
    check('OMNI-CLICK-TESTER-ABS', 'Omni Inspector enters /home/tester with absolute cd',
      r.pathText === '/home/tester' && r.delta.includes("cd -- '/home/tester'\r"),
      { bytes: "cd -- '/home/tester'\\r", path: '/home/tester' }, { path: r.pathText, delta: r.delta });

    r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="inspector-follow-up"]',
      pathSel: '[data-testid="inspector-follow-path"]',
      expectedBytes: "cd -- '/home'\r",
      expectedPath: '/home',
      expectedItemSel: '[data-testid="inspector-follow-item-shared dir"]',
    });
    check('OMNI-UP-ABS', 'Omni Inspector up button (..) resolves to absolute parent',
      r.pathText === '/home' && r.delta.includes("cd -- '/home'\r"),
      { bytes: "cd -- '/home'\\r", path: '/home' }, { path: r.pathText, delta: r.delta });

    r = await clickAndExpect({
      win, ssh,
      clickSel: '[data-testid="inspector-follow-item-shared dir"]',
      pathSel: '[data-testid="inspector-follow-path"]',
      expectedBytes: "cd -- '/home/shared dir'\r",
      expectedPath: '/home/shared dir',
      expectedItemSel: '[data-testid="inspector-follow-item-note.txt"]',
    });
    check('OMNI-CLICK-SPACE-ABS', 'Omni Inspector folder with space sends quoted absolute cd',
      r.pathText === '/home/shared dir' && r.delta.includes("cd -- '/home/shared dir'\r"),
      { bytes: "cd -- '/home/shared dir'\\r", path: '/home/shared dir' }, { path: r.pathText, delta: r.delta });

    const all = ssh.receivedText();
    const cdLines = all.split('\r').filter((s) => s.startsWith('cd'));
    check('OMNI-NO-RELATIVE-CD', 'every cd sent from Omni Inspector is absolute + single-quoted',
      cdLines.length >= 4 && cdLines.every((l) => /^cd -- '\/.*'$/.test(l)),
      { allAbsoluteQuoted: true, count: cdLines.length }, { cdLines });

    const errors = app.errors();
    check('OMNI-NO-PAGE-ERRORS', 'no renderer page errors during Omni Inspector follow clicks', errors.length === 0, [], errors);
  } catch (e) {
    check('OMNI-FATAL', 'Omni Inspector follow panel E2E', false, 'no exception', e.stack || e.message);
  } finally {
    if (app) { try { await app.cleanup(); } catch (e) { /* ignore */ } }
  }
}

async function main() {
  let ssh = null;
  try {
    ssh = await startMockSshServer();
    await runClassic(ssh);
    await runOmni(ssh);
  } catch (e) {
    check('SUITE-FATAL', 'ssh-follow-cd suite harness', false, 'no exception', e.stack || e.message);
  } finally {
    if (ssh) { try { await ssh.close(); } catch (e) { /* ignore */ } }
  }
  const payload = rec.writeSummary([], { ssh: !!ssh });
  const failed = payload.results.filter((r) => r.status === 'FAIL');
  console.log(`\nssh-follow-cd: ${payload.totals.passed} passed / ${failed.length} failed (total ${payload.totals.total})`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
