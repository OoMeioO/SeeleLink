/**
 * OS keychain-backed secret store (A-03).
 *
 * Secrets (connection passwords, WebBridge/MCP tokens, device tokens) are
 * encrypted with Electron safeStorage — macOS Keychain, Windows DPAPI, or
 * Linux libsecret/kwallet — and stored as `safe:v1:<base64>` blobs in
 * config.yaml. There is NO plaintext fallback: if the OS keychain backend is
 * unavailable, encrypt/decrypt throws an explicit SecretStoreError instead of
 * returning or persisting plaintext.
 *
 * Pure CJS with an injectable backend so it can be unit-tested without
 * launching Electron.
 */
'use strict';

const PREFIX = 'safe:v1:';

class SecretStoreError extends Error {
  constructor(message, code = 'SECRET_STORE_ERROR') {
    super(message);
    this.name = 'SecretStoreError';
    this.code = code;
  }
}

class SecretStoreUnavailableError extends SecretStoreError {
  constructor(message) {
    super(message, 'SECRET_STORE_UNAVAILABLE');
    this.name = 'SecretStoreUnavailableError';
  }
}

function createSecretStore({ backend, log } = {}) {
  const logger = typeof log === 'function' ? log : () => {};

  function backendAvailable() {
    if (!backend) return false;
    try {
      if (typeof backend.isEncryptionAvailable === 'function') return !!backend.isEncryptionAvailable();
      if (typeof backend.isAvailable === 'function') return !!backend.isAvailable();
      return false;
    } catch (e) {
      logger('[secret-store] availability check failed:', e && e.message);
      return false;
    }
  }

  function isEncrypted(value) {
    return typeof value === 'string' && value.startsWith(PREFIX) && value.length > PREFIX.length;
  }

  function encrypt(plainText, label = 'secret') {
    if (plainText === undefined || plainText === null || plainText === '') return '';
    if (typeof plainText !== 'string') plainText = String(plainText);
    if (!backendAvailable()) {
      throw new SecretStoreUnavailableError(
        `OS keychain unavailable; refusing to store ${label} in plaintext`,
      );
    }
    let buf;
    try {
      buf = backend.encryptString(plainText);
    } catch (e) {
      throw new SecretStoreUnavailableError(
        `OS keychain encryption failed for ${label}: ${e && e.message ? e.message : e}`,
      );
    }
    if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) {
      throw new SecretStoreUnavailableError(`OS keychain returned an empty ciphertext for ${label}`);
    }
    return PREFIX + buf.toString('base64');
  }

  function decrypt(blob, label = 'secret') {
    if (blob === undefined || blob === null || blob === '') return '';
    if (!isEncrypted(blob)) {
      throw new SecretStoreError(
        `${label} is not stored in the OS keychain (refusing plaintext/legacy value)`,
        'SECRET_NOT_IN_KEYCHAIN',
      );
    }
    if (!backendAvailable()) {
      throw new SecretStoreUnavailableError(
        `OS keychain unavailable; cannot decrypt ${label}`,
      );
    }
    let buf;
    try {
      buf = Buffer.from(blob.slice(PREFIX.length), 'base64');
    } catch (e) {
      throw new SecretStoreError(`invalid keychain blob for ${label}`, 'SECRET_BLOB_INVALID');
    }
    if (!buf || buf.length === 0) {
      throw new SecretStoreError(`invalid keychain blob for ${label}`, 'SECRET_BLOB_INVALID');
    }
    try {
      const out = backend.decryptString(buf);
      if (typeof out !== 'string') throw new Error('backend returned non-string');
      return out;
    } catch (e) {
      throw new SecretStoreUnavailableError(
        `OS keychain decryption failed for ${label}: ${e && e.message ? e.message : e}`,
      );
    }
  }

  function status() {
    return {
      available: backendAvailable(),
      backend: backend && backend.name ? backend.name : 'os-keychain',
      prefix: PREFIX,
    };
  }

  return { PREFIX, isEncrypted, encrypt, decrypt, isAvailable: backendAvailable, status };
}

/**
 * R2-08: Linux Electron may fall back to `basic_text` (obfuscation, not real
 * encryption) or `unknown` when libsecret/kwallet is unavailable. Treat those
 * as an unavailable keychain so we fail closed instead of claiming security.
 */
function isWeakLinuxStorageBackend(backendName) {
  const b = String(backendName || '').trim().toLowerCase();
  return !b || b === 'basic_text' || b === 'unknown';
}

/** Wrap Electron's safeStorage into the injectable backend shape. */
function createElectronSafeStorageBackend(safeStorage, platformOverride) {
  const platform = platformOverride || process.platform;
  const name = platform === 'darwin' ? 'macos-keychain'
    : platform === 'win32' ? 'windows-dpapi'
      : 'linux-libsecret';
  return {
    name,
    isEncryptionAvailable() {
      if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function') return false;
      if (platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
        let selected = '';
        try { selected = safeStorage.getSelectedStorageBackend(); } catch (e) { return false; }
        if (isWeakLinuxStorageBackend(selected)) return false;
      }
      return !!safeStorage.isEncryptionAvailable();
    },
    encryptString(plain) {
      if (!safeStorage || typeof safeStorage.encryptString !== 'function') {
        throw new Error('safeStorage.encryptString unavailable');
      }
      return safeStorage.encryptString(plain);
    },
    decryptString(buf) {
      if (!safeStorage || typeof safeStorage.decryptString !== 'function') {
        throw new Error('safeStorage.decryptString unavailable');
      }
      return safeStorage.decryptString(buf);
    },
  };
}

module.exports = {
  PREFIX,
  SecretStoreError,
  SecretStoreUnavailableError,
  createSecretStore,
  createElectronSafeStorageBackend,
  isWeakLinuxStorageBackend,
};
