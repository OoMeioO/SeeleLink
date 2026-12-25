#!/usr/bin/env node
/**
 * password-edit.e2e.cjs — password edit / save / connect-update regressions
 * (run seelelink-password-edit-20261225).
 *
 * Covers:
 *  - editing a connection without retyping the password preserves safe:v1 blob
 *  - editing with a new password replaces the blob and clears passwordUnavailable
 *  - cross-machine / undecryptable blob shows re-entry hint and is preserved
 *  - SSH retry with a typed password: prompt before updating stored password
 *  - FTP save without retyping password preserves blob + name
 *  - FTP connect with a typed password: prompt before updating stored password
 *
 * Run: node tests/electron/password-edit.e2e.cjs
 */
'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');
const H = require('./interaction-helpers.cjs');

const EVIDENCE_DIR = process.env.INTERACTION_EVIDENCE_DIR || path.join(os.tmpdir(), 'seelelink-password-edit-evidence');
const rec = H.createRecorder('password-edit', EVIDENCE_DIR);
const check = (id, title, cond, expected, actual, extra) => rec.record(id, title, cond ? 'PASS' : 'FAIL', expected, actual, extra);

async function submitForm(win, fill) {
  await win.locator('[data-testid="form-dialog"]').waitFor({ state: 'visible', timeout: 5000 });
  await fill();
  await win.click('[data-testid="form-dialog-submit"]');
  await H.waitFor(async () => (await win.locator('[data-testid="form-dialog"]').count()) === 0, 5000);
}

async function ensureDomain(win, rail) {
  await H.goHome(win);
  const mode = await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode');
  if (mode !== 'expanded') {
    await win.click('[data-testid="global-sidebar-toggle"]');
    await H.sleep(250);
  }
  const cur = await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel');
  if (cur !== rail) {
    await win.click(`[data-testid="domain-rail-${rail}"]`);
    await H.waitFor(async () => (await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) === rail, 4000);
    await H.sleep(300);
  }
}

async function openEdit(win, id, rail) {
  await ensureDomain(win, rail);
  await win.click(`[data-testid="lib-more-${id}"]`);
  await win.locator(`[data-lib-menu="${id}"]`).waitFor({ state: 'visible', timeout: 4000 });
  await win.click('[data-testid="lib-menu-edit"]');
  await win.locator('[data-testid="form-dialog"]').waitFor({ state: 'visible', timeout: 5000 });
}

async function openFromMenu(win, id, rail) {
  await ensureDomain(win, rail);
  await win.click(`[data-testid="lib-more-${id}"]`);
  await win.locator(`[data-lib-menu="${id}"]`).waitFor({ state: 'visible', timeout: 4000 });
  await win.click('[data-testid="lib-menu-connect"]');
}

function startMockSshServer() {
  const { Server } = require('ssh2');
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const accepted = new Set(['NEW_SECRET', 'FTP_UNUSED']);
  const attempts = [];
  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'tester') {
        attempts.push({ user: ctx.username, ok: accepted.has(ctx.password) });
        if (accepted.has(ctx.password)) return ctx.accept();
      }
      return ctx.reject();
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acc) => { try { acc && acc(); } catch (e) {} });
        session.on('shell', (acc) => {
          const stream = acc();
          stream.write('mock-ssh-ready\r\n');
        });
      });
    });
    client.on('error', () => {});
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      attempts,
      close: () => new Promise((r) => { try { server.close(() => r()); } catch (e) { r(); } }),
    }));
  });
}

