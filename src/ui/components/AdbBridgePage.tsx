/**
 * AdbBridgePage - expose the local Windows adb server to a remote Linux host
 * via an SSH reverse tunnel.
 *
 * With the tunnel up, `adb devices` on the Linux box (and Android Studio,
 * which uses the SDK adb) sees the Windows-attached devices directly on
 * localhost:5037 - no adb config changes on either side, profile/device
 * info flows through the shared server.
 */
import React, { useState, useCallback, useEffect } from 'react';
import { useTheme, textColorForBg } from '../themes';
import {
  RefreshCw, Server, Link2, Unlink, Play, Square, Loader, Smartphone,
  Check, AlertTriangle, Network, KeyRound, Users, Hash, Terminal as TerminalIcon,
  Copy,
} from 'lucide-react';
import type { AdbBridgeStatus, AdbBridgeTunnelStatus } from '../types';

const white = (bg: string) => textColorForBg(bg);

export const AdbBridgePage: React.FC = () => {
  const { theme } = useTheme();
  const colors = theme.colors;

  const [status, setStatus] = useState<AdbBridgeStatus | null>(null);
  const [tunnel, setTunnel] = useState<AdbBridgeTunnelStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [startingServer, setStartingServer] = useState(false);

  // Tunnel config form
  const [host, setHost] = useState('');
  const [user, setUser] = useState('');
  const [sshPort, setSshPort] = useState('22');
  const [bindPort, setBindPort] = useState('5037');
  const [keyPath, setKeyPath] = useState('');
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const s = await window.electronAPI.adbBridgeStatus();
      setStatus(s);
    } catch (e: any) {
      setError('获取状态失败: ' + e.message);
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadTunnel = useCallback(async () => {
    try {
      const t = await window.electronAPI.adbBridgeTunnelStatus();
      setTunnel(t);
    } catch (e: any) {
      setError('获取隧道状态失败: ' + e.message);
    }
  }, []);

  useEffect(() => {
    loadStatus();
    loadTunnel();
    const iv = setInterval(() => { loadStatus(); loadTunnel(); }, 5000);
    return () => clearInterval(iv);
  }, [loadStatus, loadTunnel]);

  const handleStartServer = useCallback(async () => {
    setStartingServer(true);
    setError('');
    try {
      const r = await window.electronAPI.adbBridgeStartServer();
      if (!r.ok) setError(r.error || '启动 adb server 失败');
      await loadStatus();
    } catch (e: any) {
      setError(e.message || '启动 adb server 失败');
    } finally {
      setStartingServer(false);
    }
  }, [loadStatus]);

  const handleStart = useCallback(async () => {
    if (!host.trim() || !user.trim()) { setError('Linux 主机地址和用户名必填'); return; }
    setStarting(true);
    setError('');
    try {
      const r = await window.electronAPI.adbBridgeStart({
        host: host.trim(),
        user: user.trim(),
        sshPort,
        bindPort,
        keyPath: keyPath.trim(),
      });
      if (!r.ok) {
        setError(r.error || '隧道建立失败');
      } else {
        setError('');
      }
      await loadTunnel();
    } catch (e: any) {
      setError(e.message || '隧道建立失败');
    } finally {
      setStarting(false);
    }
  }, [host, user, sshPort, bindPort, keyPath, loadTunnel]);

  const handleStop = useCallback(async () => {
    setStopping(true);
    setError('');
    try {
      await window.electronAPI.adbBridgeStop();
      await loadTunnel();
    } catch (e: any) {
      setError(e.message || '停止隧道失败');
    } finally {
      setStopping(false);
    }
  }, [loadTunnel]);

  const copyHint = useCallback(() => {
    const text = [
      '# 在 Linux (106) 上验证 ADB 设备可见性:',
      'adb devices -l',
      '# Android Studio: 直接用 SDK 自带 adb,无需任何配置,设备自动出现在 Device Explorer',
    ].join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => setError('已复制到剪贴板')).catch(() => {});
    }
  }, []);

  const inputStyle: React.CSSProperties = {
    flex: 1, padding: '6px 8px', background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 4,
    color: colors.text, fontSize: 12, minWidth: 0,
  };
  const fieldLabel: React.CSSProperties = { fontSize: 11, color: colors.textSecondary, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 5 };
  const btnStyle: React.CSSProperties = {
    padding: '6px 12px', background: colors.bgTertiary, color: colors.text,
    border: `1px solid ${colors.border}`, borderRadius: 4, cursor: 'pointer', fontSize: 12,
  };

  return (
    <div style={{ display: 'flex', height: '100%', background: colors.bg, color: colors.text, flexDirection: 'column', overflow: 'auto' }}>
      <div style={{ padding: '16px 20px' }}>
        {/* Header */}
        <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Network size={18} style={{ color: colors.primary }} /> ADB Bridge
        </div>
        <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: 16 }}>
          通过 SSH 反向隧道,把 Windows 上的 adb server 暴露给 Linux。Linux 上 <code style={{ background: colors.bgTertiary, padding: '1px 4px', borderRadius: 3 }}>adb devices</code> 和 Android Studio 直接看到本机设备。
        </div>

        {/* Error */}
        {error && (
          <div style={{ padding: '8px 12px', background: colors.bgTertiary, border: `1px solid ${colors.error}`, borderRadius: 4, fontSize: 11, color: colors.error, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={12} style={{ verticalAlign: 'middle' }} /> {error}
          </div>
        )}

        {/* ── Row: local status + linux usage ── */}
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 16 }}>
          {/* Local adb server status */}
          <div style={{ flex: 1, minWidth: 300, background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 8, padding: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Server size={13} style={{ verticalAlign: 'middle' }} /> 本机 adb server
              <button onClick={loadStatus} disabled={loadingStatus} style={{ marginLeft: 'auto', padding: '2px 6px', background: 'none', border: 'none', color: colors.textTertiary, cursor: 'pointer' }}>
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
                <button onClick={handleStartServer} disabled={startingServer} style={{ ...btnStyle, padding: '3px 10px', fontSize: 11 }}>
                  {startingServer ? <Loader size={11} style={{ animation: 'spin 1s linear infinite' }} /> : <Play size={11} style={{ verticalAlign: 'middle' }} />} 启动 server
                </button>
              )}
              {!status?.sshAvailable && (
                <span style={{ fontSize: 11, color: colors.warning }}>未找到 ssh.exe (需安装 Windows OpenSSH 客户端)</span>
              )}
            </div>

            {status?.adbPath && <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 8 }}>adb: {status.adbPath}</div>}

            {/* Device list */}
            {status?.serverRunning && (
              <div style={{ maxHeight: 180, overflow: 'auto' }}>
                {status.devices && status.devices.length > 0 ? (
                  status.devices.map((d) => (
                    <div key={d.serial} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', background: colors.surface, borderRadius: 4, marginBottom: 4, fontSize: 12 }}>
                      <Smartphone size={13} style={{ color: colors.primary, flexShrink: 0 }} />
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

            {/* Windows IPs */}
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
          <div style={{ flex: 1, minWidth: 280, background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 8, padding: 14 }}>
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
                直接打开 Device Explorer / 选择设备即可看到 Windows 上的设备,抓 profile 无障碍。SDK adb 连 localhost:5037 自动路由过来。
              </div>
            </div>
            <button onClick={copyHint} style={{ ...btnStyle, marginTop: 10, fontSize: 11 }}><Copy size={11} style={{ verticalAlign: 'middle' }} /> 复制提示</button>
          </div>
        </div>

        {/* ── SSH Tunnel config ── */}
        <div style={{ background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 8, padding: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Link2 size={13} style={{ verticalAlign: 'middle' }} /> SSH 反向隧道
            {tunnel?.running && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: colors.success, color: white(colors.success), padding: '2px 8px', borderRadius: 10, fontSize: 10 }}>
                <Check size={11} /> 运行中 (pid {tunnel.pid})
              </span>
            )}
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 140, flex: 1 }}>
              <span style={fieldLabel}><Network size={10} /> Linux 主机</span>
              <input type="text" value={host} onChange={e => setHost(e.target.value)} placeholder="192.168.x.x 或 106" style={inputStyle} disabled={tunnel?.running} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', width: 120 }}>
              <span style={fieldLabel}><Users size={10} /> 用户名</span>
              <input type="text" value={user} onChange={e => setUser(e.target.value)} placeholder="gaowei15" style={inputStyle} disabled={tunnel?.running} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', width: 72 }}>
              <span style={fieldLabel}><Hash size={10} /> SSH 端口</span>
              <input type="text" value={sshPort} onChange={e => setSshPort(e.target.value.replace(/\D/g, ''))} placeholder="22" style={inputStyle} disabled={tunnel?.running} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', width: 80 }}>
              <span style={fieldLabel}><Link2 size={10} /> 绑定端口</span>
              <input type="text" value={bindPort} onChange={e => setBindPort(e.target.value.replace(/\D/g, ''))} placeholder="5037" style={inputStyle} disabled={tunnel?.running} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 160, flex: 1.2 }}>
              <span style={fieldLabel}><KeyRound size={10} /> SSH 私钥 (可选)</span>
              <input type="text" value={keyPath} onChange={e => setKeyPath(e.target.value)} placeholder="C:\Users\x\.ssh\id_rsa" style={inputStyle} disabled={tunnel?.running} />
            </div>
            {!tunnel?.running ? (
              <button onClick={handleStart} disabled={starting || !host.trim() || !user.trim()} style={{ padding: '6px 18px', background: colors.success, color: white(colors.success), border: 'none', borderRadius: 4, cursor: starting || !host.trim() || !user.trim() ? 'not-allowed' : 'pointer', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {starting ? <Loader size={12} style={{ animation: 'spin 1s linear infinite' }} /> : <Play size={12} />} 建立隧道
              </button>
            ) : (
              <button onClick={handleStop} disabled={stopping} style={{ padding: '6px 18px', background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.borderHover}`, borderRadius: 4, cursor: stopping ? 'not-allowed' : 'pointer', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {stopping ? <Loader size={12} style={{ animation: 'spin 1s linear infinite' }} /> : <Square size={12} />} 断开隧道
              </button>
            )}
          </div>

          {tunnel?.running && (
            <div style={{ marginTop: 10, padding: '8px 10px', background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 4, fontSize: 11, color: colors.textSecondary, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <span>{tunnel.user}@{tunnel.host}</span>
              <span>ssh -p{tunnel.sshPort}</span>
              <span>Linux 绑定: 127.0.0.1:{tunnel.bindPort}</span>
              {tunnel.linuxPortInUse && <span style={{ color: colors.success }}><Check size={11} style={{ verticalAlign: 'middle' }} /> 端口已在 Linux 监听 (adb 可连)</span>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AdbBridgePage;