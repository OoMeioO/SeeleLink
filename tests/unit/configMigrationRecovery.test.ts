/**
 * Cross-machine keychain password loss: explicit UI guidance instead of silent failure.
 */
import { describe, it, expect } from 'vitest';
import { describeConnectionError } from '../../src/ui/components/connectionErrorModel';
import { buildInspectorDetailRows } from '../../src/ui/components/inspectorModel';

describe('config migration password recovery UX', () => {
  it('localizes cross-machine keychain decryption failures and guides re-entry', () => {
    const raw = 'connection c1 password unavailable: saved password cannot be decrypted on this machine '
      + '(OS keychain/user/machine-bound or app signature changed); re-enter the password '
      + '(OS keychain decryption failed for connection c1 password: Error while decrypting the ciphertext provided to safeStorage.decryptString.)';
    const d = describeConnectionError('ssh', raw, 'prod');
    expect(d.message).toContain('重新输入密码');
    expect(d.message).toContain('无法解密');
    expect(d.detail).toBe(raw);
  });

  it('shows an explicit invalid-password row in the session inspector', () => {
    const rows = buildInspectorDetailRows({
      session: {
        key: 's-ssh',
        kind: 'ssh',
        connId: 'ssh-1',
        title: 'prod',
        conn: {
          id: 'c1', name: 'prod', type: 'ssh', host: '10.0.0.2', port: '22',
          username: 'deploy', hasPassword: true, passwordUnavailable: true,
        },
      } as any,
    });
    const map = Object.fromEntries(rows.map((r) => [r.label, r.value]));
    expect(map['认证']).toBe('密码已失效，请重新输入');
  });

  it('keeps the normal stored-password label when the keychain blob is usable', () => {
    const rows = buildInspectorDetailRows({
      session: {
        key: 's-ssh',
        kind: 'ssh',
        connId: 'ssh-1',
        title: 'prod',
        conn: { id: 'c1', name: 'prod', type: 'ssh', host: '10.0.0.2', hasPassword: true },
      } as any,
    });
    const map = Object.fromEntries(rows.map((r) => [r.label, r.value]));
    expect(map['认证']).toBe('密码（系统密钥库）');
  });
});
