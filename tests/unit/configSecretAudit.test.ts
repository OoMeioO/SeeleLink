/**
 * Read-only config secret audit (migration preflight).
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { classifySecret, auditConfigDoc, formatReport } = require('../../scripts/check-config-secrets.cjs');

const SENTINEL = 'SENTINEL_AUDIT_SECRET_xyz';

describe('config secret audit script', () => {
  it('classifies formats without retaining values', () => {
    expect(classifySecret(undefined)).toMatchObject({ category: 'missing', portable: true });
    expect(classifySecret('')).toMatchObject({ category: 'empty', portable: true });
    expect(classifySecret('***')).toMatchObject({ category: 'mask-stars', portable: false });
    expect(classifySecret('safe:v1:' + Buffer.from('cipher').toString('base64')))
      .toMatchObject({ category: 'safe:v1-keychain', base64Length: 8, validBase64: true, portable: false });
    const legacy = 'a'.repeat(32) + ':' + 'b'.repeat(32) + ':' + 'deadbeef';
    expect(classifySecret(legacy)).toMatchObject({
      category: 'legacy-machine-aes', ivHexLength: 32, tagHexLength: 32, cipherHexLength: 8, portable: false,
    });
    expect(classifySecret(SENTINEL)).toMatchObject({ category: 'plaintext', portable: false });
    expect(JSON.stringify(classifySecret(SENTINEL))).not.toContain(SENTINEL);
  });

  it('audits all secret field paths and never emits values in report output', () => {
    const legacy = 'a'.repeat(32) + ':' + 'b'.repeat(32) + ':' + 'deadbeef';
    const doc = {
      settings: {
        webBridge: { token: 'safe:v1:' + Buffer.from(SENTINEL).toString('base64') },
        mcpApi: { token: null },
        deviceToken: SENTINEL,
      },
      connections: [
        { id: 'c1', password: legacy, passwordUnavailable: true },
        { id: 'c2', password: '' },
      ],
    };
    const report = auditConfigDoc(doc);
    const paths = report.fields.map((f: any) => f.path);
    expect(paths).toEqual([
      'settings.webBridge.token',
      'settings.mcpApi.token',
      'settings.deviceToken',
      'connections[0].password',
      'connections[1].password',
    ]);
    expect(report.summary.byCategory).toMatchObject({
      'safe:v1-keychain': 1,
      missing: 1,
      plaintext: 1,
      'legacy-machine-aes': 1,
      empty: 1,
    });
    expect(report.fields[3].note).toBe('passwordUnavailable=true');
    expect(report.warnings.join(' ')).toMatch(/safe:v1/);
    expect(report.warnings.join(' ')).toMatch(/legacy machine-AES/);

    const text = formatReport(report, '/tmp/config.yaml');
    expect(text).toContain('connections[0].password: category=legacy-machine-aes');
    expect(text).not.toContain(SENTINEL);
    expect(text).not.toContain(legacy);
    expect(text).not.toContain(Buffer.from(SENTINEL).toString('base64'));
  });
});
