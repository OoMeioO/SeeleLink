/**
 * Fifth retest desktop fixes:
 *  - R2-01: JS object literals with undefined/NaN/arrow/spread/comments/hex,
 *    fail-closed malformed fragments, sparse bracket matching allocation.
 *  - R2-05: token/entry-aware rollback for stale in-flight connects.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  redactText,
  formatLogArgs,
  formatMcpToolCall,
} = require('../../electron/log-redact.cjs');
const policy = require('../../electron/control-policy.cjs');
const { createFtpOps } = require('../../electron/ftp-ipc.cjs');

const ROOT = join(__dirname, '..', '..');
const MAIN = readFileSync(join(ROOT, 'electron', 'main.cjs'), 'utf8');
const FTP_IPC = readFileSync(join(ROOT, 'electron', 'ftp-ipc.cjs'), 'utf8');
const REDACT = readFileSync(join(ROOT, 'electron', 'log-redact.cjs'), 'utf8');
const SENTINEL = 'SENTINEL_SECRET_R5_xyz';
const ISO = '2026-12-22T12:00:00.000Z';

describe('R5 R2-01 mixed JS object literals', () => {
  it('redacts nested data sentinel with undefined/NaN/arrow/spread/comments/hex', () => {
    const jsCases = [
      `log: {data:{nested:'${SENTINEL}'}, x: undefined}`,
      `log: {data:{nested:'${SENTINEL}'}, x: NaN}`,
      `log: {data:{nested:'${SENTINEL}'}, fn: () => 1}`,
      `log: {data:{nested:'${SENTINEL}'}, fn: (a, b) => ({x: a})}`,
      `log: {data:{nested:'${SENTINEL}'}, ...other}`,
      `log: {data:{nested:'${SENTINEL}'}, /* c */ x: 0x10}`,
      `log: {data:{nested:'${SENTINEL}'}, // line\n x: 1}`,
      `log: {data:{nested:'${SENTINEL}'}, fn: function() { return {a: 1}; }}`,
      `log: {\"data\":{\"nested\":\"${SENTINEL}\"}, \"x\": undefined}`,
      `log: {\\"data\\":{\\"nested\\":\\"${SENTINEL}\\"}, \\"x\\": NaN}`,
      `log: {foo:{data:{nested:'${SENTINEL}'}, x: undefined}}`,
      `log: [{data:{nested:'${SENTINEL}'}}, undefined, NaN]`,
      `log: {get data() { return '${SENTINEL}'; }}`,
      `log: {data() { return '${SENTINEL}'; }}`,
      `log: {/* } */ data:{nested:'${SENTINEL}'}}`,
      `log: {[data]: '${SENTINEL}'}`,
    ];
    for (const s of jsCases) {
      expect(redactText(s), s).not.toContain(SENTINEL);
    }
    const sink = ISO + ' ' + formatLogArgs(['[exec:adb] args:', `{data:{nested:'${SENTINEL}'}, x: undefined}`]);
    expect(sink).not.toContain(SENTINEL);
    expect(formatMcpToolCall('x', { foo: `{data:{nested:'${SENTINEL}'}, x: undefined}` })).not.toContain(SENTINEL);
    expect(formatMcpToolCall('x', { foo: `{data:{nested:'${SENTINEL}'}, x: 0x10, /*c*/ fn: () => 1}` })).not.toContain(SENTINEL);
  });

  it('fails closed on unparseable sensitive fragments and skips allocation without brackets', () => {
    expect(REDACT).toContain('function fragmentHasSensitiveKey(candidate)');
    expect(REDACT).toContain('if (fragmentHasSensitiveKey(candidate))');
    expect(REDACT).not.toContain('Int32Array(n)');
    expect(REDACT).toMatch(/if \(firstOpen === -1\) return null/);
    // Even malformed JS-like text with a sensitive key must not leak.
    expect(redactText(`log: {data: [${SENTINEL}, x: ???}`)).not.toContain(SENTINEL);
    // Plain text without brackets returns unchanged and cheaply.
    const plain = 'a'.repeat(1_000_000);
    const t0 = performance.now();
    expect(redactText(plain)).toBe(plain);
    expect(performance.now() - t0).toBeLessThan(1000);
    // Plain bracket log text is preserved.
    expect(redactText('[exec:adb] args:')).toBe('[exec:adb] args:');
  });
});

