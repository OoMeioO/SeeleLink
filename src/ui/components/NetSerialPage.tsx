/**
 * NetSerialPage — Tailnet 串口页主内容（无活动会话时的管理视图）。
 *
 * 展示已配对/已发现设备、手动添加（host/MagicDNS/IP + 端口 1–65535 + 名称）、
 * 配对/取消配对、连接参数（传输、端口、波特率预设 + 8N1、重连开关、Agent 设备路径、
 * TLS、内存 Token）。连接后的终端复用 TerminalPanel/xterm，状态/日志在
 * NetSerialStatusBar。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useTheme } from '../themes';
import {
  Network, RefreshCw, Loader, Link2, Unlink, Plug, Power, AlertTriangle, Check,
  Plus, Trash2, Lock, WifiOff, ShieldCheck, TerminalSquare,
} from 'lucide-react';
import type { NetSerialPeer, TailnetPeerCandidate } from '../types';
import { useNetSerialStore } from '../store/netSerialStore';
import { reconnectNetSerialSession } from '../netSerialClient';
import type { NetSerialSidebarSession } from './NetSerialSidebar';
import {
  DEFAULT_NET_SERIAL_BAUD,
  NET_SERIAL_BAUD_PRESETS,
  NET_SERIAL_RECONNECT_NOTE,
  NET_SERIAL_TRANSPORT_DEFAULT_PORTS,
  NET_SERIAL_TRANSPORT_LABELS,
  candidateDisplayName,
  candidatePrimaryHost,
  describeDiscoverStatus,
  describeNetSerialError,
  describeNetSerialState,
  findSessionForPeer,
  formatNetSerialEndpoint,
  isCandidatePaired,
  parseNetSerialBaud,
  parseNetSerialPort,
  peerDisplayName,
  peerPort,
  peerPrimaryHost,
  validateNetSerialTarget,
  validateRemoteDevicePath,
  validateNetSerialToken,
  type NetSerialTransport,
} from '../netSerialLogic';

interface NetSerialPageProps {
  sessions: NetSerialSidebarSession[];
  activeKey: string | null;
  /** True while the page is actually shown (keep-alive container stays mounted). */
  visible?: boolean;
  onConnect: (target: { host: string; name?: string; port?: number }) => void;
  onDisconnect: (connId: string) => void;
  onActivate: (key: string) => void;
}

type Tone = 'idle' | 'info' | 'success' | 'warning' | 'error';

