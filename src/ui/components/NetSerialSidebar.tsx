/**
 * NetSerialSidebar — App 全局左栏里的 Tailnet 串口设备列表。
 *
 * 只读本机 tailscale status（发现候选）+ 已配对节点；不做网络扫描、不自动连接。
 * 点击已配对节点即用右侧“连接参数”打开/聚焦会话；未配对节点需先配对。
 * 手动添加表单、连接参数与状态日志在右侧 NetSerialPage / NetSerialStatusBar。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useTheme } from '../themes';
import {
  Network, RefreshCw, Loader, Link2, Unlink, Plug, Power, AlertTriangle, Check, WifiOff, Globe,
} from 'lucide-react';
import type { NetSerialPeer, SavedConn, TailnetPeerCandidate } from '../types';
import { useNetSerialStore } from '../store/netSerialStore';
import { reconnectNetSerialSession } from '../netSerialClient';
import {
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
  parseNetSerialPort,
  peerDisplayName,
  peerPort,
  peerPrimaryHost,
} from '../netSerialLogic';

export interface NetSerialSidebarSession {
  key: string;
  connId: string;
  title: string;
  conn: SavedConn | null;
}

interface NetSerialSidebarProps {
  sessions: NetSerialSidebarSession[];
  activeKey: string | null;
  onConnect: (target: { host: string; name?: string; port?: number }) => void;
  onDisconnect: (connId: string) => void;
  onActivate: (key: string) => void;
}

type Tone = 'idle' | 'info' | 'success' | 'warning' | 'error';

export function NetSerialSidebar({ sessions, activeKey, onConnect, onDisconnect, onActivate }: NetSerialSidebarProps) {
  const { theme } = useTheme();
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

  const [busyHost, setBusyHost] = useState('');
  const [actionMsg, setActionMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!configLoaded) void loadConfig();
    if (!discoverLoaded) void runDiscover();
  }, [configLoaded, discoverLoaded, loadConfig, runDiscover]);

  const portRes = parseNetSerialPort(settings.port);
  const port = portRes.ok ? portRes.port : NET_SERIAL_TRANSPORT_DEFAULT_PORTS[settings.transport];
  const portText = portRes.ok ? String(portRes.port) : settings.port;
  const transport = settings.transport;

  const toneColor = (tone: Tone): string => {
    switch (tone) {
      case 'success': return c.success;
      case 'info': return c.primary;
      case 'warning': return c.warning || '#f59e0b';
      case 'error': return c.error;
      default: return c.textTertiary;
    }
  };

  const peers = useMemo<NetSerialPeer[]>(() => (config?.peers || []), [config]);
  const candidates = useMemo<TailnetPeerCandidate[]>(() => (discover?.peers || []), [discover]);
  const discoverDisplay = useMemo(() => describeDiscoverStatus(discover), [discover]);

  const showMsg = (tone: 'ok' | 'err', text: string) => {
    setActionMsg({ tone, text });
    window.setTimeout(() => {
      setActionMsg(cur => (cur && cur.text === text ? null : cur));
    }, 5000);
  };

  const handlePairCandidate = async (cand: TailnetPeerCandidate) => {
    const host = candidatePrimaryHost(cand);
    if (!host) {
      showMsg('err', '该节点没有可用的 tailnet 地址。');
      return;
    }
    setBusyHost(host);
    try {
      const r = await pairTarget({ host, port: settings.port, name: cand.hostname || cand.dnsName || host });
      if (r.ok) showMsg('ok', `已配对：${candidateDisplayName(cand)}（${formatNetSerialEndpoint(host, portText)}）`);
      else showMsg('err', r.error || '配对失败');
    } finally {
      setBusyHost('');
    }
  };

  const handleUnpair = async (peer: NetSerialPeer) => {
    const host = peerPrimaryHost(peer);
    if (!host) return;
    setBusyHost(host);
    try {
      const r = await unpairTarget(host);
      if (r.ok) showMsg('ok', `已取消配对：${peerDisplayName(peer)}`);
      else showMsg('err', r.error || '取消配对失败');
    } finally {
      setBusyHost('');
    }
  };

  const labelStyle: React.CSSProperties = {
    padding: '6px 12px 4px',
    fontSize: 10,
    color: c.textTertiary,
    letterSpacing: '0.5px',
    textTransform: 'uppercase',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
  };
  const sectionStyle: React.CSSProperties = {
    borderBottom: `1px solid ${c.border}`,
    paddingBottom: 6,
  };
  const smallBtn: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    padding: '2px 6px',
    fontSize: 10,
    borderRadius: 4,
    border: `1px solid ${c.border}`,
    background: c.bgTertiary,
    color: c.text,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {/* header */}
      <div
        style={{
          height: 36,
          flexShrink: 0,
          padding: '0 12px',
          borderBottom: `1px solid ${c.border}`,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        <Network size={13} color={c.primary} />
        <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, textTransform: 'uppercase', color: c.textSecondary }}>
          Tailnet 串口
        </span>
        <span style={{ fontSize: 10, color: c.textTertiary }}>{peers.length}</span>
        <button
          type="button"
          data-testid="netserial-sidebar-refresh"
          onClick={() => { void runDiscover(); }}
          disabled={discovering}
          title="刷新发现：只读本机 tailscale status，不扫描网络、不自动连接"
          style={{
            marginLeft: 'auto',
            background: 'none',
            border: 'none',
            color: discovering ? c.textTertiary : c.textSecondary,
            cursor: discovering ? 'default' : 'pointer',
            padding: 2,
            display: 'inline-flex',
          }}
        >
          {discovering
            ? <Loader size={12} style={{ animation: 'spin 1s linear infinite' }} />
            : <RefreshCw size={12} />}
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {actionMsg && (
          <div
            data-testid="netserial-sidebar-action-msg"
            style={{
              margin: '6px 8px',
              padding: '5px 8px',
              borderRadius: 5,
              fontSize: 11,
              lineHeight: 1.5,
              border: `1px solid ${(actionMsg.tone === 'ok' ? c.success : c.error) + '55'}`,
              background: (actionMsg.tone === 'ok' ? c.success : c.error) + '18',
              color: c.text,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 5,
            }}
          >
            {actionMsg.tone === 'ok' ? <Check size={12} style={{ flexShrink: 0, marginTop: 2, color: c.success }} /> : <AlertTriangle size={12} style={{ flexShrink: 0, marginTop: 2, color: c.error }} />}
            <span style={{ flex: 1, wordBreak: 'break-word' }}>{actionMsg.text}</span>
          </div>
        )}

        {configError && (
          <div className="callout callout--error" style={{ margin: '6px 8px', alignItems: 'flex-start' }}>
            <AlertTriangle size={12} style={{ color: 'var(--error, #E5646A)', marginTop: 2, flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text, #ECEDEF)' }}>读取配对配置失败</div>
              <details style={{ marginTop: 2 }}>
                <summary style={{ cursor: 'pointer', fontSize: 10, color: 'var(--text-secondary, #A6AAB3)' }}>查看详情</summary>
                <div style={{ marginTop: 3, fontSize: 10, color: 'var(--text-secondary, #A6AAB3)', lineHeight: 1.5, wordBreak: 'break-word' }}>
                  {configError}
                </div>
              </details>
            </div>
          </div>
        )}

        {/* paired peers */}
        <div style={sectionStyle}>
          <div style={labelStyle}>
            <Link2 size={11} /> 已配对 ({peers.length})
          </div>
          {!configLoaded && !config && (
            <div style={{ padding: '4px 14px 6px', fontSize: 11, color: c.textTertiary }}>正在读取配对配置…</div>
          )}
          {configLoaded && peers.length === 0 && (
            <div style={{ padding: '4px 14px 8px', fontSize: 11, color: c.textTertiary, lineHeight: 1.6 }}>
              尚未配对节点。可在右侧“手动添加”输入 MagicDNS/IP，或从下方发现候选配对。
            </div>
          )}
          {peers.map((peer, idx) => {
            const host = peerPrimaryHost(peer);
            const name = peerDisplayName(peer);
            const pPort = peerPort(peer, port);
            const session = findSessionForPeer(sessions, peer, pPort, transport);
            const status = session ? statuses[session.connId] : null;
            const stateDisplay = describeNetSerialState(status?.state || 'idle');
            const isActive = !!session && session.key === activeKey;
            const busy = busyHost === host;
            const address = formatNetSerialEndpoint(host, pPort);
            const errText = status?.lastError ? describeNetSerialError(status.lastError, tokens[session?.connId || ''] ? [tokens[session!.connId]] : []) : '';
            return (
              <div
                key={`${host || 'peer'}-${idx}`}
                style={{
                  margin: '2px 8px',
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: `1px solid ${isActive ? c.primary + '55' : 'transparent'}`,
                  background: isActive ? c.bgSelected : 'transparent',
                }}
              >
                <div
                  onClick={() => {
                    if (session) onActivate(session.key);
                    else onConnect({ host, name, port: pPort });
                  }}
                  data-testid={`netserial-peer-${host}`}
                  title={`${name} · ${address}`}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      flexShrink: 0,
                      background: toneColor(stateDisplay.tone),
                      boxShadow: stateDisplay.tone === 'success' ? `0 0 6px ${c.success}aa` : 'none',
                    }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, color: c.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {name}
                    </div>
                    <div style={{ fontSize: 10, color: c.textTertiary, fontFamily: 'Consolas, monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {address}
                    </div>
                  </div>
                  <span style={{ fontSize: 9, color: toneColor(stateDisplay.tone), flexShrink: 0 }}>
                    {stateDisplay.label}
                  </span>
                </div>
                {errText && (
                  <div style={{ marginTop: 3, fontSize: 10, color: c.error, lineHeight: 1.4, wordBreak: 'break-word' }}>
                    {errText}
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                  <span style={{ fontSize: 9, color: c.textTertiary, padding: '1px 4px', borderRadius: 3, background: c.bgTertiary }}>
                    {NET_SERIAL_TRANSPORT_LABELS[transport]}
                  </span>
                  <div style={{ flex: 1 }} />
                  {session && (status?.state === 'ready' || status?.state === 'connecting' || status?.state === 'reconnecting') ? (
                    <button
                      type="button"
                      data-testid={`netserial-peer-disconnect-${host}`}
                      onClick={(e) => { e.stopPropagation(); onDisconnect(session.connId); }}
                      title="断开连接（不关闭标签）"
                      style={{ ...smallBtn, color: c.warning || '#f59e0b' }}
                    >
                      <Power size={10} /> 断开
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`netserial-peer-connect-${host}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (session) {
                          onActivate(session.key);
                          void reconnectNetSerialSession(session.connId, session.conn);
                        } else {
                          onConnect({ host, name, port: pPort });
                        }
                      }}
                      title={session ? '用当前参数重新连接' : '打开串口终端并连接'}
                      style={{ ...smallBtn, color: c.primary }}
                    >
                      <Plug size={10} /> 连接
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid={`netserial-peer-unpair-${host}`}
                    disabled={busy}
                    onClick={(e) => { e.stopPropagation(); void handleUnpair(peer); }}
                    title="取消配对"
                    style={{ ...smallBtn, color: c.textSecondary, opacity: busy ? 0.5 : 1 }}
                  >
                    {busy ? <Loader size={10} /> : <Unlink size={10} />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* discovered peers */}
        <div style={sectionStyle}>
          <div style={labelStyle}>
            <Globe size={11} /> 发现 ({candidates.length})
          </div>
          <div style={{ padding: '0 14px 6px', fontSize: 10, lineHeight: 1.55, color: c.textTertiary }}>
            <span style={{ color: discoverDisplay.tone === 'warn' ? (c.warning || '#f59e0b') : discoverDisplay.tone === 'ok' ? c.success : c.textTertiary }}>
              {discoverDisplay.title}
            </span>
            <div>{discoverDisplay.detail}</div>
            {discoverError && <div style={{ color: c.error }}>{discoverError}</div>}
          </div>
          {discovering && candidates.length === 0 && (
            <div style={{ padding: '2px 14px 6px', fontSize: 11, color: c.textTertiary }}>正在读取 tailscale status…</div>
          )}
          {!discovering && candidates.length === 0 && discoverLoaded && discover?.ok && (
            <div style={{ padding: '2px 14px 6px', fontSize: 11, color: c.textTertiary }}>
              未列出 tailnet 节点；可手动输入 MagicDNS 或 100.x 地址。
            </div>
          )}
          {candidates.map((cand) => {
            const host = candidatePrimaryHost(cand);
            const name = candidateDisplayName(cand);
            const paired = isCandidatePaired(peers, cand);
            const busy = busyHost === host;
            return (
              <div
                key={cand.id || host || name}
                style={{
                  margin: '2px 8px',
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: `1px solid ${c.border}`,
                  background: c.bgTertiary,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      flexShrink: 0,
                      background: cand.online ? c.success : c.textTertiary,
                    }}
                  />
                  <span style={{ fontSize: 12, color: c.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={name}>
                    {name}
                  </span>
                  {!cand.online && (
                    <span title="Tailscale 报告该节点离线" style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 9, color: c.textTertiary }}>
                      <WifiOff size={10} /> 离线
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 10, color: c.textTertiary, fontFamily: 'Consolas, monospace', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={cand.hosts?.join(', ')}>
                  {cand.dnsName || host}{cand.dnsName && cand.ips?.[0] ? ` · ${cand.ips[0]}` : ''}
                </div>
                {(cand.os || (cand.tags && cand.tags.length > 0)) && (
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 3 }}>
                    {cand.os && <span style={{ fontSize: 9, color: c.textSecondary, padding: '1px 4px', borderRadius: 3, background: c.bg }}>{cand.os}</span>}
                    {(cand.tags || []).slice(0, 3).map(tag => (
                      <span key={tag} style={{ fontSize: 9, color: c.primary, padding: '1px 4px', borderRadius: 3, background: c.primary + '18' }}>{tag}</span>
                    ))}
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                  <div style={{ flex: 1 }} />
                  {paired ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10, color: c.success }}>
                      <Check size={10} /> 已配对
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid={`netserial-candidate-pair-${host}`}
                      disabled={busy || !host}
                      onClick={(e) => { e.stopPropagation(); void handlePairCandidate(cand); }}
                      title={`配对 ${host}（端口 ${portText}）`}
                      style={{ ...smallBtn, color: c.primary, opacity: busy || !host ? 0.5 : 1 }}
                    >
                      {busy ? <Loader size={10} /> : <Link2 size={10} />} 配对
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ padding: '8px 14px', fontSize: 10, lineHeight: 1.6, color: c.textTertiary }}>
          右侧可手动添加节点、调整连接参数（传输/端口/波特率/重连/Token）并查看状态与日志。
          {config && config.requirePaired === false && (
            <div style={{ color: c.warning || '#f59e0b', marginTop: 4 }}>
              当前配置 requirePaired=false；界面仍只允许连接已配对节点。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