describe('R5 R2-05 stale in-flight connect rollback', () => {
  it('stale token rollback cannot release a newer owner/attempt', () => {
    const owned = new Map<string, number>();
    const attempts = new Map<string, any>();
    const first = policy.claimConnection({ connId: 'c1', clientId: 1, ownedByClient: owned });
    expect(first.allowed).toBe(true);
    attempts.set('c1', { token: 1, clientId: 1, cancelled: false });
    // Client A disconnects: cleanup cancels attempt and releases ownership.
    owned.delete('c1');
    attempts.delete('c1');
    // Client B claims and establishes its session.
    const second = policy.claimConnection({ connId: 'c1', clientId: 2, ownedByClient: owned });
    expect(second.allowed).toBe(true);
    attempts.set('c1', { token: 2, clientId: 2, cancelled: false });
    // Stale A rollback with old token must be a no-op.
    const stale = policy.releaseClaimIfCurrent({
      connId: 'c1', clientId: 1, token: 1, ownedByClient: owned, attempts,
    });
    expect(stale.released).toBe(false);
    expect(owned.get('c1')).toBe(2);
    expect(attempts.get('c1').token).toBe(2);
    // B's own rollback releases its reservation.
    const own = policy.releaseClaimIfCurrent({
      connId: 'c1', clientId: 2, token: 2, ownedByClient: owned, attempts,
    });
    expect(own.released).toBe(true);
    expect(owned.has('c1')).toBe(false);
    expect(attempts.has('c1')).toBe(false);
  });

  it('main uses attempt tokens, entry-aware rollbacks and cancels pending connects on disconnect', () => {
    expect(MAIN).toContain('const webBridgeConnectAttempts = new Map()');
    expect(MAIN).toContain('function isWebBridgeConnectCurrent(clientId, connId, token)');
    expect(MAIN).toContain('function releaseWebBridgeConnect(clientId, connId, token)');
    expect(MAIN).toContain('releaseClaimIfCurrent({');
    expect(MAIN).toContain('function cancelWebBridgeConnectAttempt(clientId, connId)');
    expect(MAIN).toMatch(/function cleanupWebBridgeClientConnections\(clientId\)[\s\S]{0,1200}cancelWebBridgeConnectAttempt\(clientId, connId\)/);
    expect(MAIN).toContain('if (owner === clientId) {');
    // Entry-aware disconnect helpers.
    for (const fn of ['disconnectCMD', 'disconnectPowerShell', 'disconnectSerialByConnId', 'disconnectWebSocket']) {
      const re = new RegExp(`function ${fn}\\(connId\\)[\\s\\S]{0,500}expectedEntry !== undefined && [a-zA-Z]+ !== expectedEntry`);
      expect(MAIN, fn).toMatch(re);
    }
    expect(MAIN).toMatch(/function connectWebSocket\(connId, url, existingLogId, opts = \{\}\)[\s\S]{0,2500}opts\.guard\(\)[\s\S]{0,800}wsConnections\.set\(connId, entry\)/);
    expect(MAIN).toContain('if (typeof opts.onEntry === \'function\') opts.onEntry(entry)');
    expect(MAIN).toMatch(/connectSerialFromRequest\(connId, request, \{[\s\S]{0,300}guard: \(\) => isWebBridgeConnectCurrent/);
    expect(MAIN).toMatch(/ftpOps\.connect\(connId, ftpData, \{[\s\S]{0,300}token: claim\.token/);
    expect(MAIN).toContain('claim.attempt.cancel = () => {');
    expect(MAIN).toContain('ftpOps.cancelPendingConnect(connId, claim.token)');
    expect(MAIN).toMatch(/case 'android:connect':[\s\S]{0,2200}onAndroidEntry/);
    expect(MAIN).toMatch(/const entry = \{ deviceId, client: null \};[\s\S]{0,300}context\.onAndroidEntry\(entry\)/);
  });

  it('ftp-ipc connect/disconnect are token/entry aware and testable without a server', () => {
    expect(FTP_IPC).toContain('const connectingFtp = new Map()');
    expect(FTP_IPC).toContain('const token = options && options.token !== undefined');
    expect(FTP_IPC).toContain('if (!isCurrent())');
    expect(FTP_IPC).toContain('function cancelPendingConnect(connId, token)');
    expect(FTP_IPC).toContain('expectedEntry !== undefined && s !== expectedEntry');

    const ops = createFtpOps({ log: () => {} });
    const entryA = { client: { disconnect() {} } };
    const entryB = { client: { disconnect() {} } };
    ops.sessions.set('c-r5', entryB);
    ops.activeTransfers.set('t-r5', {
      connId: 'c-r5', client: { disconnect() {} }, cancelled: false,
    });
    try {
      // Stale A rollback must not delete B's session or cancel B's transfers.
      const stale = ops.disconnect('c-r5', entryA);
      expect(stale.ok).toBe(false);
      expect(stale.stale).toBe(true);
      expect(ops.sessions.get('c-r5')).toBe(entryB);
      expect(ops.activeTransfers.get('t-r5').cancelled).toBe(false);
      // B's own disconnect with expected entry cleans up B's session.
      const own = ops.disconnect('c-r5', entryB);
      expect(own.ok).toBe(true);
      expect(ops.sessions.has('c-r5')).toBe(false);
      expect(ops.cancelPendingConnect('c-r5', 999)).toBe(false);
    } finally {
      ops.activeTransfers.delete('t-r5');
      ops.sessions.delete('c-r5');
    }
  });
});
