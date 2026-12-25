/**
 * Password edit/save preservation (run seelelink-password-edit-20261225).
 *
 * Regression: save handlers mutated the cached connections array in place
 * before prepareForSave() read it, so editing any field without re-typing the
 * password made prepareForSave() see a password-less "previous" record and
 * silently delete the stored safe:v1 ciphertext.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';

const require = createRequire(import.meta.url);
const {
  createSecretStore,
  PREFIX,
} = require('../../electron/secret-store.cjs');
const {
  createConnectionStore,
  upsertConnection,
  publicConnection,
} = require('../../electron/connection-store.cjs');

function makeBackend() {
  return {
    name: 'fake-keychain',
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from('FAKEKEY:' + plain, 'utf8'),
    decryptString: (buf: Buffer) => {
      const s = buf.toString('utf8');
      if (!s.startsWith('FAKEKEY:')) throw new Error('bad ciphertext');
      return s.slice('FAKEKEY:'.length);
    },
  };
}

const ROOT = path.resolve(__dirname, '..', '..');
const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
const FTP_PAGE = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'components', 'FtpPage.tsx'), 'utf8');
const TERMINAL_PANEL = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'terminal', 'panel', 'TerminalPanel.tsx'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'App.tsx'), 'utf8');

describe('password edit preserves stored ciphertext', () => {
  it('editing another field via public view keeps the existing safe:v1 blob intact', () => {
    const store = createSecretStore({ backend: makeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const stored = conns.prepareForSave([{ id: 'c1', name: 'old', host: 'h1', password: 'OLD_SECRET' }], []);
    expect(stored[0].password.startsWith(PREFIX)).toBe(true);
    const blob = stored[0].password;

    // Renderer only has the public view (no password) and edits the name.
    const publicView = publicConnection(stored[0]);
    const incoming = { ...publicView, name: 'renamed' };
    const nextList = upsertConnection(stored, incoming);
    // upsertConnection must not mutate the stored list used as prev.
    expect(stored[0].name).toBe('old');
    const saved = conns.prepareForSave(nextList, stored);
    expect(saved[0].name).toBe('renamed');
    expect(saved[0].password).toBe(blob);
    expect(saved[0].passwordUnavailable).toBeUndefined();
    expect(JSON.stringify(saved)).not.toContain('OLD_SECRET');
  });

  it('entering a new password replaces the blob and clears passwordUnavailable', () => {
    const store = createSecretStore({ backend: makeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const unavailable = [{
      id: 'c1', name: 'prod', type: 'ssh', host: 'h1',
      password: PREFIX + Buffer.from('foreign-keychain').toString('base64'),
      passwordUnavailable: true,
    }];
    const incoming = { ...publicConnection(unavailable[0]), password: 'NEW_SECRET' };
    const saved = conns.prepareForSave(upsertConnection(unavailable, incoming), unavailable);
    expect(saved[0].password.startsWith(PREFIX)).toBe(true);
    expect(saved[0].password).not.toBe(unavailable[0].password);
    expect(saved[0].passwordUnavailable).toBeUndefined();
    expect(conns.resolvePassword(saved[0], 'connection c1 password').password).toBe('NEW_SECRET');
    expect(JSON.stringify(saved)).not.toContain('NEW_SECRET');
  });

  it('saving a connection without a password keeps a preserved unavailable blob', () => {
    const store = createSecretStore({ backend: makeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const blob = PREFIX + Buffer.from('foreign-keychain').toString('base64');
    const unavailable = [{ id: 'c1', name: 'prod', password: blob, passwordUnavailable: true }];
    const incoming = { ...publicConnection(unavailable[0]), name: 'prod-2' };
    const saved = conns.prepareForSave(upsertConnection(unavailable, incoming), unavailable);
    expect(saved[0].name).toBe('prod-2');
    expect(saved[0].password).toBe(blob);
    expect(saved[0].passwordUnavailable).toBe(true);
  });

  it('saving a sibling connection keeps passwordUnavailable on other connections', () => {
    const store = createSecretStore({ backend: makeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const blob = PREFIX + Buffer.from('foreign-keychain').toString('base64');
    const stored = [
      { id: 'c1', name: 'ok', password: conns.prepareForSave([{ id: 'c1', password: 'OK_SECRET' }], [])[0].password },
      { id: 'c2', name: 'bad', password: blob, passwordUnavailable: true },
    ];
    const nextList = upsertConnection(stored, { id: 'c1', name: 'ok-renamed' });
    const saved = conns.prepareForSave(nextList, stored);
    expect(saved[0].password).toBe(stored[0].password);
    expect(saved[0].passwordUnavailable).toBeUndefined();
    expect(saved[1].password).toBe(blob);
    expect(saved[1].passwordUnavailable).toBe(true);
  });

  it('main save paths use upsertConnection instead of mutating cached connections in place', () => {
    expect(MAIN).toContain('function loadStoredConnections()');
    expect(MAIN).toMatch(/connections\.map\(\(c\) => \(c && typeof c === 'object' \? \{ \.\.\.c \} : c\)\)/);
    expect(MAIN).toContain("upsertConnection(loadStoredConnections(), data.conn)");
    expect(MAIN).toContain("upsertConnection(loadStoredConnections(), conn)");
    expect(MAIN).not.toMatch(/const conns = loadStoredConnections\(\);\s*\n\s*const idx = conns\.findIndex/);
  });
});

describe('password edit UI guards', () => {
  it('FTP save omits an empty password so the stored ciphertext is preserved', () => {
    expect(FTP_PAGE).toContain('if (pw) payload.password = pw;');
    expect(FTP_PAGE).toContain('const [savedConnId, setSavedConnId] = useState(prefill?.id || \'\');');
    expect(FTP_PAGE).toContain("useState(prefill?.name || '')");
    expect(FTP_PAGE).toContain('是否更新保存的密码？');
    expect(FTP_PAGE).toContain('ftp-update-password-prompt');
  });

  it('SSH retry-with-password asks before updating the saved password', () => {
    expect(TERMINAL_PANEL).toContain('terminal-retry-password-form');
    expect(TERMINAL_PANEL).toContain('ssh-update-password-prompt');
    expect(TERMINAL_PANEL).toContain('是否更新保存的密码？');
    expect(TERMINAL_PANEL).toContain('retrySshWithPassword');
  });

  it('connection edit modal explains that an empty password keeps the saved one', () => {
    expect(APP).toContain('留空则保持已保存的密码');
    expect(APP).toContain('conn-password-keep-hint');
    expect(APP).toContain('delete nextForUi.password;');
  });
});
