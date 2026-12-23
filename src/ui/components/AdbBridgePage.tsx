/**
 * AdbBridgePage — ADB Bridge 隧道详情右内容区
 *
 * 只渲染「选中的隧道」:本机 adb server 状态卡 + 设备列表 + Linux 用法 +
 * SSH 反向隧道表单(名称/主机/用户/端口/私钥)+ 建立/断开 + 保存配置。
 * 隧道配置对象由 App 持有(左栏 AdbBridgeSidebar 列表),运行态每 5s 轮询。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useTheme, textColorForBg } from '../themes';
import {
  Network, Server, AlertTriangle, Check, RefreshCw, Loader, Play, Square,
  Terminal as TerminalIcon, Copy, Link2, Users, Hash, KeyRound, Save,
} from 'lucide-react';
import type { AdbBridgeStatus, AdbBridgeTunnel, AdbBridgeTunnelStatus } from '../types';

interface AdbBridgePageProps {
  tunnel: AdbBridgeTunnel | null;
  onTunnelChange: (t: AdbBridgeTunnel) => void;
  onTunnelSave: (t: AdbBridgeTunnel) => Promise<void>;
  onRunningChange?: (status: AdbBridgeTunnelStatus | null) => void;
}

export const AdbBridgePage: React.FC<AdbBridgePageProps> = ({ tunnel, onTunnelChange, onTunnelSave, onRunningChange }) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const white = (bg: string) => textColorForBg(bg);

  const [status, setStatus] = useState<AdbBridgeStatus | null>(null);
  const [tunnelStatus, setTunnelStatus] = useState<AdbBridgeTunnelStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [startingServer, setStartingServer] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [infoMsg, setInfoMsg] = useState('');
  const [error, setError] = useState('');

  const loadStatus = useCallback(async () => {
    try {
      const r = await window.electronAPI.adbBridgeStatus();
      setStatus(r);
    } catch {
      setError('获取状态失败');
    }
  }, []);

  const loadTunnel = useCallback(async () => {
    try {
      const r = await window.electronAPI.adbBridgeTunnelStatus();
      setTunnelStatus(r);
      onRunningChange?.(r);
    } catch {
      setError('获取隧道状态失败');
    }
  }, [onRunningChange]);

  // 轮询(挂载即查 + 每 5s)
  useEffect(() => {
    loadStatus();
    loadTunnel();
    const iv = setInterval(() => { loadStatus(); loadTunnel(); }, 5000);
    return () => clearInterval(iv);
  }, [loadStatus, loadTunnel]);

  const handleStartServer = async () => {
    setStartingServer(true);
    try {
      const r = await window.electronAPI.adbBridgeStartServer();
      if (!r.ok) setError(r.error || '启动 server 失败');
      await loadStatus();
    } finally {
      setStartingServer(false);
    }
  };

  const handleStart = async () => {
    if (!tunnel) return;
    const host = (tunnel.host || '').trim();
    const user = (tunnel.user || '').trim();
    if (!host || !user) { setError('Linux 主机地址和用户名必填'); return; }
    setError('');
    setStarting(true);
    try {
      const r = await window.electronAPI.adbBridgeStart({
        host, user,
        sshPort: tunnel.sshPort,
        bindPort: tunnel.bindPort,
        keyPath: (tunnel.keyPath || '').trim() || undefined,
      });
      if (!r.ok) { setError(r.error || '建立隧道失败'); return; }
      setInfoMsg('隧道已建立');
      // 建立成功即把当前表单配置落盘(配置即所见)
      await onTunnelSave({ ...tunnel, host, user });
    } finally {
      setStarting(false);
      await loadTunnel();
    }
  };

  const handleStop = async () => {
    setStopping(true);
    try {
      await window.electronAPI.adbBridgeStop();
      setInfoMsg('隧道已断开');
    } finally {
      setStopping(false);
      await loadTunnel();
    }
  };

  const copyHint = async () => {
    try {
      await navigator.clipboard.writeText('adb devices -l\n# Android Studio 直接选设备即可,SDK adb 连 localhost:5037 自动路由');
      setInfoMsg('已复制到剪贴板');
    } catch {
      setError('复制失败');
    }
  };

  const handleSave = async () => {
    if (!tunnel) return;
    setError('');
    await onTunnelSave(tunnel);
    setInfoMsg('配置已保存');
  };

  if (!tunnel) {
    return (
      <div data-testid="adb-bridge-page" className="page-shell" style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'var(--bg, #0E0F12)', color: 'var(--text-tertiary, #7C818C)' }}>
        <Network size={56} style={{ marginBottom: 16, opacity: 0.3 }} />
        <div style={{ fontSize: 16, marginBottom: 8, color: colors.textSecondary }}>选择一个隧道</div>
        <div style={{ fontSize: 12 }}>
          从左侧选择已保存的隧道，或点「新建隧道」创建
        </div>
      </div>
    );
  }

  const fieldLabel: React.CSSProperties = {
    fontSize: 11, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4,
  };
  const inputStyle: React.CSSProperties = {
    width: '100%', padding: '6px 8px', background: 'var(--input, #121418)', color: 'var(--text, #ECEDEF)',
    border: '1px solid var(--input-border, #2A2F39)', borderRadius: 'var(--radius-sm, 6px)', fontSize: 12, outline: 'none',
    boxSizing: 'border-box',
  };
  const btnStyle: React.CSSProperties = {
    padding: '6px 12px', background: 'var(--surface, #17191E)', color: 'var(--text, #ECEDEF)',
    border: '1px solid var(--border, #262A33)', borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer', fontSize: 12,
  };

  return (
    <div data-testid="adb-bridge-page" className="page-shell" style={{ flex: 1, overflow: 'auto', background: 'var(--bg, #0E0F12)', color: 'var(--text, #ECEDEF)' }}>
      <div style={{ padding: '16px 20px' }}>
        {/* Header */}
        <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Network size={18} style={{ color: colors.primary }} /> {tunnel.name || '未命名隧道'}
          {tunnelStatus?.running && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: colors.success, color: white(colors.success), padding: '2px 10px', borderRadius: 10, fontSize: 11 }}>
              <Check size={11} /> 运行中 (pid {tunnelStatus.pid})
            </span>
          )}
        </div>
        <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: 16 }}>
          通过 SSH 反向隧道,把本机 adb server 暴露给 Linux。Linux 上 <code style={{ background: colors.bgTertiary, padding: '1px 4px', borderRadius: 3 }}>adb devices</code> 和 Android Studio 直接看到本机设备。
        </div>

        {/* Error / info */}
        {error && (
          <div style={{ padding: '8px 12px', background: colors.bgTertiary, border: `1px solid ${colors.error}`, borderRadius: 4, fontSize: 11, color: colors.error, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={12} style={{ verticalAlign: 'middle' }} /> {error}
          </div>
        )}
        {infoMsg && (
          <div style={{ padding: '8px 12px', background: colors.bgTertiary, border: `1px solid ${colors.success}`, borderRadius: 4, fontSize: 11, color: colors.success, marginBottom: 12 }}>
            <Check size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />{infoMsg}
          </div>
        )}

        {/* ── Row: local status + linux usage ── */}
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 16 }}>
          {/* Local adb server status */}
          <div className="panel-card" style={{ flex: 1, minWidth: 300, background: 'var(--surface, #17191E)', border: '1px solid var(--border, #262A33)', borderRadius: 'var(--radius-lg, 12px)', padding: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Server size={13} style={{ verticalAlign: 'middle' }} /> 本机 adb server
              <button data-testid="adb-bridge-refresh-status" onClick={loadStatus} disabled={loadingStatus} style={{ marginLeft: 'auto', padding: '2px 6px', background: 'none', border: 'none', color: colors.textTertiary, cursor: 'pointer' }}>
                <RefreshCw size={12} style={loadingStatus ? { animation: 'spin 1s linear infinite' } : undefined} />
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
              <span
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 12,
                  background: status?.serverRunning ? colors.success : colors.bgTertiary,
                  color: status?.serverRunning ? white(colors.success) : colors.textSecondary, fontSize: 11,
                }}
              >
                {status?.serverRunning ? <Check size={12} /> : <AlertTriangle size={12} />}
                {status?.serverRunning ? 'Server 在线' : 'Server 未检测到'}
              </span>
              {status?.serverRunning && !startingServer && (
                <span style={{ fontSize: 11, color: colors.textSecondary }}>
                  {status.devices?.length || 0} 台设备
                </span>
              )}
              {!status?.serverRunning && (
                <button data-testid="adb-bridge-start-server" onClick={handleStartServer} disabled={startingServer} style={{ ...btnStyle, padding: '3px 10px', fontSize: 11 }}>
                  {startingServer ? <Loader size={11} style={{ animation: 'spin 1s linear infinite' }} /> : <Play size={11} style={{ verticalAlign: 'middle' }} />} 启动 server
                </button>
              )}
              {!status?.sshAvailable && (
                <span style={{ fontSize: 11, color: colors.warning }}>
                  {window.electronAPI?.platform === 'darwin'
                    ? '未找到 ssh（macOS 自带 /usr/bin/ssh，请检查 PATH）'
                    : '未找到 ssh（Windows 需安装 OpenSSH 客户端）'}
                </span>
              )}
            </div>

            {status?.adbPath && <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 8 }}>adb: {status.adbPath}</div>}

            {/* Device list */}
            {status?.serverRunning && (
              <div style={{ maxHeight: 180, overflow: 'auto' }}>
                {status.devices && status.devices.length > 0 ? (
                  status.devices.map((d) => (
                    <div key={d.serial} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', background: colors.surface, borderRadius: 4, marginBottom: 4, fontSize: 12 }}>
                      <Server size={13} style={{ color: colors.primary, flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.model || d.serial}</span>
                      <span style={{ fontSize: 11, color: d.state === 'device' ? colors.success : colors.warning }}>{d.state}</span>
                      <code style={{ fontSize: 10, color: colors.textTertiary }}>{d.serial}</code>
                    </div>
                  ))
                ) : (
                  <div style={{ fontSize: 11, color: colors.textTertiary, padding: 8 }}>暂无设备</div>
                )}
              </div>
            )}

            {/* 本机 IPs */}
            {status?.winIps && status.winIps.length > 0 && (
              <div style={{ marginTop: 10, paddingTop: 8, borderTop: `1px solid ${colors.border}` }}>
                <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 4 }}>本机 IP:</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {status.winIps.map((w, i) => (
                    <span key={i} style={{ fontSize: 10, color: colors.primary, background: colors.bgTertiary, padding: '2px 6px', borderRadius: 3 }}>{w.ip} ({w.name})</span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Linux usage hint */}
          <div className="panel-card" style={{ flex: 1, minWidth: 280, background: 'var(--surface, #17191E)', border: '1px solid var(--border, #262A33)', borderRadius: 'var(--radius-lg, 12px)', padding: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
              <TerminalIcon size={13} style={{ verticalAlign: 'middle' }} /> Linux 侧用法
            </div>
            <div style={{ fontSize: 12, lineHeight: 1.8 }}>
              <div style={{ marginBottom: 6 }}>
                <span style={{ color: colors.textSecondary }}>验证设备:</span>
              </div>
              <code style={{ display: 'block', background: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 4, padding: '6px 10px', fontSize: 11 }}>adb devices -l</code>
              <div style={{ margin: '8px 0 4px', color: colors.textSecondary }}>Android Studio:</div>
              <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.5 }}>
                直接打开 Device Explorer / 选择设备即可看到本机设备,抓 profile 无障碍。SDK adb 连 localhost:5037 自动路由过来。
              </div>
            </div>
            <button data-testid="adb-bridge-copy-hint" onClick={copyHint} style={{ ...btnStyle, marginTop: 10, fontSize: 11 }}><Copy size={11} style={{ verticalAlign: 'middle' }} /> 复制提示</button>
          </div>
        </div>

        {/* ── SSH Tunnel config ── */}
        <div style={{ background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 8, padding: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Link2 size={13} style={{ verticalAlign: 'middle' }} /> SSH 反向隧道
            <button data-testid="adb-bridge-save" onClick={handleSave} style={{ ...btnStyle, marginLeft: 'auto', fontSize: 11 }}><Save size={11} style={{ verticalAlign: 'middle' }} /> 保存配置</button>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 130 }}>
              <span style={fieldLabel}><Network size={10} /> 名称</span>
              <input data-testid="adb-bridge-name" type="text" value={tunnel.name} onChange={e => onTunnelChange({ ...tunnel, name: e.target.value })} placeholder="如: 开发机" style={inputStyle} disabled={tunnelStatus?.running} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 140, flex: 1 }}>
              <span style={fieldLabel}><Network size={10} /> Linux 主机</span>
              <input data-testid="adb-bridge-host" type="text" value={tunnel.host} onChange={e => onTunnelChange({ ...tunnel, host: e.target.value })} placeholder="192.168.x.x 或主机名" style={inputStyle} disabled={tunnelStatus?.running} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', width: 120 }}>
              <span style={fieldLabel}><Users size={10} /> 用户名</span>
              <input data-testid="adb-bridge-user" type="text" value={tunnel.user} onChange={e => onTunnelChange({ ...tunnel, user: e.target.value })} placeholder="username" style={inputStyle} disabled={tunnelStatus?.running} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', width: 72 }}>
              <span style={fieldLabel}><Hash size={10} /> SSH 端口</span>
              <input data-testid="adb-bridge-ssh-port" type="text" value={String(tunnel.sshPort ?? '')} onChange={e => onTunnelChange({ ...tunnel, sshPort: e.target.value.replace(/\D/g, '') })} placeholder="22" style={inputStyle} disabled={tunnelStatus?.running} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', width: 80 }}>
              <span style={fieldLabel}><Link2 size={10} /> 绑定端口</span>
              <input data-testid="adb-bridge-bind-port" type="text" value={String(tunnel.bindPort ?? '')} onChange={e => onTunnelChange({ ...tunnel, bindPort: e.target.value.replace(/\D/g, '') })} placeholder="5037" style={inputStyle} disabled={tunnelStatus?.running} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 160, flex: 1.2 }}>
              <span style={fieldLabel}><KeyRound size={10} /> SSH 私钥 (可选)</span>
              <input data-testid="adb-bridge-key-path" type="text" value={tunnel.keyPath || ''} onChange={e => onTunnelChange({ ...tunnel, keyPath: e.target.value })} placeholder="~/.ssh/id_rsa" style={inputStyle} disabled={tunnelStatus?.running} />
            </div>
            {!tunnelStatus?.running ? (
              <button data-testid="adb-bridge-start" onClick={handleStart} disabled={starting || !tunnel.host.trim() || !tunnel.user.trim()} style={{ padding: '6px 18px', background: colors.success, color: white(colors.success), border: 'none', borderRadius: 4, cursor: starting || !tunnel.host.trim() || !tunnel.user.trim() ? 'not-allowed' : 'pointer', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {starting ? <Loader size={12} style={{ animation: 'spin 1s linear infinite' }} /> : <Play size={12} />} 建立隧道
              </button>
            ) : (
              <button data-testid="adb-bridge-stop" onClick={handleStop} disabled={stopping} style={{ padding: '6px 18px', background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.borderHover}`, borderRadius: 4, cursor: stopping ? 'not-allowed' : 'pointer', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {stopping ? <Loader size={12} style={{ animation: 'spin 1s linear infinite' }} /> : <Square size={12} />} 断开隧道
              </button>
            )}
          </div>

          {tunnelStatus?.running && (
            <div style={{ marginTop: 10, padding: '8px 10px', background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 4, fontSize: 11, color: colors.textSecondary, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <span>{tunnelStatus.user}@{tunnelStatus.host}</span>
              <span>ssh -p{tunnelStatus.sshPort}</span>
              <span>Linux 绑定: 127.0.0.1:{tunnelStatus.bindPort}</span>
              {tunnelStatus.linuxPortInUse && <span style={{ color: colors.success }}><Check size={11} style={{ verticalAlign: 'middle' }} /> 端口已在 Linux 监听 (adb 可连)</span>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AdbBridgePage;
