/**
 * Fourth retest desktop fixes (R4-NEW-01 log redactor robustness,
 * R2-05 atomic WebBridge connect ownership reservation).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..');
const MAIN = readFileSync(join(ROOT, 'electron', 'main.cjs'), 'utf8');
const FTP_IPC = readFileSync(join(ROOT, 'electron', 'ftp-ipc.cjs'), 'utf8');
const REDACT = readFileSync(join(ROOT, 'electron', 'log-redact.cjs'), 'utf8');

describe('R4-NEW-01 log redactor safety', () => {
  it('uses linear bracket matching and bounded depth, with fail-closed catch', () => {
    expect(REDACT).toContain('function computeJsonMatches(s)');
    expect(REDACT).toContain('if (firstOpen === -1) return null');
    expect(REDACT).not.toContain('Int32Array(n)');
    expect(REDACT).not.toContain('function findRawJsonEnd(s, start)');
    expect(REDACT).not.toContain('function findSimpleJsonEnd(s, start)');
    expect(REDACT).toContain('MAX_JSON_DEPTH = 64');
    expect(REDACT).toMatch(/MAX_JSON_LAYERS = (\d+)/);
    const layers = Number((REDACT.match(/MAX_JSON_LAYERS = (\d+)/) || [])[1]);
    expect(layers).toBeGreaterThan(16);
    expect(REDACT).toContain('TOO_DEEP');
    expect(REDACT).toContain('function parseRelaxed(candidate)');
    expect(REDACT).toMatch(/function redactText\(input, depth = 0\)[\s\S]{0,300}try \{[\s\S]{0,120}catch \(e\)[\s\S]{0,80}return REDACTED/);
    expect(MAIN).toMatch(/function log\(\.\.\.args\)[\s\S]{0,500}try \{[\s\S]{0,200}redactText\(/);
  });
});

describe('R2-05 atomic WebBridge connect ownership (R4)', () => {
  it('claims ownership synchronously before async connect and finalizes/rolls back', () => {
    expect(MAIN).toMatch(/function checkWebBridgeConnectionAvailable\(connId, clientId\)[\s\S]{0,900}claimConnection\(\{/);
    expect(MAIN).toMatch(/function finalizeWebBridgeConnection\(clientId, connId, token\)/);
    expect(MAIN).toContain('if (clientId !== undefined && ownerId !== clientId) return;');
    const finalizeCount = (MAIN.match(/finalizeWebBridgeConnection\(clientId, connId, claim\.token\)/g) || []).length;
    expect(finalizeCount).toBeGreaterThanOrEqual(7);
    const rollbackCount = (MAIN.match(/releaseWebBridgeConnect\(clientId, connId, claim\.token\)/g) || []).length;
    expect(rollbackCount).toBeGreaterThanOrEqual(7);
    for (const prefix of ['cmd', 'ps', 'ssh', 'serial', 'ws', 'android', 'ftp']) {
      const re = new RegExp(`case '${prefix}:connect': \\{[\\s\\S]{0,1800}checkWebBridgeConnectionAvailable\\(connId, clientId\\)[\\s\\S]{0,3500}finalizeWebBridgeConnection\\(clientId, connId, claim\\.token\\)`);
      expect(MAIN, prefix).toMatch(re);
    }
  });

  it('ftp-ipc rejects concurrent duplicate connects for the same connId', () => {
    expect(FTP_IPC).toContain('const connectingFtp = new Map()');
    expect(FTP_IPC).toContain('if (existingAttempt && !existingAttempt.cancelled)');
    expect(FTP_IPC).toContain("connection already in progress");
    expect(FTP_IPC).toContain('function cancelPendingConnect(connId, token)');
    expect(FTP_IPC).toMatch(/finally \{\s*if \(connectingFtp\.get\(connId\) === attempt\) connectingFtp\.delete\(connId\);/);
  });
});
