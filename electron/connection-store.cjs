/**
 * Connection persistence helpers with OS-keychain secrets (A-03 / D-02).
 *
 * Pure CJS with injectable secret store / legacy decryptor so the API
 * redaction and encryption rules can be unit-tested.
 *
 * Rules:
 *   - Public API views never include plaintext passwords; they expose
 *     `hasPassword` instead.
 *   - Saving a connection encrypts a plaintext password through the secret
 *     store; if the keychain is unavailable the error propagates (no plaintext
 *     fallback). Omitting `password` on update preserves the existing stored
 *     password; empty string clears it.
 *   - Resolving a saved password for server-side connect requires the secret
 *     store to decrypt the blob (legacy machine-AES is migrated separately).
 */
'use strict';

const { SecretStoreError } = require('./secret-store.cjs');

function hasStoredPassword(conn) {
  return !!(conn && typeof conn.password === 'string' && conn.password.length > 0);
}

/** Public connection view: strips password entirely, adds hasPassword. */
function publicConnection(conn) {
  if (!conn || typeof conn !== 'object') return conn;
  const { password, ...rest } = conn;
  return { ...rest, hasPassword: hasStoredPassword({ password }) || conn.passwordUnavailable === true };
}

/** Log-safe connection view: masks password if present. */
function redactConnectionForLog(conn) {
  if (!conn || typeof conn !== 'object') return conn;
  const { password, ...rest } = conn;
  return { ...rest, password: password ? '***' : undefined };
}

function createConnectionStore({ secretStore, legacyDecrypt } = {}) {
  if (!secretStore) throw new Error('connection-store: secretStore required');

  /**
   * Prepare connections for writing to config.yaml.
   * `existingStored` is the raw array currently on disk (encrypted passwords).
   */
  function prepareForSave(conns, existingStored = []) {
    const existingById = new Map();
    for (const c of Array.isArray(existingStored) ? existingStored : []) {
      if (c && c.id !== undefined) existingById.set(c.id, c);
    }
    const list = Array.isArray(conns) ? conns : [];
    return list.map((conn) => {
      if (!conn || typeof conn !== 'object') return conn;
      const out = { ...conn };
      // Don't persist the derived public flag.
      delete out.hasPassword;
      const prev = existingById.get(out.id);
      if (out.password === undefined || out.password === null) {
        if (prev && hasStoredPassword(prev)) {
          if (secretStore.isEncrypted(prev.password)) {
            out.password = prev.password;
            delete out.passwordUnavailable;
          } else {
            // Never re-persist plaintext/legacy blobs: migrate through the keychain.
            const label = `connection ${out.id || ''} password`.trim();
            const resolved = resolvePassword(prev, label);
            let plain;
            if (resolved.ok) plain = resolved.password;
            else if (!/^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]+$/i.test(prev.password)) plain = prev.password;
            else throw new SecretStoreError(resolved.error);
            out.password = secretStore.encrypt(plain, label);
            delete out.passwordUnavailable;
          }
        } else if (prev && prev.passwordUnavailable) {
          delete out.password;
          out.passwordUnavailable = true;
        } else {
          delete out.password;
          delete out.passwordUnavailable;
        }
      } else if (out.password === '') {
        delete out.password;
        delete out.passwordUnavailable;
      } else if (secretStore.isEncrypted(out.password)) {
        // Already an OS-keychain blob.
        delete out.passwordUnavailable;
      } else {
        out.password = secretStore.encrypt(String(out.password), `connection ${out.id || ''} password`.trim());
        delete out.passwordUnavailable;
      }
      return out;
    });
  }

  /**
   * Resolve a saved connection password for server-side connect.
   * Returns { ok, password, error }.
   */
  function resolvePassword(storedConn, label = 'connection password') {
    if (storedConn && storedConn.passwordUnavailable) {
      return { ok: false, error: `${label} unavailable: OS keychain migration failed; re-enter the password` };
    }
    if (!storedConn || !storedConn.password) return { ok: true, password: '' };
    const blob = storedConn.password;
    if (secretStore.isEncrypted(blob)) {
      try {
        return { ok: true, password: secretStore.decrypt(blob, label) };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }
    // Legacy machine-derived AES blob (iv:tag:cipher) can be decrypted for
    // migration/backward compatibility, but plaintext values are refused.
    if (typeof legacyDecrypt === 'function' && typeof blob === 'string' && /^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]+$/i.test(blob)) {
      try {
        const dec = legacyDecrypt(blob);
        if (typeof dec === 'string' && dec && dec !== blob) {
          return { ok: true, password: dec, legacy: true };
        }
      } catch (e) { /* fall through */ }
    }
    return {
      ok: false,
      error: `${label} is not stored in the OS keychain (plaintext/legacy value refused)`,
    };
  }

  /** Re-encrypt legacy/plaintext secrets into the keychain; returns {changed, errors}. */
  function migrateStored(conns) {
    const errors = [];
    let changed = false;
    const out = (Array.isArray(conns) ? conns : []).map((conn) => {
      if (!conn || typeof conn !== 'object' || !hasStoredPassword(conn)) return conn;
      if (secretStore.isEncrypted(conn.password)) return conn;
      const label = `connection ${conn.id || ''} password`.trim();
      const resolved = resolvePassword(conn, label);
      let plain = null;
      if (resolved.ok) {
        plain = resolved.password;
      } else if (!/^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]+$/i.test(conn.password)) {
        // Legacy plaintext value in config: encrypt it once during migration.
        plain = conn.password;
      } else {
        errors.push(resolved.error);
        changed = true;
        const { password, ...rest } = conn;
        return { ...rest, passwordUnavailable: true };
      }
      try {
        const encrypted = secretStore.encrypt(plain, label);
        changed = true;
        return { ...conn, password: encrypted };
      } catch (e) {
        errors.push(e.message);
        changed = true;
        const { password, ...rest } = conn;
        return { ...rest, passwordUnavailable: true };
      }
    });
    return { connections: out, changed, errors };
  }

  return { prepareForSave, resolvePassword, migrateStored };
}

module.exports = {
  SecretStoreError,
  publicConnection,
  redactConnectionForLog,
  createConnectionStore,
};
