/**
 * Sixth retest desktop fixes:
 *  - R2-01: truncated/unbalanced sensitive JSON fragments fail closed;
 *    computed keys and non-standard keys are covered.
 *  - R2-05 low residual: same-client disconnect/reconnect token generation.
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
const { formatSessionLogEntry } = require('../../electron/session-log-format.cjs');
const policy = require('../../electron/control-policy.cjs');

const ROOT = join(__dirname, '..', '..');
const MAIN = readFileSync(join(ROOT, 'electron', 'main.cjs'), 'utf8');
const REDACT = readFileSync(join(ROOT, 'electron', 'log-redact.cjs'), 'utf8');
const SENTINEL = 'SENTINEL_R6_ABC123';
const ISO = '2026-12-22T12:00:00.000Z';

describe('R6 R2-01 truncated/unbalanced sensitive fragments', () => {
  it('fails closed for truncated JSON and unbalanced tails through all sinks', () => {
    const cases = [
      `{"data": {"nested":"${SENTINEL}"`,
      `log: {"data": {"nested":"${SENTINEL}"`,
      `{"payload": [{"deep":"${SENTINEL}"}]`,
      `log: {"transcript": {"nested":"${SENTINEL}"}`,
      `log: {\\"data\\": {\\"nested\\":\\"${SENTINEL}\\"}`,
      `{data: {nested:'${SENTINEL}'}`,
      `{"data": {"nested":"${SENTINEL}"}, [bad}`,
      `{"payload": [{"deep":"${SENTINEL}"}, [bad}`,
      `log: {x: 1, foo: {"data": {"nested":"${SENTINEL}"}`,
    ];
    for (const s of cases) {
      const out = redactText(s);
      expect(out, s).not.toContain(SENTINEL);
    }
    const sink = ISO + ' ' + formatLogArgs(['error:', `{"data": {"nested":"${SENTINEL}"`]);
    expect(sink).not.toContain(SENTINEL);
    expect(formatMcpToolCall('x', { foo: `{"data": {"nested":"${SENTINEL}"}` })).not.toContain(SENTINEL);
    const session = formatSessionLogEntry({
      direction: 'receive',
      data: `{"data": {"nested":"${SENTINEL}"}`,
      capturePayload: true,
      time: '12:00:00',
    });
    expect(session).not.toContain(SENTINEL);
  });

  it('fails closed for computed keys and non-standard keys in unparseable fragments', () => {
    const cases = [
      `log: {[\`data\`]: '${SENTINEL}'}`,
      `log: {[String("data")]: '${SENTINEL}'}`,
      `log: {["da"+"ta"]: '${SENTINEL}'}`,
      `log: {[String("da")+"ta"]: '${SENTINEL}'}`,
      `log: {[\`da\`+\`ta\`]: '${SENTINEL}'}`,
      `{" data ": {nested:'${SENTINEL}'}, [bad}`,
      `{\\u0064ata: {nested:'${SENTINEL}'}, [bad}`,
      `{[data]: {nested:'${SENTINEL}'}, [bad}`,
      `{get data() { return '${SENTINEL}'; }, [bad}`,
      `{[\`data\`]: {nested:'${SENTINEL}'}, [bad}`,
      `{[String("data")]: {nested:'${SENTINEL}'}, [bad}`,
      `{["da"+"ta"]: {nested:'${SENTINEL}'}, [bad}`,
      `log: {[foo()]: '${SENTINEL}'}`,
    ];
    for (const s of cases) {
      expect(redactText(s), s).not.toContain(SENTINEL);
    }
  });

  it('fuzzes truncations of sensitive JSON/JS literals and mixed escapes', () => {
    const payloads = [
      JSON.stringify({ data: { nested: SENTINEL } }),
      JSON.stringify({ payload: [{ deep: SENTINEL }] }),
      JSON.stringify({ transcript: { nested: SENTINEL } }),
      `{data:{nested:'${SENTINEL}'}}`,
      `{[\`data\`]: '${SENTINEL}'}`,
      `{[String("data")]: {nested:'${SENTINEL}'}}`,
      `{["da"+"ta"]: {nested:'${SENTINEL}'}}`,
      `{\\u0064ata: {nested:'${SENTINEL}'}}`,
      `{" data ": {nested:'${SENTINEL}'}}`,
      `{get data() { return '${SENTINEL}'; }}`,
      `{\\"data\\": {\\"nested\\":\\"${SENTINEL}\\"}}`,
      `{\\\\"data\\\\": {\\\\"nested\\\\":\\\\"${SENTINEL}\\\\"}}`,
    ];
    let checked = 0;
    for (const payload of payloads) {
      for (let cut = 1; cut <= payload.length; cut++) {
        const truncated = payload.slice(0, cut);
        if (!truncated.includes(SENTINEL)) continue;
        checked++;
        const withPrefix = 'log: ' + truncated;
        expect(redactText(withPrefix), withPrefix).not.toContain(SENTINEL);
        expect(formatMcpToolCall('x', { foo: withPrefix }), withPrefix).not.toContain(SENTINEL);
        // Also append an unbalanced tail after the truncation.
        const withTail = withPrefix + ', [bad}';
        expect(redactText(withTail), withTail).not.toContain(SENTINEL);
      }
    }
    expect(checked).toBeGreaterThan(40);
    // Unmatched brackets still stay linear/cheap.
    const t0 = performance.now();
    expect(redactText('{'.repeat(32000))).toBe('{'.repeat(32000));
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(REDACT).toContain('normalizeForSensitiveDetection(candidate)');
    expect(REDACT).toContain('fragmentHasSensitiveKey(s.slice(i))');
    expect(REDACT).toContain('normalizeComputedKeyExpression(inner)');
  });
});

describe('R6 R2-05 same-client disconnect/reconnect attempt boundary', () => {
  it('keeps finalized token generation so old token cannot release newer ownership', () => {
    const owned = new Map<string, number>();
    const attempts = new Map<string, any>();
    // First connect by client A, token 1 finalized (attempt retained).
    expect(policy.claimConnection({ connId: 'c1', clientId: 1, ownedByClient: owned }).allowed).toBe(true);
    attempts.set('c1', { token: 1, clientId: 1, cancelled: false, finalized: true });
    // Explicit disconnect cancels attempt and releases ownership.
    attempts.delete('c1');
    owned.delete('c1');
    // Same client A reconnects same connId with token 2 and finalizes.
    expect(policy.claimConnection({ connId: 'c1', clientId: 1, ownedByClient: owned }).allowed).toBe(true);
    attempts.set('c1', { token: 2, clientId: 1, cancelled: false, finalized: true });
    // Old token 1 late rollback/close must not release token 2 ownership.
    const stale = policy.releaseClaimIfCurrent({
      connId: 'c1', clientId: 1, token: 1, ownedByClient: owned, attempts,
    });
    expect(stale.released).toBe(false);
    expect(stale.reason).toBe('stale-token');
    expect(owned.get('c1')).toBe(1);
    expect(attempts.get('c1').token).toBe(2);
    // Current token 2 still releases normally.
    const own = policy.releaseClaimIfCurrent({
      connId: 'c1', clientId: 1, token: 2, ownedByClient: owned, attempts,
    });
    expect(own.released).toBe(true);
    expect(owned.has('c1')).toBe(false);
    expect(attempts.has('c1')).toBe(false);
  });

  it('main retains finalized token generation and cancels attempts on explicit disconnect', () => {
    expect(MAIN).toMatch(/function finalizeWebBridgeConnection\(clientId, connId, token\)[\s\S]{0,500}attempt\.finalized = true/);
    expect(MAIN).not.toMatch(/function finalizeWebBridgeConnection[\s\S]{0,600}webBridgeConnectAttempts\.delete\(connId\)/);
    for (const action of ['cmd', 'ps', 'ssh', 'serial', 'ws', 'android', 'ftp']) {
      const re = new RegExp(`case '${action}:disconnect'[^:]*:[\\s\\S]{0,300}cancelWebBridgeConnectAttempt\\(clientId, connId\\)`);
      expect(MAIN, action).toMatch(re);
    }
  });
});
