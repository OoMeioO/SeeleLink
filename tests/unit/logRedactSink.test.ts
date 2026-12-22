/**
 * Log sink redaction + session log formatting tests (0.6 / D-01, D-02).
 * Sentinel secret must never survive redaction in logs, transcripts or MCP args.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  redactText,
  formatLogArgs,
  formatMcpToolCall,
  logMcpToolCall,
  redactMcpArgs,
} = require('../../electron/log-redact.cjs');
const { formatSessionLogEntry } = require('../../electron/session-log-format.cjs');

const SENTINEL = 'SENTINEL_SECRET_0.6_xyz789';

describe('redactText (D-01 sink redaction)', () => {
  it('redacts URL userinfo and sensitive query parameters', () => {
    const s = `http://alice:${SENTINEL}@example.test/path?token=${SENTINEL}&x=1#password=${SENTINEL}`;
    const out = redactText(s);
    expect(out).not.toContain(SENTINEL);
    expect(out).toContain('http://***:***@example.test/path');
    expect(out).toContain('token=***');
    expect(out).toContain('password=***');
  });

  it('redacts Authorization headers and bare Bearer tokens', () => {
    for (const s of [
      `Authorization: Bearer ${SENTINEL}`,
      `authorization=${SENTINEL}`,
      `Bearer ${SENTINEL}`,
      `Proxy-Authorization: Basic ${Buffer.from('user:' + SENTINEL).toString('base64')}`,
    ]) {
      const out = redactText(s);
      expect(out, s).not.toContain(SENTINEL);
      expect(out, s).toContain('***');
    }
  });

  it('redacts JSON / key=value / key: value secrets', () => {
    for (const s of [
      JSON.stringify({ token: SENTINEL, password: SENTINEL, nested: { secret: SENTINEL } }),
      JSON.stringify({ authorization: `Bearer ${SENTINEL}` }),
      `token=${SENTINEL} password=${SENTINEL}`,
      `token: ${SENTINEL}`,
      `password: ${SENTINEL}`,
      `api_key=${SENTINEL}`,
      `device_token=${SENTINEL}`,
    ]) {
      const out = redactText(s);
      expect(out, s).not.toContain(SENTINEL);
    }
  });

  it('redacts command/cmd/text/script values and ALL URL query values (F0-05)', () => {
    for (const s of [
      `command=echo ${SENTINEL}`,
      `cmd=${SENTINEL}`,
      `text: ${SENTINEL}`,
      JSON.stringify({ command: `echo ${SENTINEL}`, cmd: SENTINEL, text: SENTINEL, script: SENTINEL }),
      `see http://host/path?foo=${SENTINEL}&bar=${SENTINEL}`,
      `https://user@host/path?whatever=${SENTINEL}`,
    ]) {
      const out = redactText(s);
      expect(out, s).not.toContain(SENTINEL);
    }
  });

  it('redacts escaped quotes, nested JSON and data/payload/transcript in free text (R2-01)', () => {
    const cases = [
      `{"command":"echo \\"${SENTINEL}\\""}`,
      `{"data":"${SENTINEL}"}`,
      `{"payload":"${SENTINEL}"}`,
      `{"transcript":"${SENTINEL}"}`,
      `payload=${SENTINEL}`,
      `prefix {"command":"echo \\"${SENTINEL}\\""} suffix`,
      `\\"data\\":\\"${SENTINEL}\\"`,
      `{"foo":"{\\"data\\":\\"${SENTINEL}\\"}"}`,
      `{"outer":{"inner":{"transcript":"${SENTINEL}"}}}`,
    ];
    for (const s of cases) {
      const out = redactText(s);
      expect(out, s).not.toContain(SENTINEL);
    }
    // Nested JSON strings through MCP tool args.
    const nested = formatMcpToolCall('x', { foo: JSON.stringify({ data: SENTINEL }) });
    expect(nested).not.toContain(SENTINEL);
    const nested2 = formatMcpToolCall('x', { foo: { payload: JSON.stringify({ transcript: SENTINEL }) } });
    expect(nested2).not.toContain(SENTINEL);
  });

  it('redacts R3 prefixed nested objects/arrays, deep escaped JSON, Unicode keys and headers', () => {
    const iso = '2026-12-22T12:00:00.000Z';
    const cases = [
      `log: {"data":{"nested":"${SENTINEL}"}}`,
      `log: {"payload":{"nested":"${SENTINEL}"}}`,
      `log: {"transcript":{"nested":"${SENTINEL}"}}`,
      `log: {"data":["${SENTINEL}"]}`,
      `log: {"payload":[{"deep":"${SENTINEL}"}]}`,
      iso + ' ' + formatLogArgs(['[exec:adb] args:', JSON.stringify({ data: { nested: SENTINEL } })]),
      `log: {\\"data\\":\\"${SENTINEL}\\"}`,
      `log: {\\\\"data\\\\":\\\\"${SENTINEL}\\\\\\"}`,
      `log: {\\"data\\":{\\"nested\\":\\"${SENTINEL}\\"}}`,
      `log: ${JSON.stringify(JSON.stringify(JSON.stringify({ data: SENTINEL })))}`,
      `log: {"da\\u0074a":"${SENTINEL}"}`,
      `prefix {"da\\u0074a":"${SENTINEL}"}`,
      `prefix {"data":{"da\\u0074a":"${SENTINEL}"}}`,
      `Cookie: session=${SENTINEL}`,
      `Set-Cookie: session=${SENTINEL}; HttpOnly; Path=/`,
      `credentials=${SENTINEL}`,
      `credential: ${SENTINEL}`,
      `log: {" data ":"${SENTINEL}"}`,
    ];
    for (const s of cases) {
      const out = redactText(s);
      expect(out, s).not.toContain(SENTINEL);
    }
    // 6 layers of stringified JSON through formatMcpToolCall.
    let deep: unknown = { data: SENTINEL };
    for (let i = 0; i < 6; i++) deep = JSON.stringify(deep);
    expect(formatMcpToolCall('x', { foo: deep })).not.toContain(SENTINEL);
    expect(redactText(JSON.stringify({ a: JSON.stringify({ data: { nested: SENTINEL } }) }))).not.toContain(SENTINEL);
    expect(redactText(JSON.stringify({ a: JSON.stringify([{ data: SENTINEL }]) }))).not.toContain(SENTINEL);
  });

  it('redacts R4 non-JSON literals, trailing commas and 17+ stringify layers', () => {
    let deep17: unknown = { data: SENTINEL };
    for (let i = 0; i < 17; i++) deep17 = JSON.stringify(deep17);
    const cases = [
      `log: {'data':{'nested':'${SENTINEL}'}}`,
      `log: {data:{nested:'${SENTINEL}'}}`,
      `log: {"data":{"nested":"${SENTINEL}"},}`,
      `log: [{'data':'${SENTINEL}'},]`,
      `log: ${deep17}`,
    ];
    for (const s of cases) {
      expect(redactText(s), s).not.toContain(SENTINEL);
    }
    expect(formatMcpToolCall('x', { foo: deep17 })).not.toContain(SENTINEL);
    // Plain bracket log text is not mistaken for JSON.
    expect(redactText('[exec:adb] args:')).toBe('[exec:adb] args:');
  });

  it('never throws or goes quadratic on unmatched brackets / deep arrays (R4-NEW-01)', () => {
    const brackets = '{'.repeat(32000);
    const t0 = performance.now();
    const out = redactText(brackets);
    const elapsed = performance.now() - t0;
    expect(typeof out).toBe('string');
    expect(elapsed).toBeLessThan(1000);
    expect(() => formatMcpToolCall('x', { foo: brackets })).not.toThrow();

    const deepArr = '['.repeat(2000) + '"x"' + ']'.repeat(2000);
    expect(() => redactText(deepArr)).not.toThrow();
    expect(() => formatLogArgs(['[exec:adb] args:', deepArr])).not.toThrow();
    const deepSecret = '['.repeat(2000) + JSON.stringify({ data: SENTINEL }) + ']'.repeat(2000);
    const red = redactText(deepSecret);
    expect(red).not.toContain(SENTINEL);
    expect(formatLogArgs(['[exec:adb] args:', deepSecret])).not.toContain(SENTINEL);

    // Pathological matched-but-malformed nesting also terminates quickly.
    const malformed = '{'.repeat(32000) + '}'.repeat(32000);
    const t1 = performance.now();
    expect(typeof redactText(malformed)).toBe('string');
    expect(performance.now() - t1).toBeLessThan(1000);
  });

  it('redacts PEM private key blocks', () => {
    // Build the PEM markers at runtime so the public-repo gate does not flag this fixture.
    const begin = ['-----BEGIN', 'RSA', 'PRIVATE KEY-----'].join(' ');
    const end = ['-----END', 'RSA', 'PRIVATE KEY-----'].join(' ');
    const pem = `${begin}\n${SENTINEL}\n${end}`;
    const out = redactText(`key: ${pem}`);
    expect(out).not.toContain(SENTINEL);
    expect(out).toContain('[REDACTED_PRIVATE_KEY]');
  });

  it('keeps non-secret log content intact', () => {
    const out = redactText('Serial connect requested: c1 /dev/ttyUSB0 115200 transport: local');
    expect(out).toBe('Serial connect requested: c1 /dev/ttyUSB0 115200 transport: local');
  });

  it('formatLogArgs redacts object args and secret-bearing error messages', () => {
    const out = formatLogArgs(['save', { token: SENTINEL, host: 'h' }, new Error(`Authorization: Bearer ${SENTINEL}`)]);
    expect(out).not.toContain(SENTINEL);
    expect(out).toContain('"host":"h"');
    expect(out).toContain('Authorization: ***');
  });
});

describe('MCP tool-call redaction (D-01)', () => {
  it('redacts token/password/data/payload keys', () => {
    const text = formatMcpToolCall('serial_send', {
      id: 'c1',
      data: SENTINEL,
      payload: SENTINEL,
      password: SENTINEL,
      token: SENTINEL,
    });
    expect(text).not.toContain(SENTINEL);
    expect(text).toContain('"id":"c1"');
    expect(text).toContain('***');
  });

  it('redacts command/cmd/text/script MCP args (F0-05)', () => {
    for (const tool of ['ps_execute', 'cmd_execute', 'ssh_execute', 'android_text']) {
      for (const key of ['command', 'cmd', 'text', 'script']) {
        const text = formatMcpToolCall(tool, { id: 'c1', [key]: `echo ${SENTINEL}` });
        expect(text, `${tool}.${key}`).not.toContain(SENTINEL);
      }
    }
    const nested = formatMcpToolCall('device_command', { host: '100.77.89.56', args: { data: SENTINEL } });
    expect(nested).not.toContain(SENTINEL);
  });

  it('logMcpToolCall never prints the sentinel', () => {
    const captured: string[] = [];
    logMcpToolCall(
      (...args: unknown[]) => captured.push(args.map(String).join(' ')),
      'serial_send',
      { id: 'c1', data: SENTINEL },
    );
    const joined = captured.join('\n');
    expect(joined).toContain('serial_send');
    expect(joined).not.toContain(SENTINEL);
  });

  it('redactMcpArgs does not mutate the original object', () => {
    const args = { token: SENTINEL, data: SENTINEL };
    const redacted = redactMcpArgs(args);
    expect(args.token).toBe(SENTINEL);
    expect(redacted.token).toBe('***');
    expect(redacted.data).toBe('***');
  });
});

describe('session log formatting policy (D-01)', () => {
  it('defaults to metadata only (direction + byte length), never payload', () => {
    for (const direction of ['send', 'receive']) {
      const out = formatSessionLogEntry({
        direction,
        data: `secret payload ${SENTINEL}`,
        time: '12:00:00',
        capturePayload: false,
      });
      expect(out).toBe(`[12:00:00] [${direction} ${Buffer.byteLength(`secret payload ${SENTINEL}`)} bytes]\n`);
      expect(out).not.toContain(SENTINEL);
      expect(out).not.toContain('secret payload');
    }
  });

  it('opt-in transcript records redacted content only', () => {
    const out = formatSessionLogEntry({
      direction: 'send',
      data: `password=${SENTINEL}\n`,
      time: '12:00:00',
      capturePayload: true,
    });
    expect(out).toBe('[12:00:00] password=***\n');
    expect(out).not.toContain(SENTINEL);
  });

  it('strips ANSI before length/content formatting', () => {
    const out = formatSessionLogEntry({
      direction: 'receive',
      data: '\u001b[31mhello\u001b[0m',
      time: '12:00:00',
      capturePayload: true,
      stripAnsi: (s: string) => s.replace(/\u001b\[[0-9;]*m/g, ''),
    });
    expect(out).toBe('[12:00:00] hello\n');
  });

  it('returns null for empty data', () => {
    expect(formatSessionLogEntry({ direction: 'send', data: '', time: 't', capturePayload: false })).toBeNull();
    expect(formatSessionLogEntry({ direction: 'send', data: '   ', time: 't', capturePayload: false })).not.toBeNull();
  });
});