async function main() {
  let app = null;
  let ftp = null;
  let ssh = null;
  const ftpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'seele-pwd-edit-ftp-'));
  fs.writeFileSync(path.join(ftpRoot, 'hello.txt'), 'hello\n');
  try {
    ftp = await H.startFtpServer(ftpRoot);
    ssh = await startMockSshServer();
    app = await H.launchApp({
      name: 'password-edit',
      config: {
        connections: [
          { id: 'c-ssh', name: 'SSH 原名称', type: 'ssh', host: '127.0.0.1', port: String(ssh.port), username: 'tester', password: 'OLD_SECRET' },
          { id: 'c-ssh-unavail', name: 'SSH 失效', type: 'ssh', host: '127.0.0.1', port: String(ssh.port), username: 'tester', password: 'safe:v1:AAAA' },
          { id: 'c-ssh-wrong', name: 'SSH 密码错误', type: 'ssh', host: '127.0.0.1', port: String(ssh.port), username: 'tester', password: 'WRONG_SECRET' },
          { id: 'c-ssh-cancel', name: 'SSH 暂不更新', type: 'ssh', host: '127.0.0.1', port: String(ssh.port), username: 'tester', password: 'WRONG_SECRET' },
          { id: 'c-ftp', name: 'FTP 原名称', type: 'ftp', host: '127.0.0.1', port: String(ftp.port), username: 'demo', password: 'OLD_FTP_PASS' },
        ],
        data: {},
      },
    });
    const { win, session } = app;
    const cfg = () => session.readConfig();
    const conns = () => cfg().connections || [];
    const connById = (id) => conns().find((c) => c.id === id) || {};
    const rawConfigText = () => fs.readFileSync(session.configPath, 'utf8');

    // Startup migration encrypted plaintext passwords; invalid blob flagged unavailable.
    await H.waitFor(async () => conns().length === 5 && !!connById('c-ssh').password, 6000);
    const sshBlob0 = connById('c-ssh').password;
    const wrongBlob0 = connById('c-ssh-wrong').password;
    const cancelBlob0 = connById('c-ssh-cancel').password;
    const ftpBlob0 = connById('c-ftp').password;
    check('SEED-ENCRYPTED',
      'startup migration encrypts plaintext passwords and flags invalid safe:v1 blob',
      typeof sshBlob0 === 'string' && sshBlob0.startsWith('safe:v1:')
        && typeof wrongBlob0 === 'string' && wrongBlob0.startsWith('safe:v1:')
        && typeof ftpBlob0 === 'string' && ftpBlob0.startsWith('safe:v1:')
        && connById('c-ssh-unavail').password === 'safe:v1:AAAA'
        && connById('c-ssh-unavail').passwordUnavailable === true
        && !rawConfigText().includes('OLD_SECRET')
        && !rawConfigText().includes('OLD_FTP_PASS'),
      { ssh: 'safe:v1:', ftp: 'safe:v1:', unavailableFlag: true },
      { sshPrefix: String(sshBlob0).slice(0, 8), unavail: connById('c-ssh-unavail').passwordUnavailable });

    // ── 1. Edit name only: must preserve existing ciphertext ────────────────
    try {
      await openEdit(win, 'c-ssh', 'terminal');
      const editUi = await win.evaluate(() => ({
        keepHint: !!document.querySelector('[data-testid="conn-password-keep-hint"]'),
        placeholder: document.querySelector('[data-testid="conn-password"]')?.getAttribute('placeholder') || '',
      }));
      await submitForm(win, async () => {
        await win.locator('[data-testid="conn-name"]').fill('SSH 改名');
      });
      await H.waitFor(async () => connById('c-ssh').name === 'SSH 改名', 5000);
      const after = connById('c-ssh');
      check('EDIT-NAME-PRESERVES-BLOB',
        'editing only the name keeps the existing safe:v1 password blob (no silent clear)',
        editUi.keepHint && editUi.placeholder.includes('留空') && after.password === sshBlob0 && after.passwordUnavailable === undefined,
        { keepHint: true, sameBlob: true },
        { keepHint: editUi.keepHint, placeholder: editUi.placeholder, sameBlob: after.password === sshBlob0, hasPasswordField: typeof after.password });
    } catch (e) {
      check('EDIT-NAME-PRESERVES-BLOB', 'edit name preserves blob', false, 'no exception', e.stack || e.message);
    }

    // ── 2. Edit with a new password: replaces blob, clears flag ────────────
    try {
      await openEdit(win, 'c-ssh', 'terminal');
      await submitForm(win, async () => {
        await win.locator('[data-testid="conn-password"]').fill('NEW_SECRET');
      });
      await H.waitFor(async () => connById('c-ssh').password !== sshBlob0, 5000);
      const after = connById('c-ssh');
      check('EDIT-NEW-PASSWORD-UPDATES',
        'editing with a new password stores a new safe:v1 blob without plaintext',
        typeof after.password === 'string' && after.password.startsWith('safe:v1:') && after.password !== sshBlob0
          && after.passwordUnavailable === undefined && !rawConfigText().includes('NEW_SECRET'),
        { newBlob: true, noPlaintext: true },
        { newBlob: after.password !== sshBlob0, prefix: String(after.password).slice(0, 8), unavailable: after.passwordUnavailable, plaintextInConfig: rawConfigText().includes('NEW_SECRET') });
    } catch (e) {
      check('EDIT-NEW-PASSWORD-UPDATES', 'edit new password updates blob', false, 'no exception', e.stack || e.message);
    }

    // ── 3. Undecryptable blob: hint shown, preserved on name edit, replaced on re-entry
    try {
      await openEdit(win, 'c-ssh-unavail', 'terminal');
      const hint = await win.evaluate(() => ({
        unavailableHint: !!document.querySelector('[data-testid="conn-password-unavailable-hint"]'),
        placeholder: document.querySelector('[data-testid="conn-password"]')?.getAttribute('placeholder') || '',
      }));
      await submitForm(win, async () => {
        await win.locator('[data-testid="conn-name"]').fill('SSH 失效改名');
      });
      await H.waitFor(async () => connById('c-ssh-unavail').name === 'SSH 失效改名', 5000);
      const preserved = connById('c-ssh-unavail');
      check('UNAVAILABLE-EDIT-PRESERVES',
        'unavailable connection shows re-entry hint and keeps blob+flag when saving other fields',
        hint.unavailableHint && hint.placeholder.includes('重新输入')
          && preserved.password === 'safe:v1:AAAA' && preserved.passwordUnavailable === true,
        { hint: true, preserved: true },
        { hint, preserved: { sameBlob: preserved.password === 'safe:v1:AAAA', unavailable: preserved.passwordUnavailable } });

      await openEdit(win, 'c-ssh-unavail', 'terminal');
      await submitForm(win, async () => {
        await win.locator('[data-testid="conn-password"]').fill('NEW_SECRET');
      });
      await H.waitFor(async () => connById('c-ssh-unavail').password !== 'safe:v1:AAAA', 5000);
      const renewed = connById('c-ssh-unavail');
      check('UNAVAILABLE-REENTRY-CLEARS-FLAG',
        're-entering a password replaces unavailable blob and clears passwordUnavailable',
        typeof renewed.password === 'string' && renewed.password.startsWith('safe:v1:') && renewed.passwordUnavailable === undefined,
        { renewed: true, flagCleared: true },
        { prefix: String(renewed.password).slice(0, 8), unavailable: renewed.passwordUnavailable });
    } catch (e) {
      check('UNAVAILABLE-REENTRY-CLEARS-FLAG', 'unavailable re-entry flow', false, 'no exception', e.stack || e.message);
    }

    // ── 4. SSH retry with typed password: prompt before update ─────────────
    try {
      await openFromMenu(win, 'c-ssh-wrong', 'terminal');
      await win.locator('[data-testid="terminal-error-block"]').waitFor({ state: 'visible', timeout: 12000 });
      await win.locator('[data-testid="terminal-retry-password"]').fill('NEW_SECRET');
      await win.click('[data-testid="terminal-retry-password-submit"]');
      await win.locator('[data-testid="ssh-update-password-prompt"]').waitFor({ state: 'visible', timeout: 8000 });
      const blobWhilePrompt = connById('c-ssh-wrong').password;
      check('SSH-PROMPT-BEFORE-UPDATE',
        'SSH success with typed password asks before updating saved password (not silently overwritten)',
        blobWhilePrompt === wrongBlob0 && await win.locator('[data-testid="confirm-dialog-confirm"]').isVisible(),
        { blobUnchangedWhilePrompt: true },
        { blobUnchanged: blobWhilePrompt === wrongBlob0 });
      await win.click('[data-testid="confirm-dialog-confirm"]');
      await H.waitFor(async () => connById('c-ssh-wrong').password !== wrongBlob0, 5000);
      const updated = connById('c-ssh-wrong');
      check('SSH-CONFIRM-UPDATES',
        'confirming the SSH prompt updates the saved password blob (no plaintext)',
        typeof updated.password === 'string' && updated.password.startsWith('safe:v1:')
          && !rawConfigText().includes('NEW_SECRET'),
        { updated: true, noPlaintext: true },
        { prefix: String(updated.password).slice(0, 8), plaintextInConfig: rawConfigText().includes('NEW_SECRET') });
    } catch (e) {
      check('SSH-PROMPT-BEFORE-UPDATE', 'SSH retry prompt flow', false, 'no exception', e.stack || e.message);
    }

    // ── 5. SSH cancel leaves saved password untouched ──────────────────────
    try {
      await H.goHome(win);
      await openFromMenu(win, 'c-ssh-cancel', 'terminal');
      await win.locator('[data-testid="terminal-error-block"]').waitFor({ state: 'visible', timeout: 12000 });
      await win.locator('[data-testid="terminal-retry-password"]').fill('NEW_SECRET');
      await win.click('[data-testid="terminal-retry-password-submit"]');
      await win.locator('[data-testid="ssh-update-password-prompt"]').waitFor({ state: 'visible', timeout: 8000 });
      await win.click('[data-testid="confirm-dialog-cancel"]');
      await H.sleep(500);
      check('SSH-CANCEL-KEEPS-OLD',
        'cancelling the SSH update prompt keeps the original saved password blob',
        connById('c-ssh-cancel').password === cancelBlob0,
        { blobUnchanged: true },
        { blobUnchanged: connById('c-ssh-cancel').password === cancelBlob0 });
    } catch (e) {
      check('SSH-CANCEL-KEEPS-OLD', 'SSH cancel flow', false, 'no exception', e.stack || e.message);
    }

    // ── 6. FTP save without retyping password preserves blob + name ────────
    try {
      await ensureDomain(win, 'ftp');
      await win.locator(`[data-lib-item="c-ftp"]`).click();
      await win.waitForSelector('[data-testid="ftp-page"]', { timeout: 7000 });
      await win.locator('[data-testid="ftp-connect"]').waitFor({ state: 'visible', timeout: 6000 }).catch(() => {});
      if (await win.locator('[data-testid="ftp-connect"]').count()) {
        await win.click('[data-testid="ftp-connect"]');
      }
      await H.waitFor(async () => (await win.locator('[data-testid="ftp-disconnect"]').count()) > 0, 8000);
      await win.click('[data-testid="ftp-save-connection"]');
      await H.sleep(700);
      const after = connById('c-ftp');
      check('FTP-SAVE-PRESERVES-BLOB',
        'FTP save button without typing password keeps existing blob and original profile name',
        after.password === ftpBlob0 && after.name === 'FTP 原名称',
        { sameBlob: true, name: 'FTP 原名称' },
        { sameBlob: after.password === ftpBlob0, name: after.name });
    } catch (e) {
      check('FTP-SAVE-PRESERVES-BLOB', 'FTP save preserves blob', false, 'no exception', e.stack || e.message);
    }

    // ── 7. FTP connect with new password: prompt then update ───────────────
    try {
      await win.click('[data-testid="ftp-disconnect"]');
      await win.locator('[data-testid="ftp-connect"]').waitFor({ state: 'visible', timeout: 5000 });
      await win.locator('[data-testid="ftp-password"]').fill('NEW_FTP_PASS');
      await win.click('[data-testid="ftp-connect"]');
      await win.locator('[data-testid="ftp-update-password-prompt"]').waitFor({ state: 'visible', timeout: 8000 });
      const blobWhilePrompt = connById('c-ftp').password;
      check('FTP-PROMPT-BEFORE-UPDATE',
        'FTP connect with typed password asks before updating saved password',
        blobWhilePrompt === ftpBlob0,
        { blobUnchangedWhilePrompt: true },
        { blobUnchanged: blobWhilePrompt === ftpBlob0 });
      await win.click('[data-testid="confirm-dialog-confirm"]');
      await H.waitFor(async () => connById('c-ftp').password !== ftpBlob0, 5000);
      const updated = connById('c-ftp');
      check('FTP-CONFIRM-UPDATES',
        'confirming the FTP prompt updates the saved password blob (no plaintext)',
        typeof updated.password === 'string' && updated.password.startsWith('safe:v1:')
          && !rawConfigText().includes('NEW_FTP_PASS'),
        { updated: true, noPlaintext: true },
        { prefix: String(updated.password).slice(0, 8), plaintextInConfig: rawConfigText().includes('NEW_FTP_PASS') });
    } catch (e) {
      check('FTP-PROMPT-BEFORE-UPDATE', 'FTP prompt flow', false, 'no exception', e.stack || e.message);
    }

    const errors = app.errors();
    check('NO-PAGE-ERRORS', 'no renderer page errors during password edit flows', errors.length === 0, [], errors);
  } catch (e) {
    check('SUITE-FATAL', 'password-edit suite harness', false, 'no exception', e.stack || e.message);
  } finally {
    if (app) {
      try { await app.cleanup(); } catch (e) { /* ignore */ }
    }
    if (ftp) { try { await ftp.close(); } catch (e) {} }
    if (ssh) { try { await ssh.close(); } catch (e) {} }
    try { fs.rmSync(ftpRoot, { recursive: true, force: true }); } catch (e) {}
  }

  const payload = rec.writeSummary([], { ftp: !!ftp, ssh: !!ssh });
  const failed = payload.results.filter((r) => r.status === 'FAIL');
  console.log(`\npassword-edit: ${payload.totals.passed} passed / ${failed.length} failed (total ${payload.totals.total})`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
