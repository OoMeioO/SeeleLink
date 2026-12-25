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

// Legacy pre-A-03 machine-bound AES format: ivHex:authTagHex:cipherHex.
const LEGACY_AES_RE = /^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]+$/i;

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

/**
 * Return a new list with `incoming` replacing the stored connection that has
 * the same id (or appended). Never mutates `stored`, so callers can pass the
 * pre-edit stored list to `prepareForSave` as the source of existing secrets.
 */
function upsertConnection(stored, incoming) {
  const list = (Array.isArray(stored) ? stored : []).slice();
  if (!incoming || typeof incoming !== 'object') return list;
  const idx = list.findIndex((c) => c && c.id === incoming.id);
  if (idx >= 0) list[idx] = incoming;
  else list.push(incoming);
  return list;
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
      const label = `connection ${out.id || ''} password`.trim();
      const preserveUnavailable = (prevConn) => {
        out.passwordUnavailable = true;
        // Keep recoverable ciphertext (keychain/legacy blob), never plaintext.
        if (prevConn && typeof prevConn.password === 'string' && prevConn.password.length > 0
          && (secretStore.isEncrypted(prevConn.password) || LEGACY_AES_RE.test(prevConn.password))) {
          out.password = prevConn.password;
        } else {
          delete out.password;
        }
      };
      if (out.password === undefined || out.password === null) {
        if (prev && prev.passwordUnavailable) {
          preserveUnavailable(prev);
        } else if (prev && hasStoredPassword(prev)) {
          if (secretStore.isEncrypted(prev.password)) {
            out.password = prev.password;
            delete out.passwordUnavailable;
          } else {
            // Never re-persist plaintext/legacy blobs: migrate through the keychain.
            const resolved = resolvePassword(prev, label);
            let plain;
            if (resolved.ok) plain = resolved.password;
            else if (!LEGACY_AES_RE.test(prev.password)) plain = prev.password;
            else {
              // Legacy machine-AES blob that cannot be decrypted here: preserve
              // the ciphertext for offline recovery and guide password re-entry.
              out.password = prev.password;
              out.passwordUnavailable = true;
              return out;
            }
            out.password = secretStore.encrypt(plain, label);
            delete out.passwordUnavailable;
          }
        } else {
          delete out.password;
          delete out.passwordUnavailable;
        }
      } else if (out.password === '') {
        delete out.password;
        delete out.passwordUnavailable;
      } else if (secretStore.isEncrypted(out.password)) {
        // Already an OS-keychain blob. Keep an explicit unavailable flag (or
        // one carried over from the stored record when the blob is unchanged):
        // saving a sibling connection must not silently mark a cross-machine
        // blob as usable again.
        if (out.passwordUnavailable === true) {
          out.passwordUnavailable = true;
        } else if (prev && prev.passwordUnavailable && out.password === prev.password) {
          out.passwordUnavailable = true;
        } else {
          delete out.passwordUnavailable;
        }
      } else if (LEGACY_AES_RE.test(out.password)) {
        // Legacy machine-AES blob passed through unchanged.
        out.passwordUnavailable = true;
      } else {
        out.password = secretStore.encrypt(String(out.password), label);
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
      return {
        ok: false,
        error: `${label} unavailable: saved password cannot be decrypted on this machine (bound to the original OS keychain/user/machine or app signature); re-enter the password`,
      };
    }
    if (!storedConn || !storedConn.password) return { ok: true, password: '' };
    const blob = storedConn.password;
    if (secretStore.isEncrypted(blob)) {
      try {
        return { ok: true, password: secretStore.decrypt(blob, label) };
      } catch (e) {
        return {
          ok: false,
          error: `${label} unavailable: saved password cannot be decrypted on this machine (OS keychain/user/machine-bound or app signature changed); re-enter the password (${e.message})`,
        };
      }
    }
    // Legacy machine-derived AES blob (iv:tag:cipher) can be decrypted for
    // migration/backward compatibility, but plaintext values are refused.
    if (typeof blob === 'string' && LEGACY_AES_RE.test(blob)) {
      if (typeof legacyDecrypt === 'function') {
        try {
          const dec = legacyDecrypt(blob);
          if (typeof dec === 'string' && dec && dec !== blob) {
            return { ok: true, password: dec, legacy: true };
          }
        } catch (e) { /* fall through */ }
      }
      return {
        ok: false,
        error: `${label} unavailable: legacy machine-bound AES password cannot be decrypted on this machine; re-enter the password`,
      };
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
      const label = `connection ${conn.id || ''} password`.trim();
      if (secretStore.isEncrypted(conn.password)) {
        // Validate keychain blobs: cross-machine/user/signature copies fail to
        // decrypt here. Keep the blob for recovery but flag it explicitly.
        try {
          secretStore.decrypt(conn.password, label);
          if (conn.passwordUnavailable) {
            changed = true;
            const { passwordUnavailable, ...rest } = conn;
            return rest;
          }
          return conn;
        } catch (e) {
          errors.push(`${label}: ${e.message}`);
          if (conn.passwordUnavailable !== true) changed = true;
          return { ...conn, passwordUnavailable: true };
        }
      }
      const resolved = resolvePassword(conn, label);
      let plain = null;
      if (resolved.ok) {
        plain = resolved.password;
      } else if (!LEGACY_AES_RE.test(conn.password)) {
        // Legacy plaintext value in config: encrypt it once during migration.
        plain = conn.password;
      } else {
        errors.push(resolved.error);
        changed = true;
        // Keep the legacy ciphertext for possible offline recovery.
        return { ...conn, passwordUnavailable: true };
      }
      try {
        const encrypted = secretStore.encrypt(plain, label);
        changed = true;
        const next = { ...conn, password: encrypted };
        delete next.passwordUnavailable;
        return next;
      } catch (e) {
        errors.push(e.message);
        changed = true;
        if (LEGACY_AES_RE.test(conn.password)) {
          return { ...conn, passwordUnavailable: true };
        }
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
  LEGACY_AES_RE,
  publicConnection,
  redactConnectionForLog,
  upsertConnection,
  createConnectionStore,
};
