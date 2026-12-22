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
    expect(REDACT).toContain('Int32Array(n)');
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
    expect(MAIN).toContain('function finalizeWebBridgeConnection(clientId, connId)');
    expect(MAIN).toContain('if (clientId !== undefined && ownerId !== clientId) return;');
    const finalizeCount = (MAIN.match(/finalizeWebBridgeConnection\(clientId, connId\)/g) || []).length;
    expect(finalizeCount).toBeGreaterThanOrEqual(7);
    const rollbackCount = (MAIN.match(/releaseWebBridgeOwnership\(connId, clientId\)/g) || []).length;
    expect(rollbackCount).toBeGreaterThanOrEqual(7);
    for (const prefix of ['cmd', 'ps', 'ssh', 'serial', 'ws', 'android', 'ftp']) {
      const re = new RegExp(`case '${prefix}:connect': \\{[\\s\\S]{0,1600}checkWebBridgeConnectionAvailable\\(connId, clientId\\)[\\s\\S]{0,3000}finalizeWebBridgeConnection\\(clientId, connId\\)`);
      expect(MAIN, prefix).toMatch(re);
    }
  });

  it('ftp-ipc rejects concurrent duplicate connects for the same connId', () => {
    expect(FTP_IPC).toContain('const connectingFtp = new Set()');
    expect(FTP_IPC).toContain("if (connectingFtp.has(connId))");
    expect(FTP_IPC).toContain("connection already in progress");
    expect(FTP_IPC).toMatch(/finally \{\s*connectingFtp\.delete\(connId\);/);
  });
});