/** Structured error callout (§6.2): 2px error line + one-line summary + 查看详情 (raw message). */
function NetSerialErrorCallout({ title, detail }: { title: string; detail?: string }) {
  return (
    <div
      className="callout callout--error"
      data-testid="net-serial-error-callout"
      role="alert"
      style={{ alignItems: 'flex-start' }}
    >
      <AlertTriangle size={14} style={{ color: 'var(--error, #E5646A)', marginTop: 2, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text, #ECEDEF)' }}>{title}</div>
        {detail && (
          <details style={{ marginTop: 2 }}>
            <summary style={{ cursor: 'pointer', fontSize: 11, color: 'var(--text-secondary, #A6AAB3)' }}>查看详情</summary>
            <div style={{ marginTop: 4, fontSize: 11, color: 'var(--text-secondary, #A6AAB3)', lineHeight: 1.5, wordBreak: 'break-word' }}>
              {detail}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

export function NetSerialPage({ sessions, activeKey, visible = true, onConnect, onDisconnect, onActivate }: NetSerialPageProps) {
  const { theme, styles } = useTheme();
  const c = theme.colors;

  const config = useNetSerialStore(s => s.config);
  const configLoaded = useNetSerialStore(s => s.configLoaded);
  const configError = useNetSerialStore(s => s.configError);
  const discover = useNetSerialStore(s => s.discover);
  const discoverLoaded = useNetSerialStore(s => s.discoverLoaded);
  const discovering = useNetSerialStore(s => s.discovering);
  const discoverError = useNetSerialStore(s => s.discoverError);
  const settings = useNetSerialStore(s => s.settings);
  const statuses = useNetSerialStore(s => s.statuses);
  const tokens = useNetSerialStore(s => s.tokens);
  const loadConfig = useNetSerialStore(s => s.loadConfig);
  const runDiscover = useNetSerialStore(s => s.runDiscover);
  const pairTarget = useNetSerialStore(s => s.pairTarget);
  const unpairTarget = useNetSerialStore(s => s.unpairTarget);
  const setSettings = useNetSerialStore(s => s.setSettings);

  const [manualName, setManualName] = useState('');
  const [manualHost, setManualHost] = useState('');
  const [manualPort, setManualPort] = useState(() => useNetSerialStore.getState().settings.port);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<{ field?: 'host' | 'port' | 'name'; error: string } | null>(null);
  const [pageMsg, setPageMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState('');

  useEffect(() => {
    if (!visible) return;
    if (!configLoaded) void loadConfig();
    if (!discoverLoaded) void runDiscover();
  }, [visible, configLoaded, discoverLoaded, loadConfig, runDiscover]);

  const peers = useMemo<NetSerialPeer[]>(() => (config?.peers || []), [config]);
  const candidates = useMemo<TailnetPeerCandidate[]>(() => (discover?.peers || []), [discover]);
  const discoverDisplay = useMemo(() => describeDiscoverStatus(discover), [discover]);

  const transport: NetSerialTransport = settings.transport === 'tcp' ? 'tcp' : 'agent';
  const portRes = parseNetSerialPort(settings.port);
  const activePort = portRes.ok ? portRes.port : NET_SERIAL_TRANSPORT_DEFAULT_PORTS[transport];
  const portText = portRes.ok ? String(portRes.port) : settings.port;
  const baudRes = parseNetSerialBaud(settings.baudRate || DEFAULT_NET_SERIAL_BAUD);
  const deviceRes = validateRemoteDevicePath(settings.device || '');
  const tokenRes = validateNetSerialToken(settings.token || '');

  const toneColor = (tone: Tone): string => {
    switch (tone) {
      case 'success': return c.success;
      case 'info': return c.primary;
      case 'warning': return c.warning || '#f59e0b';
      case 'error': return c.error;
      default: return c.textTertiary;
    }
  };

  const flash = (tone: 'ok' | 'err', text: string) => {
    setPageMsg({ tone, text });
    window.setTimeout(() => {
      setPageMsg(cur => (cur && cur.text === text ? null : cur));
    }, 6000);
  };

  const handleManualAdd = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const checked = validateNetSerialTarget({ host: manualHost, port: manualPort, name: manualName });
    if (!checked.ok) {
      setManualError({ field: checked.field, error: checked.error || '输入无效' });
      return;
    }
    setManualError(null);
    setManualBusy(true);
    try {
      const r = await pairTarget({ host: checked.host || '', port: checked.port, name: checked.name });
      if (r.ok) {
        flash('ok', `已配对：${checked.name ? checked.name + ' · ' : ''}${formatNetSerialEndpoint(checked.host || '', checked.port || '')}（连接端口已设为 ${checked.port}）`);
        setManualHost('');
        setManualName('');
      } else {
        setManualError({ error: r.error || '配对失败' });
      }
    } finally {
      setManualBusy(false);
    }
  };

  const handleUnpair = async (peer: NetSerialPeer) => {
    const host = peerPrimaryHost(peer);
    if (!host) return;
    setBusyKey('unpair:' + host);
    try {
      const r = await unpairTarget(host);
      if (r.ok) flash('ok', `已取消配对：${peerDisplayName(peer)}`);
      else flash('err', r.error || '取消配对失败');
    } finally {
      setBusyKey('');
    }
  };

  const handlePairCandidate = async (cand: TailnetPeerCandidate) => {
    const host = candidatePrimaryHost(cand);
    if (!host) {
      flash('err', '该节点没有可用的 tailnet 地址。');
      return;
    }
    setBusyKey('pair:' + host);
    try {
      const r = await pairTarget({ host, port: settings.port, name: cand.hostname || cand.dnsName || host });
      if (r.ok) flash('ok', `已配对：${candidateDisplayName(cand)}（${formatNetSerialEndpoint(host, portText)}）`);
      else flash('err', r.error || '配对失败');
    } finally {
      setBusyKey('');
    }
  };

  const card: React.CSSProperties = {
    border: '1px solid var(--border, #262A33)',
    borderRadius: 'var(--radius-lg, 12px)',
    background: 'var(--surface, #17191E)',
    padding: 16,
    boxShadow: 'var(--shadow-xs)',
  };
  const sectionTitle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 12,
    fontWeight: 600,
    color: c.textSecondary,
    marginBottom: 8,
    letterSpacing: '0.3px',
  };
  const chip = (text: string, color?: string): React.ReactNode => (
    <span
      key={text}
      style={{
        fontSize: 10,
        padding: '1px 6px',
        borderRadius: 999,
        border: `1px solid ${(color || c.border)}55`,
        color: color || c.textSecondary,
        background: (color || c.textSecondary) + '12',
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </span>
  );
  const smallBtn: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 28,
    padding: '0 9px',
    boxSizing: 'border-box',
    fontSize: 11,
    borderRadius: 5,
    border: `1px solid ${c.border}`,
    background: c.bgTertiary,
    color: c.text,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
  const fieldLabel: React.CSSProperties = {
    fontSize: 11,
    color: c.textSecondary,
    marginBottom: 4,
    display: 'flex',
    alignItems: 'center',
    gap: 5,
  };
  const hintText: React.CSSProperties = { fontSize: 10, color: c.textTertiary, marginTop: 3, lineHeight: 1.5 };
  const errorText: React.CSSProperties = { fontSize: 11, color: c.error, marginTop: 4, lineHeight: 1.5 };

  return (
    <div data-testid="netserial-page" className="page-shell" style={{ flex: 1, minHeight: 0, overflow: 'auto', background: 'var(--bg, #0E0F12)', color: 'var(--text, #ECEDEF)', padding: '20px 24px' }}>
      <div style={{ maxWidth: 920, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <div
            style={{
              width: 36, height: 36, borderRadius: 'var(--radius-lg, 12px)', flexShrink: 0,
              background: 'var(--primary-subtle, #7FA8FF1F)', border: '1px solid var(--primary-border, #7FA8FF55)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}
          >
            <Network size={18} style={{ color: 'var(--primary, #7FA8FF)' }} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 20, fontWeight: 600, color: 'var(--text, #ECEDEF)', lineHeight: 1.25 }}>Tailnet 串口</div>
            <div style={{ fontSize: 11, color: c.textTertiary, lineHeight: 1.6, marginTop: 2 }}>
              通过 Tailscale tailnet（WireGuard + ACL）接入远端串口。仅允许已配对的 tailnet 节点
              （100.64.0.0/10 或 MagicDNS *.ts.net）；不做网络扫描、不自动连接；串口固定 8N1。
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="netserial-refresh-discover"
              onClick={() => { void runDiscover(); }}
              disabled={discovering}
              style={{ ...smallBtn, opacity: discovering ? 0.6 : 1 }}
              title="只读本机 tailscale status 刷新候选节点"
            >
              {discovering ? <Loader size={12} style={{ animation: 'spin 1s linear infinite' }} /> : <RefreshCw size={12} />}
              刷新发现
            </button>
          </div>
        </div>

        {pageMsg && (
          <div
            data-testid="netserial-page-msg"
            style={{
              padding: '8px 10px',
              borderRadius: 6,
              fontSize: 12,
              border: `1px solid ${(pageMsg.tone === 'ok' ? c.success : c.error) + '55'}`,
              background: (pageMsg.tone === 'ok' ? c.success : c.error) + '14',
              color: c.text,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 6,
            }}
          >
            {pageMsg.tone === 'ok' ? <Check size={13} style={{ marginTop: 2, color: c.success, flexShrink: 0 }} /> : <AlertTriangle size={13} style={{ marginTop: 2, color: c.error, flexShrink: 0 }} />}
            <span style={{ flex: 1, wordBreak: 'break-word' }}>{pageMsg.text}</span>
          </div>
        )}
        {configError && (
          <NetSerialErrorCallout title="读取配对配置失败" detail={configError} />
        )}

        {/* discovery status */}
        <div style={card}>
          <div style={sectionTitle}>
            <ShieldCheck size={13} /> 发现与策略
            <span style={{ marginLeft: 'auto', fontWeight: 400, fontSize: 10, color: c.textTertiary }}>
              来源：{discover?.source || '—'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', marginTop: 5, flexShrink: 0, background: toneColor(discoverDisplay.tone === 'ok' ? 'success' : discoverDisplay.tone === 'warn' ? 'warning' : 'idle') }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, color: c.text }}>{discoverDisplay.title}</div>
              <div style={{ fontSize: 11, color: c.textTertiary, lineHeight: 1.6, marginTop: 2 }}>{discoverDisplay.detail}</div>
              {discoverError && <NetSerialErrorCallout title="发现节点失败" detail={discoverError} />}
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
            {chip(config?.requirePaired === false ? 'requirePaired=false（界面仍仅连接已配对节点）' : 'requirePaired=true（仅已配对节点）', config?.requirePaired === false ? (c.warning || '#f59e0b') : c.success)}
            {chip(`当前传输：${NET_SERIAL_TRANSPORT_LABELS[transport]}`, c.primary)}
            {chip(`端口：${portText || '—'}`)}
            {chip('8N1 固定')}
            {chip('不扫描网络 / 不自动连接')}
          </div>
        </div>

        {/* paired devices */}
        <div style={card}>
          <div style={sectionTitle}>
            <Link2 size={13} /> 已配对设备 ({peers.length})
          </div>
          {!configLoaded && !config && (
            <div style={{ fontSize: 11, color: c.textTertiary }}>正在读取配对配置…</div>
          )}
          {configLoaded && peers.length === 0 && (
            <div style={{ fontSize: 11, color: c.textTertiary, lineHeight: 1.7 }}>
              尚未配对节点。在下方“手动添加”输入 MagicDNS/IP + 端口 + 名称，或从“已发现节点”中配对。
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {peers.map((peer, idx) => {
              const host = peerPrimaryHost(peer);
              const name = peerDisplayName(peer);
              const pPort = peerPort(peer, activePort);
              const session = findSessionForPeer(sessions, peer, pPort, transport);
              const status = session ? statuses[session.connId] : null;
              const stateDisplay = describeNetSerialState(status?.state || 'idle');
              const isActive = !!session && session.key === activeKey;
              const busy = busyKey === 'unpair:' + host;
              const address = formatNetSerialEndpoint(host, pPort);
              const errHint = status?.lastError ? describeNetSerialError(status.lastError, tokens[session?.connId || ''] ? [tokens[session!.connId]] : []) : '';
              return (
                <div
                  key={`${host || 'peer'}-${idx}`}
                  data-testid={`netserial-peer-${host}`}
                  style={{
                    border: `1px solid ${isActive ? c.primary + '66' : c.border}`,
                    borderRadius: 6,
                    background: isActive ? c.bgSelected : c.bg,
                    padding: '9px 10px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ width: 7, height: 7, borderRadius: '50%', background: toneColor(stateDisplay.tone), flexShrink: 0, boxShadow: stateDisplay.tone === 'success' ? `0 0 6px ${c.success}aa` : 'none' }} />
                    <span style={{ fontSize: 13, fontWeight: 600, color: c.text }}>{name}</span>
                    <span style={{ fontSize: 11, color: c.textSecondary, fontFamily: 'Consolas, monospace' }}>{address}</span>
                    <span style={{ fontSize: 10, color: toneColor(stateDisplay.tone), padding: '1px 6px', borderRadius: 999, border: `1px solid ${toneColor(stateDisplay.tone)}55` }}>
                      {stateDisplay.label}
                    </span>
                    <div style={{ flex: 1 }} />
                    {session && (status?.state === 'ready' || status?.state === 'connecting' || status?.state === 'reconnecting') ? (
                      <>
                        <button type="button" data-testid={`netserial-view-${host}`} style={{ ...smallBtn, color: c.primary }} onClick={() => onActivate(session.key)}>
                          <TerminalSquare size={11} /> 查看终端
                        </button>
                        <button type="button" data-testid={`netserial-disconnect-${host}`} style={{ ...smallBtn, color: c.warning || '#f59e0b' }} onClick={() => onDisconnect(session.connId)}>
                          <Power size={11} /> 断开
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        data-testid={`netserial-connect-${host}`}
                        style={{ ...smallBtn, color: c.primary }}
                        onClick={() => {
                          if (session) {
                            onActivate(session.key);
                            void reconnectNetSerialSession(session.connId, session.conn);
                          } else {
                            onConnect({ host, name, port: pPort });
                          }
                        }}
                      >
                        <Plug size={11} /> {session ? '连接 / 查看' : '连接'}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid={`netserial-unpair-${host}`}
                      disabled={busy}
                      style={{ ...smallBtn, color: c.textSecondary, opacity: busy ? 0.5 : 1 }}
                      onClick={() => { void handleUnpair(peer); }}
                      title="取消配对"
                    >
                      {busy ? <Loader size={11} /> : <Unlink size={11} />} 取消配对
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
                    {chip(`传输：${NET_SERIAL_TRANSPORT_LABELS[transport]}`, c.primary)}
                    {chip(`波特率：${baudRes.ok ? baudRes.baudRate : settings.baudRate || '—'} · 8N1`)}
                    {transport === 'agent' && chip(settings.device.trim() ? `远端设备：${settings.device.trim()}` : '远端设备：Agent 首个串口')}
                    {transport === 'agent' && settings.tls && chip('TLS 开启', c.warning || '#f59e0b')}
                    {chip(settings.reconnect ? '自动重连：开' : '自动重连：关', settings.reconnect ? c.success : c.textTertiary)}
                    {peer.dnsName && peer.ip && chip(`解析：${peer.ip}`)}
                    {peer.addresses && peer.addresses.length > 0 && chip(`地址：${peer.addresses.slice(0, 2).join(', ')}`)}
                  </div>
                  {errHint && (
                    <div style={{ ...errorText, display: 'flex', alignItems: 'flex-start', gap: 5 }}>
                      <AlertTriangle size={12} style={{ marginTop: 2, flexShrink: 0 }} />
                      <span style={{ flex: 1 }}>
                        {errHint}
                        {status?.lastError?.code ? `（${status.lastError.code}）` : ''}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* discovered devices */}
        <div style={card}>
          <div style={sectionTitle}>
            <Network size={13} /> 已发现节点 ({candidates.length})
          </div>
          {discoverDisplay.tone !== 'ok' && (
            <div style={{ fontSize: 11, color: c.textTertiary, lineHeight: 1.6, marginBottom: 8 }}>
              {discoverDisplay.detail}
            </div>
          )}
          {candidates.length === 0 ? (
            <div style={{ fontSize: 11, color: c.textTertiary }}>
              {discovering ? '正在读取 tailscale status…' : '暂无候选节点。发现仅读取本机 tailscale status，不扫描网络；可手动添加目标。'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {candidates.map((cand) => {
                const host = candidatePrimaryHost(cand);
                const name = candidateDisplayName(cand);
                const paired = isCandidatePaired(peers, cand);
                const busy = busyKey === 'pair:' + host;
                return (
                  <div key={cand.id || host || name} data-testid={`netserial-candidate-${host}`} style={{ border: `1px solid ${c.border}`, borderRadius: 6, background: c.bg, padding: '8px 10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ width: 7, height: 7, borderRadius: '50%', background: cand.online ? c.success : c.textTertiary, flexShrink: 0 }} />
                      <span style={{ fontSize: 12, fontWeight: 600, color: c.text }}>{name}</span>
                      {!cand.online && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10, color: c.textTertiary }}>
                          <WifiOff size={11} /> 离线
                        </span>
                      )}
                      <span style={{ fontSize: 11, color: c.textSecondary, fontFamily: 'Consolas, monospace' }}>
                        {cand.dnsName || host}
                      </span>
                      <div style={{ flex: 1 }} />
                      {paired ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, color: c.success }}>
                          <Check size={12} /> 已配对
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-testid={`netserial-candidate-pair-${host}`}
                          disabled={busy || !host}
                          onClick={() => { void handlePairCandidate(cand); }}
                          style={{ ...smallBtn, color: c.primary, opacity: busy || !host ? 0.5 : 1 }}
                          title={`配对 ${host}`}
                        >
                          {busy ? <Loader size={11} /> : <Link2 size={11} />} 配对
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
                      {(cand.ips || []).slice(0, 4).map(ip => chip(ip))}
                      {cand.os && chip(cand.os)}
                      {(cand.tags || []).slice(0, 6).map(tag => chip(tag, c.primary))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* manual add */}
        <div style={card}>
          <div style={sectionTitle}>
            <Plus size={13} /> 手动添加并配对
          </div>
          <form onSubmit={handleManualAdd} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 120px auto', gap: 8, alignItems: 'start' }}>
            <div>
              <div style={fieldLabel}>名称（可选）</div>
              <input
                aria-label="节点名称"
                data-testid="netserial-manual-name"
                value={manualName}
                onChange={(e) => { setManualName(e.target.value); if (manualError?.field === 'name') setManualError(null); }}
                placeholder="如 实验室串口主机"
                maxLength={128}
                style={{ ...styles.input, borderColor: manualError?.field === 'name' ? c.error : c.border }}
              />
            </div>
            <div>
              <div style={fieldLabel}>主机（MagicDNS / 100.x IP）</div>
              <input
                aria-label="目标主机"
                data-testid="netserial-manual-host"
                value={manualHost}
                onChange={(e) => { setManualHost(e.target.value); if (manualError?.field === 'host') setManualError(null); }}
                placeholder="host.tailnet.ts.net 或 100.x.y.z"
                spellCheck={false}
                autoComplete="off"
                style={{ ...styles.input, fontFamily: 'Consolas, monospace', borderColor: manualError?.field === 'host' ? c.error : c.border }}
              />
            </div>
            <div>
              <div style={fieldLabel}>端口 (1–65535)</div>
              <input
                aria-label="端口"
                data-testid="netserial-manual-port"
                value={manualPort}
                onChange={(e) => { setManualPort(e.target.value); if (manualError?.field === 'port') setManualError(null); }}
                placeholder="9400"
                inputMode="numeric"
                style={{ ...styles.input, borderColor: manualError?.field === 'port' ? c.error : c.border }}
              />
            </div>
            <div style={{ paddingTop: 19 }}>
              <button
                type="submit"
                data-testid="netserial-manual-submit"
                disabled={manualBusy}
                style={{ ...styles.buttonPrimary, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, height: 28, padding: '0 12px', boxSizing: 'border-box', opacity: manualBusy ? 0.6 : 1, whiteSpace: 'nowrap' }}
              >
                {manualBusy ? <Loader size={12} /> : <Link2 size={12} />} 配对
              </button>
            </div>
          </form>
          {manualError && <div style={errorText}>{manualError.error}</div>}
          <div style={hintText}>
            仅接受 tailnet 目标：100.64.0.0/10 IPv4、tailnet IPv6（fd7a:115c:a1e0::/48）或 MagicDNS *.ts.net；
            拒绝协议前缀/路径/用户信息/空白及回环、局域网、链路本地、云元数据、公网地址。此表单不含任何密钥字段。
          </div>
        </div>

        {/* connection parameters */}
        <div style={card}>
          <div style={sectionTitle}>
            <TerminalSquare size={13} /> 连接参数（8N1 固定）
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, alignItems: 'start' }}>
            <div>
              <div style={fieldLabel}>传输方式</div>
              <select
                aria-label="传输方式"
                data-testid="netserial-transport"
                value={transport}
                onChange={(e) => setSettings({ transport: e.target.value === 'tcp' ? 'tcp' : 'agent' })}
                style={styles.select}
              >
                <option value="agent">Device Agent（HTTP/WS，默认 9400）</option>
                <option value="tcp">原始 TCP（raw TCP / ser2net）</option>
              </select>
            </div>
            <div>
              <div style={fieldLabel}>服务端口 (1–65535)</div>
              <input
                aria-label="服务端口"
                data-testid="netserial-port"
                value={settings.port}
                onChange={(e) => setSettings({ port: e.target.value })}
                inputMode="numeric"
                placeholder={String(NET_SERIAL_TRANSPORT_DEFAULT_PORTS[transport])}
                style={{ ...styles.input, borderColor: portRes.ok ? c.border : c.error }}
              />
              {!portRes.ok && <div style={errorText}>{portRes.error}</div>}
            </div>
            <div>
              <div style={fieldLabel}>波特率（8N1：8 数据位 · 无校验 · 1 停止位）</div>
              <input
                aria-label="波特率"
                data-testid="netserial-baud"
                list="netserial-baud-presets"
                value={settings.baudRate}
                onChange={(e) => setSettings({ baudRate: e.target.value })}
                placeholder={DEFAULT_NET_SERIAL_BAUD}
                inputMode="numeric"
                style={{ ...styles.input, borderColor: baudRes.ok ? c.border : c.error }}
              />
              <datalist id="netserial-baud-presets">
                {NET_SERIAL_BAUD_PRESETS.map(b => <option key={b} value={String(b)} />)}
              </datalist>
              {!baudRes.ok && <div style={errorText}>{baudRes.error}</div>}
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 5 }}>
                {NET_SERIAL_BAUD_PRESETS.map(b => (
                  <button
                    key={b}
                    type="button"
                    data-testid={`netserial-baud-${b}`}
                    onClick={() => setSettings({ baudRate: String(b) })}
                    data-active={String(b) === String(baudRes.ok ? baudRes.baudRate : '') ? 'true' : 'false'}
                    style={{
                      ...smallBtn,
                      padding: '0 8px',
                      fontSize: 11,
                      color: String(b) === String(baudRes.ok ? baudRes.baudRate : '') ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)',
                      borderColor: String(b) === String(baudRes.ok ? baudRes.baudRate : '') ? 'var(--primary-border, #7FA8FF55)' : 'var(--border, #262A33)',
                      background: String(b) === String(baudRes.ok ? baudRes.baudRate : '') ? 'var(--primary-subtle, #7FA8FF1F)' : 'var(--surface, #17191E)',
                    }}
                  >
                    {b}
                  </button>
                ))}
              </div>
            </div>

            {transport === 'agent' && (
              <>
                <div>
                  <div style={fieldLabel}>远端串口设备（可选）</div>
                  <input
                    aria-label="远端串口设备"
                    data-testid="netserial-device"
                    value={settings.device}
                    onChange={(e) => setSettings({ device: e.target.value })}
                    placeholder="/dev/ttyUSB0（留空使用 Agent 报告的首个串口）"
                    spellCheck={false}
                    autoComplete="off"
                    style={{ ...styles.input, fontFamily: 'Consolas, monospace', borderColor: deviceRes.ok ? c.border : c.error }}
                  />
                  {!deviceRes.ok && <div style={errorText}>{deviceRes.error}</div>}
                </div>
                <div>
                  <div style={fieldLabel}><Lock size={11} /> 设备 Token（可选，仅本次会话内存）</div>
                  <input
                    aria-label="设备 Token"
                    data-testid="netserial-token"
                    type="password"
                    value={settings.token}
                    onChange={(e) => setSettings({ token: e.target.value })}
                    placeholder="留空使用系统钥匙串中已保存的设备 Token"
                    autoComplete="off"
                    spellCheck={false}
                    style={{ ...styles.input, borderColor: tokenRes.ok ? c.border : c.error }}
                  />
                  {!tokenRes.ok && <div style={errorText}>{tokenRes.error}</div>}
                  <div style={hintText}>
                    只通过 serialConnect 的 token 安全字段发送；不写入 URL、localStorage、配置或日志。
                    {settings.token && (
                      <button
                        type="button"
                        data-testid="netserial-token-clear"
                        onClick={() => setSettings({ token: '' })}
                        style={{ marginLeft: 6, background: 'none', border: 'none', color: c.primary, cursor: 'pointer', fontSize: 10, padding: 0 }}
                      >
                        清除
                      </button>
                    )}
                  </div>
                </div>
                <div>
                  <div style={fieldLabel}>TLS（Device Agent）</div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: c.text, cursor: 'pointer', padding: '6px 0' }}>
                    <input
                      type="checkbox"
                      data-testid="netserial-tls"
                      checked={settings.tls}
                      onChange={(e) => setSettings({ tls: e.target.checked })}
                    />
                    使用 TLS（wss/https）
                  </label>
                  <div style={hintText}>tailnet 内已有 WireGuard 加密，通常无需开启；仅当桥接端不在 tailnet 或需要独立服务端认证时使用。</div>
                </div>
              </>
            )}
          </div>

          <div style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${c.border}` }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: c.text, cursor: 'pointer' }}>
              <input
                type="checkbox"
                data-testid="netserial-reconnect"
                checked={settings.reconnect}
                onChange={(e) => setSettings({ reconnect: e.target.checked })}
              />
              断线自动重连
            </label>
            <div style={hintText}>{NET_SERIAL_RECONNECT_NOTE}；断开/关闭标签会取消重试。重连状态与下次重试时间会显示在窗格头（PaneHeader）；完整状态与状态日志可在检查器（Inspector）的「会话日志」查看。</div>
          </div>
        </div>

        <div style={{ fontSize: 10, color: c.textTertiary, lineHeight: 1.7, paddingBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <AlertTriangle size={11} /> 提示：连接后可在窗格头查看状态机（idle → connecting → ready → reconnecting → closed/error）与重连控制，在检查器（Inspector）「会话日志」查看错误与状态日志；终端复用现有 xterm 与串口预设条。
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2 }}>
            <Trash2 size={11} /> 取消配对后，若 requirePaired=true，后端会拒绝连接该目标；WebBridge 远程端出于安全考虑不允许配对/发现，请在本机桌面端操作。
          </div>
        </div>
      </div>
    </div>
  );
}
