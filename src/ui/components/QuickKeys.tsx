/**
 * QuickKeys — HDMI/TV remote keys + ADB port forward controls for AndroidPage.
 *
 * Two sections:
 *   1. Port Forward — quick forward/reverse rules for the active device
 *      (e.g. forward host:8080 -> device:8080 for a debug server).
 *   2. Remote Keys — one-tap `input keyevent` buttons for the Android TV
 *      /HDMI remote.
 */
import React, { useState, useCallback, useEffect } from 'react';
import { useTheme, textColorForBg } from '../themes';
import {
  ArrowLeftRight, Plus, Trash2, RefreshCw, Terminal as TerminalIcon, Loader, Link2,
} from 'lucide-react';
import { REMOTE_KEYS_DEDUPED } from '../keycodes';
import {
  listForwards, listReverses, addForward, addReverse, removeForward, removeReverse,
  sendKey, wakeDevice, execAdbSafe,
} from './adbUtils';

const white = (bg: string) => textColorForBg(bg);

interface QuickKeysProps {
  deviceId: string;
  execAdb: (args: string[]) => Promise<string>;
  /** Called after any key event so the parent can refresh the screenshot. */
  onKey?: () => void;
  /** v4.3: stack sections vertically for the 240px Android domain panel. */
  compact?: boolean;
}

interface FwdRule { kind: 'forward' | 'reverse'; local: string; remote: string }

