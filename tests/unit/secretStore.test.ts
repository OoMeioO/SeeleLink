/**
 * OS keychain secret store + connection store tests (0.2 / A-03).
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  createSecretStore,
  SecretStoreUnavailableError,
  PREFIX,
} = require('../../electron/secret-store.cjs');
const {
  createConnectionStore,
  publicConnection,
  redactConnectionForLog,
} = require('../../electron/connection-store.cjs');

function makeFakeBackend(opts: { available?: boolean } = {}) {
  let available = opts.available !== false;
  const backend = {
    name: 'fake-keychain',
    calls: { encrypt: 0, decrypt: 0 },
    setAvailable(v: boolean) { available = v; },
    isEncryptionAvailable() { return available; },
    encryptString(plain: string) {
      backend.calls.encrypt++;
      return Buffer.from('FAKEKEY:' + plain, 'utf8');
    },
    decryptString(buf: Buffer) {
      backend.calls.decrypt++;
      const s = buf.toString('utf8');
      if (!s.startsWith('FAKEKEY:')) throw new Error('bad ciphertext');
      return s.slice('FAKEKEY:'.length);
    },
  };
  return backend;
}

const SENTINEL = 'SENTINEL_SECRET_0.2_abc123';

describe('createSecretStore (A-03)', () => {
  it('encrypts/decrypts through the OS keychain backend with safe:v1: prefix', () => {
    const backend = makeFakeBackend();
    const store = createSecretStore({ backend });
    const blob = store.encrypt(SENTINEL, 'test secret');
    expect(blob.startsWith(PREFIX)).toBe(true);
    expect(blob).not.toContain(SENTINEL);
    expect(store.isEncrypted(blob)).toBe(true);
    expect(store.decrypt(blob, 'test secret')).toBe(SENTINEL);
    expect(backend.calls.encrypt).toBe(1);
    expect(backend.calls.decrypt).toBe(1);
  });

  it('refuses to encrypt when the keychain is unavailable (no plaintext fallback)', () => {
    const backend = makeFakeBackend({ available: false });
    const store = createSecretStore({ backend });
    expect(() => store.encrypt(SENTINEL, 'test secret')).toThrow(SecretStoreUnavailableError);
    expect(() => store.encrypt(SENTINEL, 'test secret')).toThrow(/refusing to store .* in plaintext/i);
  });

  it('refuses to decrypt when the keychain is unavailable', () => {
    const backend = makeFakeBackend();
    const store = createSecretStore({ backend });
    const blob = store.encrypt(SENTINEL);
    backend.setAvailable(false);
    expect(() => store.decrypt(blob)).toThrow(SecretStoreUnavailableError);
  });

  it('refuses plaintext / non-keychain blobs instead of returning them', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    expect(() => store.decrypt(SENTINEL)).toThrow(/not stored in the OS keychain/i);
    expect(() => store.decrypt('plaintext-password')).toThrow();
  });

  it('reports tampered blobs as an explicit keychain error', () => {
    const backend = makeFakeBackend();
    const store = createSecretStore({ backend });
    const blob = store.encrypt(SENTINEL);
    const tampered = PREFIX + Buffer.from('garbage').toString('base64');
    expect(tampered).not.toBe(blob);
    expect(() => store.decrypt(tampered)).toThrow(/decryption failed/i);
  });

  it('empty values stay empty and are not sent to the backend', () => {
    const backend = makeFakeBackend();
    const store = createSecretStore({ backend });
    expect(store.encrypt('')).toBe('');
    expect(store.decrypt('')).toBe('');
    expect(backend.calls.encrypt).toBe(0);
    expect(backend.calls.decrypt).toBe(0);
  });

  it('reports backend status', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    expect(store.isAvailable()).toBe(true);
    expect(store.status().available).toBe(true);
  });
});

describe('connection-store public API redaction (D-02)', () => {
  it('publicConnection strips password and exposes hasPassword only', () => {
    const pub = publicConnection({ id: 'c1', name: 'ssh', password: SENTINEL });
    expect(pub.password).toBeUndefined();
    expect(pub.hasPassword).toBe(true);
    expect(JSON.stringify(pub)).not.toContain(SENTINEL);
    expect(publicConnection({ id: 'c2', name: 'ssh' }).hasPassword).toBe(false);
  });

  it('redactConnectionForLog masks the password', () => {
    const out = redactConnectionForLog({ id: 'c1', password: SENTINEL });
    expect(out.password).toBe('***');
    expect(JSON.stringify(out)).not.toContain(SENTINEL);
  });
});

describe('createConnectionStore (A-03 / D-02)', () => {
  it('encrypts plaintext passwords on save and keeps them out of the stored value', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const out = conns.prepareForSave([{ id: 'c1', host: 'h', password: SENTINEL }], []);
    expect(out[0].password.startsWith(PREFIX)).toBe(true);
    expect(JSON.stringify(out)).not.toContain(SENTINEL);
  });

  it('preserves existing encrypted password when an update omits password', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const first = conns.prepareForSave([{ id: 'c1', host: 'h', password: SENTINEL }], []);
    const updated = conns.prepareForSave([{ id: 'c1', host: 'h2' }], first);
    expect(updated[0].password).toBe(first[0].password);
    expect(updated[0].host).toBe('h2');
  });

  it('clears the password when explicitly set to empty string', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const first = conns.prepareForSave([{ id: 'c1', password: SENTINEL }], []);
    const cleared = conns.prepareForSave([{ id: 'c1', password: '' }], first);
    expect(cleared[0].password).toBeUndefined();
  });

  it('propagates an explicit error when the keychain is unavailable (no plaintext fallback)', () => {
    const store = createSecretStore({ backend: makeFakeBackend({ available: false }) });
    const conns = createConnectionStore({ secretStore: store });
    expect(() => conns.prepareForSave([{ id: 'c1', password: SENTINEL }], [])).toThrow(SecretStoreUnavailableError);
  });

  it('resolves encrypted passwords server-side and refuses plaintext config values', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const stored = conns.prepareForSave([{ id: 'c1', password: SENTINEL }], [])[0];
    const resolved = conns.resolvePassword(stored, 'connection c1 password');
    expect(resolved.ok).toBe(true);
    expect(resolved.password).toBe(SENTINEL);

    const plain = conns.resolvePassword({ id: 'c1', password: SENTINEL }, 'connection c1 password');
    expect(plain.ok).toBe(false);
    expect(plain.error).toMatch(/not stored in the OS keychain/i);
    expect(JSON.stringify(plain)).not.toContain(SENTINEL);
  });

  it('migrates legacy AES blobs via the provided legacy decryptor', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    const legacyBlob = 'a'.repeat(32) + ':' + 'b'.repeat(32) + ':' + 'deadbeef';
    const conns = createConnectionStore({
      secretStore: store,
      legacyDecrypt: (blob: string) => (blob === legacyBlob ? SENTINEL : blob),
    });
    const res = conns.migrateStored([{ id: 'c1', password: legacyBlob }]);
    expect(res.changed).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.connections[0].password.startsWith(PREFIX)).toBe(true);
    expect(store.decrypt(res.connections[0].password)).toBe(SENTINEL);
  });

  it('migrates legacy plaintext passwords into the keychain during startup migration', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const res = conns.migrateStored([{ id: 'c1', password: SENTINEL }]);
    expect(res.changed).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.connections[0].password.startsWith(PREFIX)).toBe(true);
    expect(store.decrypt(res.connections[0].password)).toBe(SENTINEL);
  });

  it('strips plaintext passwords and marks them unavailable when keychain migration fails', () => {
    const store = createSecretStore({ backend: makeFakeBackend({ available: false }) });
    const conns = createConnectionStore({ secretStore: store });
    const res = conns.migrateStored([{ id: 'c1', password: SENTINEL }]);
    expect(res.changed).toBe(true);
    expect(res.errors.length).toBeGreaterThan(0);
    expect(res.connections[0].password).toBeUndefined();
    expect(res.connections[0].passwordUnavailable).toBe(true);
    expect(JSON.stringify(res.connections)).not.toContain(SENTINEL);
    expect(publicConnection(res.connections[0]).hasPassword).toBe(true);
    expect(conns.resolvePassword(res.connections[0]).ok).toBe(false);
  });

  it('never re-persists an existing plaintext password on update (migrates or throws)', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    const conns = createConnectionStore({ secretStore: store });
    const out = conns.prepareForSave([{ id: 'c1', host: 'h2' }], [{ id: 'c1', password: SENTINEL }]);
    expect(out[0].password.startsWith(PREFIX)).toBe(true);
    expect(JSON.stringify(out)).not.toContain(SENTINEL);

    const unavailable = createSecretStore({ backend: makeFakeBackend({ available: false }) });
    const conns2 = createConnectionStore({ secretStore: unavailable });
    expect(() => conns2.prepareForSave([{ id: 'c1', host: 'h2' }], [{ id: 'c1', password: SENTINEL }])).toThrow(SecretStoreUnavailableError);
  });

  it('marks cross-machine safe:v1 blobs unavailable, preserves ciphertext, and guides re-entry', () => {
    const original = createSecretStore({ backend: makeFakeBackend() });
    const blob = original.encrypt(SENTINEL, 'connection c1 password');
    const otherMachineBackend = {
      name: 'other-keychain',
      isEncryptionAvailable: () => true,
      encryptString: (plain: string) => Buffer.from('FAKEKEY:' + plain, 'utf8'),
      decryptString: () => { throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.'); },
    };
    const store = createSecretStore({ backend: otherMachineBackend });
    const conns = createConnectionStore({ secretStore: store });
    const res = conns.migrateStored([{ id: 'c1', password: blob }]);
    expect(res.changed).toBe(true);
    expect(res.errors.length).toBeGreaterThan(0);
    expect(res.connections[0].password).toBe(blob);
    expect(res.connections[0].passwordUnavailable).toBe(true);

    const pub = publicConnection(res.connections[0]);
    expect(pub.password).toBeUndefined();
    expect(pub.passwordUnavailable).toBe(true);
    const resolved = conns.resolvePassword(res.connections[0], 'connection c1 password');
    expect(resolved.ok).toBe(false);
    expect(resolved.error).toMatch(/unavailable/i);
    expect(resolved.error).toMatch(/re-enter the password/i);
    expect(JSON.stringify(resolved)).not.toContain(SENTINEL);

    // Saving without a new password keeps the ciphertext + unavailable flag.
    const preserved = conns.prepareForSave([{ id: 'c1', host: 'h2' }], res.connections);
    expect(preserved[0].password).toBe(blob);
    expect(preserved[0].passwordUnavailable).toBe(true);
    // Entering a new password re-encrypts on this machine and clears the flag.
    const renewed = conns.prepareForSave([{ id: 'c1', host: 'h2', password: 'NEW_SECRET' }], res.connections);
    expect(renewed[0].passwordUnavailable).toBeUndefined();
    expect(renewed[0].password.startsWith(PREFIX)).toBe(true);
    expect(JSON.stringify(renewed)).not.toContain('NEW_SECRET');
  });

  it('marks undecryptable legacy machine-AES blobs unavailable while preserving the blob', () => {
    const store = createSecretStore({ backend: makeFakeBackend() });
    const legacyBlob = 'a'.repeat(32) + ':' + 'b'.repeat(32) + ':' + 'deadbeef';
    const conns = createConnectionStore({
      secretStore: store,
      legacyDecrypt: (blob: string) => blob, // old utils.decryptPassword returns input on failure
    });
    const res = conns.migrateStored([{ id: 'c1', password: legacyBlob }]);
    expect(res.changed).toBe(true);
    expect(res.errors.length).toBeGreaterThan(0);
    expect(res.connections[0].password).toBe(legacyBlob);
    expect(res.connections[0].passwordUnavailable).toBe(true);
    expect(res.errors[0]).toMatch(/legacy machine-bound AES/i);
    const resolved = conns.resolvePassword(res.connections[0]);
    expect(resolved.ok).toBe(false);
    expect(resolved.error).toMatch(/unavailable/i);
    expect(resolved.error).toMatch(/re-enter the password/i);

    // Saving another field without re-entering keeps the legacy blob intact.
    const saved = conns.prepareForSave([{ id: 'c1', host: 'h2' }], res.connections);
    expect(saved[0].password).toBe(legacyBlob);
    expect(saved[0].passwordUnavailable).toBe(true);
  });
});