export const QuickKeys: React.FC<QuickKeysProps> = ({ deviceId, execAdb, onKey, compact = false }) => {
  const { theme } = useTheme();
  const colors = theme.colors;

  const [rules, setRules] = useState<FwdRule[]>([]);
  const [loadingRules, setLoadingRules] = useState(false);
  const [hostPort, setHostPort] = useState('');
  const [devPort, setDevPort] = useState('');
  const [revDevPort, setRevDevPort] = useState('');
  const [revHostPort, setRevHostPort] = useState('');
  const [ruleError, setRuleError] = useState('');
  const [busy, setBusy] = useState<'fwd' | 'rev' | null>(null);
  const [sending, setSending] = useState(false);

  const refreshRules = useCallback(async () => {
    setLoadingRules(true);
    setRuleError('');
    try {
      const [fwd, rev] = await Promise.all([
        listForwards(execAdb, deviceId).catch(() => [] as Awaited<ReturnType<typeof listForwards>>),
        listReverses(execAdb, deviceId).catch(() => [] as Awaited<ReturnType<typeof listReverses>>),
      ]);
      const items: FwdRule[] = [
        ...fwd.map((f) => ({ kind: 'forward' as const, local: f.local, remote: f.remote })),
        ...rev.map((r) => ({ kind: 'reverse' as const, local: r.remote, remote: r.local })),
      ];
      setRules(items);
    } catch (e: any) {
      setRuleError('获取转发规则失败: ' + e.message);
    } finally {
      setLoadingRules(false);
    }
  }, [execAdb, deviceId]);

  useEffect(() => {
    refreshRules();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId]);

  const handleAddForward = useCallback(async () => {
    if (!hostPort || !devPort) return;
    setBusy('fwd');
    setRuleError('');
    try {
      await addForward(execAdb, deviceId, parseInt(hostPort, 10), parseInt(devPort, 10));
      setHostPort(''); setDevPort('');
      await refreshRules();
    } catch (e: any) {
      setRuleError('添加 forward 失败: ' + e.message);
    } finally {
      setBusy(null);
    }
  }, [execAdb, deviceId, hostPort, devPort, refreshRules]);

  const handleAddReverse = useCallback(async () => {
    if (!revDevPort || !revHostPort) return;
    setBusy('rev');
    setRuleError('');
    try {
      await addReverse(execAdb, deviceId, parseInt(revDevPort, 10), parseInt(revHostPort, 10));
      setRevDevPort(''); setRevHostPort('');
      await refreshRules();
    } catch (e: any) {
      setRuleError('添加 reverse 失败: ' + e.message);
    } finally {
      setBusy(null);
    }
  }, [execAdb, deviceId, revDevPort, revHostPort, refreshRules]);

  const handleRemove = useCallback(async (rule: FwdRule) => {
    setRuleError('');
    try {
      if (rule.kind === 'forward') await removeForward(execAdb, deviceId, rule.local);
      else await removeReverse(execAdb, deviceId, rule.local);
      await refreshRules();
    } catch (e: any) {
      setRuleError('移除转发失败: ' + e.message);
    }
  }, [execAdb, deviceId, refreshRules]);

  const handleKey = useCallback(async (code: number) => {
    setSending(true);
    try {
      await sendKey(execAdb, deviceId, code);
      onKey?.();
    } catch (e: any) {
      setRuleError('按键发送失败: ' + e.message);
    } finally {
      setSending(false);
    }
  }, [execAdb, deviceId, onKey]);

  const handleWake = useCallback(async () => {
    setSending(true);
    try {
      await wakeDevice(execAdb, deviceId);
      onKey?.();
    } catch (e: any) {
      setRuleError('唤醒失败: ' + e.message);
    } finally {
      setSending(false);
    }
  }, [execAdb, deviceId, onKey]);

  const numInput = (v: string, setV: (s: string) => void, testId: string) => (
    <input
      type="text"
      inputMode="numeric"
      data-testid={testId}
      value={v}
      onChange={(e) => setV(e.target.value.replace(/\D/g, ''))}
      placeholder="port"
      style={{
        width: compact ? 48 : 56, padding: '4px 6px', background: colors.surface,
        border: `1px solid ${colors.border}`, borderRadius: 4, color: colors.text, fontSize: 11,
      }}
    />
  );

  return (
    <div style={{ display: 'flex', flexDirection: compact ? 'column' : 'row', gap: compact ? 12 : 20, alignItems: 'flex-start', flexWrap: 'wrap' }}>
      {/* ── Port Forward ── */}
      <div style={{ minWidth: compact ? 0 : 260, width: compact ? '100%' : undefined }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: colors.textSecondary, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
          <ArrowLeftRight size={12} style={{ verticalAlign: 'middle' }} /> 端口转发
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 5, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 10, color: colors.textTertiary }}>转发: 本机</span>
          {numInput(hostPort, setHostPort, 'quickkeys-fwd-host-port')}
          <span style={{ fontSize: 10, color: colors.textTertiary }}>→ 设备</span>
          {numInput(devPort, setDevPort, 'quickkeys-fwd-dev-port')}
          <button
            data-testid="quickkeys-add-forward"
            onClick={handleAddForward}
            disabled={busy !== null || !hostPort || !devPort}
            style={{
              padding: '3px 10px', background: colors.primary, color: white(colors.primary),
              border: 'none', borderRadius: 4, cursor: busy || !hostPort || !devPort ? 'not-allowed' : 'pointer', fontSize: 11,
            }}
          >
            {busy === 'fwd' ? '...' : <><Plus size={11} style={{ verticalAlign: 'middle' }} /> 添加</>}
          </button>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 10, color: colors.textTertiary }}>反向: 设备</span>
          {numInput(revDevPort, setRevDevPort, 'quickkeys-rev-dev-port')}
          <span style={{ fontSize: 10, color: colors.textTertiary }}>→ 本机</span>
          {numInput(revHostPort, setRevHostPort, 'quickkeys-rev-host-port')}
          <button
            data-testid="quickkeys-add-reverse"
            onClick={handleAddReverse}
            disabled={busy !== null || !revDevPort || !revHostPort}
            style={{
              padding: '3px 10px', background: colors.success, color: white(colors.success),
              border: 'none', borderRadius: 4, cursor: busy || !revDevPort || !revHostPort ? 'not-allowed' : 'pointer', fontSize: 11,
            }}
          >
            {busy === 'rev' ? '...' : <><Plus size={11} style={{ verticalAlign: 'middle' }} /> 添加</>}
          </button>
          <button data-testid="quickkeys-refresh-rules" onClick={refreshRules} disabled={loadingRules} title="刷新" style={{ padding: '3px 8px', background: 'none', border: 'none', color: colors.textTertiary, cursor: 'pointer' }}>
            <RefreshCw size={11} style={loadingRules ? { animation: 'spin 1s linear infinite' } : undefined} />
          </button>
        </div>

        {ruleError && <div style={{ fontSize: 10, color: colors.error, marginBottom: 4 }}>{ruleError}</div>}

        {rules.length > 0 && (
          <div style={{ maxHeight: 110, overflow: 'auto' }}>
            {rules.map((r, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px', background: colors.bgTertiary, borderRadius: 3, marginBottom: 3, fontSize: 11 }}>
                <Link2 size={11} style={{ color: r.kind === 'forward' ? colors.primary : colors.success, flexShrink: 0 }} />
                <span style={{ color: colors.textSecondary, flexShrink: 0 }}>{r.kind === 'forward' ? '本机' : '设备'}</span>
                <code style={{ flex: 1, color: colors.text }}>{r.local}</code>
                <span style={{ color: colors.textTertiary }}>→ {r.remote}</span>
                <button data-testid={`quickkeys-remove-rule-${i}`} onClick={() => handleRemove(r)} title="移除" aria-label={`移除转发规则 ${r.local}`} style={{ padding: 0, border: 'none', background: 'none', color: colors.textTertiary, cursor: 'pointer', flexShrink: 0 }}>
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        {rules.length === 0 && !loadingRules && (
          <div style={{ fontSize: 10, color: colors.textTertiary }}>暂无转发规则</div>
        )}
      </div>

      {/* ── Remote Keys ── */}
      <div style={{ flex: 1, minWidth: compact ? 0 : 300, width: compact ? '100%' : undefined }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: colors.textSecondary, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
          <TerminalIcon size={12} style={{ verticalAlign: 'middle' }} /> HDMI 遥控按键
        </div>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
          <button
            data-testid="quickkeys-wake"
            onClick={handleWake}
            disabled={sending}
            style={{
              padding: '4px 10px', background: colors.bgTertiary, color: colors.text,
              border: `1px solid ${colors.borderHover}`, borderRadius: 4, cursor: sending ? 'not-allowed' : 'pointer', fontSize: 11,
            }}
            title="唤醒屏幕"
          >
            {sending ? <Loader size={11} style={{ animation: 'spin 1s linear infinite' }} /> : '唤醒'}
          </button>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {REMOTE_KEYS_DEDUPED.map((k) => (
            <button
              key={k.code + '-' + k.label}
              data-testid={`quickkeys-key-${k.code}`}
              disabled={sending}
              title={k.hint || ('keyevent ' + k.code)}
              onClick={() => handleKey(k.code)}
              style={{
                padding: '5px 10px', background: colors.bgTertiary, color: colors.text,
                border: `1px solid ${colors.border}`, borderRadius: 4, cursor: sending ? 'not-allowed' : 'pointer',
                fontSize: 11, minWidth: 48, textAlign: 'center',
              }}
            >
              {k.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export default QuickKeys;
