/**
 * IrBoardRemote — USB 红外小板遥控器(PL2303/CH340 + NEC)
 *
 * 协议(红外小板手册):9600 8N1,5 字节帧
 *   <header> F1 <addrHi> <addrLo> <cmd>,小板回 0xF1(ACK)
 *   通用电视上键 = A1 F1 00 BF 16;新批次红外头 header 用 FA。
 *
 * 内置键表:
 *   - 通用电视(00 BF):标准键值
 *   - 工厂遥控器(00 BF / FC):工厂键
 *   - Android TV(88 77)/ 移动定制(22 DD)/ 投影仪(21 DE)
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme, textColorForBg } from '../themes';
import { useIrLogStore } from '../store/irLogStore';
import {
  ArrowUp, ArrowDown, ArrowLeft, ArrowRight, CircleDot, CornerDownLeft,
  Home, Menu, Settings, Volume1, Volume2, VolumeX, Power, Cable, Loader,
  Send, ChevronDown,
} from 'lucide-react';

interface KeySet {
  up: number; down: number; left: number; right: number; ok: number;
  back: number; home: number; menu: number;
  volup: number; voldown: number; mute: number; power: number;
}

interface ExtraKey { label: string; addr: number; cmd: number }

interface Profile {
  id: string;
  name: string;
  addr: number;
  keys: KeySet;
  extras?: ExtraKey[];
}

const PROFILES: Profile[] = [
  {
    id: 'generic_standard',
    name: '通用电视 (00 BF)',
    addr: 0x00BF,
    keys: { up: 0x16, down: 0x17, left: 0x19, right: 0x18, ok: 0x15, back: 0x48, home: 0x94, menu: 0x14, volup: 0x44, voldown: 0x43, mute: 0x0E, power: 0x0D },
    extras: [
      { label: '浮层', addr: 0x00BF, cmd: 0xDD },
      { label: '直播', addr: 0x00BF, cmd: 0x90 },
      { label: '小聚', addr: 0x00BF, cmd: 0xCE },
      { label: '语音', addr: 0x00BF, cmd: 0xD5 },
    ],
  },
  {
    id: 'factory_remote',
    name: '工厂遥控器 (00 BF / FC)',
    addr: 0x00BF,
    keys: { up: 0x16, down: 0x17, left: 0x19, right: 0x18, ok: 0x15, back: 0x48, home: 0x94, menu: 0x14, volup: 0x44, voldown: 0x43, mute: 0x0E, power: 0x0D },
    extras: [
      { label: '信号源', addr: 0x00BF, cmd: 0x12 },
      { label: '图像', addr: 0x00BF, cmd: 0x10 },
      { label: '宽高比', addr: 0x00BF, cmd: 0x13 },
      { label: '快进', addr: 0x00BF, cmd: 0x4E },
      { label: '暂停', addr: 0x00BF, cmd: 0x5A },
      { label: '退出', addr: 0x00BF, cmd: 0x5C },
      { label: '出厂设置', addr: 0x00FC, cmd: 0x47 },
      { label: '屏检', addr: 0x00FC, cmd: 0x58 },
      { label: '老化', addr: 0x00FC, cmd: 0x15 },
      { label: 'MAC', addr: 0x00FC, cmd: 0x0A },
    ],
  },
  {
    id: 'android_tv_a',
    name: 'Android TV 遥控器 (88 77)',
    addr: 0x8877,
    keys: { up: 0x15, down: 0x16, left: 0x17, right: 0x18, ok: 0x19, back: 0x48, home: 0x47, menu: 0x0F, volup: 0x23, voldown: 0x24, mute: 0x25, power: 0x21 },
  },
  {
    id: 'android_tv_b',
    name: 'Android TV 移动定制 (22 DD)',
    addr: 0x22DD,
    keys: { up: 0xCA, down: 0xD2, left: 0x99, right: 0xC1, ok: 0xCE, back: 0x95, home: 0x88, menu: 0x82, volup: 0x80, voldown: 0x81, mute: 0x9C, power: 0xDC },
  },
  {
    id: 'projector',
    name: '投影仪遥控器 (21 DE)',
    addr: 0x21DE,
    keys: { up: 0x0B, down: 0x0E, left: 0x10, right: 0x11, ok: 0xCE, back: 0x42, home: 0x1A, menu: 0x45, volup: 0x18, voldown: 0x17, mute: 0x43, power: 0xDC },
  },
];

const hex2 = (n: number) => (n & 0xFF).toString(16).toUpperCase().padStart(2, '0');
const hex4 = (n: number) => (n & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');

export const IrBoardRemote: React.FC<{ port: string }> = ({ port }) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const connId = useMemo(() => 'irboard:' + port, [port]);

  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(true);
  const [profileId, setProfileId] = useState(PROFILES[0].id);
  const [headerMode, setHeaderMode] = useState<'A1' | 'FA'>('A1');
  const [status, setStatus] = useState('');
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [addrHex, setAddrHex] = useState('00BF');
  const [cmdHex, setCmdHex] = useState('16');
  const [rawHex, setRawHex] = useState('');
  const mountedRef = useRef(true);

  const profile = PROFILES.find(p => p.id === profileId) || PROFILES[0];
  const header = headerMode === 'FA' ? 0xFA : 0xA1;
  const addLog = useCallback((text: string) => {
    useIrLogStore.getState().add(connId, text);
  }, [connId]);

  const connectBoard = useCallback(async (opts?: { silent?: boolean }): Promise<boolean> => {
    if (!mountedRef.current) return false;
    setConnecting(true);
    try {
      const r = await window.electronAPI?.irBoardConnect?.(connId, port);
      if (!mountedRef.current) return false;
      const ok = !!r?.ok;
      setConnected(ok);
      if (ok) {
        setStatus(`已连接 ${port} · 9600 8N1`);
        if (!opts?.silent) addLog(`已连接 ${port} · 9600 8N1`);
      } else {
        const msg = `连接失败: ${r?.error || '未知错误'}`;
        setStatus(msg);
        addLog(msg);
      }
      return ok;
    } catch (e: any) {
      if (!mountedRef.current) return false;
      setConnected(false);
      const msg = '连接失败: ' + (e?.message || e);
      setStatus(msg);
      addLog(msg);
      return false;
    } finally {
      if (mountedRef.current) setConnecting(false);
    }
  }, [connId, port, addLog]);

  useEffect(() => {
    mountedRef.current = true;
    void connectBoard();
    return () => {
      mountedRef.current = false;
      window.electronAPI?.irBoardDisconnect?.(connId).catch(() => {});
    };
  }, [connId, connectBoard]);

  const notConnectedText = (r?: { code?: string; error?: string }) =>
    (r?.code === 'NOT_CONNECTED' || r?.code === 'PORT_CLOSED' || /not connected/i.test(r?.error || ''))
      ? '未连接（请点「重新连接」）'
      : (r?.error || '未知错误');

  const doSend = useCallback(async (label: string, addr: number, cmd: number) => {
    setStatus(`发送 ${label} (${headerMode} F1 ${hex4(addr)} ${hex2(cmd)})...`);
    const attempt = async () => window.electronAPI?.irBoardSend?.(connId, header, addr, cmd);
    try {
      let r = await attempt();
      if (!r?.ok && (r?.code === 'NOT_CONNECTED' || r?.code === 'PORT_CLOSED' || /not connected/i.test(r?.error || ''))) {
        setConnected(false);
        setStatus('连接已断开，正在重连…');
        if (await connectBoard({ silent: true })) r = await attempt();
      }
      if (r?.ok) {
        const text = `已发送 ${label} · ${r.frame || ''}${r.ack ? ' · ACK' : ' · 无 ACK'}`;
        setStatus(text);
        addLog(text);
      } else {
        if (r?.code === 'NOT_CONNECTED' || r?.code === 'PORT_CLOSED') setConnected(false);
        const text = `发送失败: ${notConnectedText(r)}`;
        setStatus(text);
        addLog(`发送失败 ${label}: ${notConnectedText(r)}`);
      }
    } catch (e: any) {
      setStatus('发送失败: ' + (e?.message || e));
      addLog(`发送失败 ${label}: ${e?.message || e}`);
    }
  }, [connId, header, headerMode, connectBoard, addLog]);

  const sendKey = useCallback(async (key: keyof KeySet, label: string) => {
    if (!connected || sendingKey) return;
    setSendingKey(key);
    try { await doSend(label, profile.addr, profile.keys[key]); } finally { setSendingKey(null); }
  }, [connected, sendingKey, doSend, profile]);

  const sendCustom = useCallback(async () => {
    const a = addrHex.trim().replace(/^0x/i, '');
    const c = cmdHex.trim().replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{1,4}$/.test(a) || !/^[0-9a-fA-F]{1,2}$/.test(c)) {
      setStatus('地址需 1-4 位十六进制，命令需 1-2 位十六进制');
      return;
    }
    await doSend('自定义帧', parseInt(a, 16), parseInt(c, 16));
  }, [addrHex, cmdHex, doSend]);

  const sendRaw = useCallback(async () => {
    if (!rawHex.trim()) return;
    setStatus('发送原始帧...');
    const attempt = async () => window.electronAPI?.irBoardSendRaw?.(connId, rawHex);
    try {
      let r = await attempt();
      if (!r?.ok && (r?.code === 'NOT_CONNECTED' || r?.code === 'PORT_CLOSED' || /not connected/i.test(r?.error || ''))) {
        setConnected(false);
        setStatus('连接已断开，正在重连…');
        if (await connectBoard({ silent: true })) r = await attempt();
      }
      if (r?.ok) {
        const text = `已发送 ${r.bytes} 字节: ${r.hex}`;
        setStatus(text);
        addLog(`原始帧 ${r.hex}`);
      } else {
        if (r?.code === 'NOT_CONNECTED' || r?.code === 'PORT_CLOSED') setConnected(false);
        const text = `发送失败: ${notConnectedText(r)}`;
        setStatus(text);
        addLog(`发送失败 原始帧: ${notConnectedText(r)}`);
      }
    } catch (e: any) {
      setStatus('发送失败: ' + (e?.message || e));
      addLog(`发送失败 原始帧: ${e?.message || e}`);
    }
  }, [rawHex, connId, connectBoard, addLog]);

  const btn = (onClick: () => void, title: string, node: React.ReactNode, opts: { primary?: boolean; danger?: boolean; key?: string } = {}) => {
    const disabled = !connected || (sendingKey !== null && sendingKey !== opts.key);
    return (
      <button
        type="button"
        title={title}
        onClick={onClick}
        disabled={disabled}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
          minHeight: 44, padding: '8px 12px', borderRadius: 8, cursor: disabled ? 'not-allowed' : 'pointer',
          fontSize: 13, opacity: disabled ? 0.45 : 1,
          background: opts.primary ? colors.primary : opts.danger ? colors.error : colors.bgTertiary,
          color: opts.primary ? textColorForBg(colors.primary) : opts.danger ? textColorForBg(colors.error) : colors.text,
          border: `1px solid ${opts.primary || opts.danger ? 'transparent' : colors.border}`,
        }}
      >{node}</button>
    );
  };

  const pad = (key: keyof KeySet, label: string, node: React.ReactNode) => (
    <button
      type="button"
      title={label}
      onClick={() => sendKey(key, label)}
      disabled={!connected || sendingKey !== null}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        width: 56, height: 56, borderRadius: 10, cursor: (!connected || sendingKey) ? 'not-allowed' : 'pointer',
        background: key === 'ok' ? colors.primary : colors.bgTertiary,
        color: key === 'ok' ? textColorForBg(colors.primary) : colors.text,
        border: `1px solid ${key === 'ok' ? 'transparent' : colors.border}`,
        opacity: (!connected || sendingKey) ? 0.45 : 1,
      }}
    >{node}</button>
  );

  const seg = (active: boolean): React.CSSProperties => ({
    padding: '4px 10px', fontSize: 11, cursor: 'pointer', borderRadius: 5,
    background: active ? colors.primary : 'transparent',
    color: active ? textColorForBg(colors.primary) : colors.textSecondary,
    border: 'none',
  });

  return (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', background: colors.bg, color: colors.text }}>
      <div style={{ maxWidth: 760, margin: '0 auto', padding: 20 }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
          <Cable size={18} style={{ color: colors.primary }} />
          <span style={{ fontSize: 15, fontWeight: 600 }}>红外小板 · {port}</span>
          <span style={{
            fontSize: 11, padding: '2px 8px', borderRadius: 10,
            color: connected ? colors.success : (connecting ? colors.warning : colors.error),
            background: (connected ? colors.success : (connecting ? colors.warning : colors.error)) + '18',
            border: `1px solid ${(connected ? colors.success : (connecting ? colors.warning : colors.error))}55`,
          }}>
            {connecting ? '连接中...' : connected ? '已连接' : '未连接'}
          </span>
          {!connected && !connecting && (
            <button
              type="button"
              data-testid="ir-board-reconnect"
              onClick={() => void connectBoard()}
              style={{
                fontSize: 11, padding: '3px 9px', borderRadius: 6, cursor: 'pointer',
                background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`,
              }}
            >重新连接</button>
          )}
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: 11, color: colors.textSecondary }}>首字节</span>
              <div style={{ display: 'flex', background: colors.bgTertiary, border: `1px solid ${colors.border}`, borderRadius: 6, padding: 2 }}>
                <button style={seg(headerMode === 'A1')} onClick={() => setHeaderMode('A1')} title="老批次红外头">A1</button>
                <button style={seg(headerMode === 'FA')} onClick={() => setHeaderMode('FA')} title="新批次红外头(说明书:地址位 A1 不起作用时用 FA)">FA</button>
              </div>
            </div>
            <div style={{ position: 'relative' }}>
              <select
                value={profileId}
                onChange={e => setProfileId(e.target.value)}
                style={{
                  appearance: 'none', padding: '6px 28px 6px 10px', fontSize: 12, borderRadius: 6,
                  background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`, cursor: 'pointer',
                }}
              >
                {PROFILES.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <ChevronDown size={13} style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: colors.textTertiary }} />
            </div>
          </div>
        </div>

        {/* D-pad + function keys */}
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
          <div style={{ background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 12, padding: 18 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '56px 56px 56px', gridTemplateRows: '56px 56px 56px', gap: 8 }}>
              <div />
              {pad('up', '上', <ArrowUp size={22} />)}
              <div />
              {pad('left', '左', <ArrowLeft size={22} />)}
              {pad('ok', '确认', <CircleDot size={22} />)}
              {pad('right', '右', <ArrowRight size={22} />)}
              <div />
              {pad('down', '下', <ArrowDown size={22} />)}
              <div />
            </div>
          </div>

          <div style={{ flex: 1, minWidth: 280, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {btn(() => sendKey('back', '返回'), '返回', <><CornerDownLeft size={16} /> 返回</>)}
              {btn(() => sendKey('home', '主页'), '主页', <><Home size={16} /> 主页</>)}
              {btn(() => sendKey('menu', '菜单'), '菜单', <><Menu size={16} /> 菜单</>)}
              {btn(() => sendKey('menu', '设置'), '设置(菜单)', <><Settings size={16} /> 设置</>)}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
              {btn(() => sendKey('voldown', '音量-'), '音量-', <><Volume1 size={16} /> 音量-</>)}
              {btn(() => sendKey('volup', '音量+'), '音量+', <><Volume2 size={16} /> 音量+</>)}
              {btn(() => sendKey('mute', '静音'), '静音', <><VolumeX size={16} /> 静音</>)}
            </div>
            {btn(() => sendKey('power', '电源'), '电源(会关电视,慎点)', <><Power size={16} /> 电源</>, { danger: true })}

            {profile.extras && profile.extras.length > 0 && (
              <div style={{ marginTop: 4 }}>
                <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 6 }}>扩展键</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {profile.extras.map(ex => (
                    <button
                      key={ex.label}
                      type="button"
                      disabled={!connected}
                      onClick={() => doSend(ex.label, ex.addr, ex.cmd)}
                      title={`${hex4(ex.addr)} ${hex2(ex.cmd)}`}
                      style={{
                        padding: '5px 10px', fontSize: 11, borderRadius: 6, cursor: connected ? 'pointer' : 'not-allowed',
                        background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`,
                        opacity: connected ? 1 : 0.45,
                      }}
                    >{ex.label}</button>
                  ))}
                </div>
              </div>
            )}
            <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.7 }}>
              键值来源：红外小板手册(通用/工厂遥控器)与设备遥控配置。新批次红外头若 A1 无效,切到 FA。
            </div>
          </div>
        </div>

        {/* Custom frame */}
        <div style={{ marginTop: 18, background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8, color: colors.textSecondary }}>自定义 NEC 帧</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: colors.textTertiary }}>首字节</span>
            <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{headerMode === 'FA' ? 'FA' : 'A1'}</span>
            <span style={{ fontSize: 11, color: colors.textTertiary }}>地址(4位 hex)</span>
            <input value={addrHex} onChange={e => setAddrHex(e.target.value)} style={{ width: 72, padding: '6px 8px', background: colors.surface, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4, fontFamily: 'monospace' }} />
            <span style={{ fontSize: 11, color: colors.textTertiary }}>命令(2位 hex)</span>
            <input value={cmdHex} onChange={e => setCmdHex(e.target.value)} style={{ width: 56, padding: '6px 8px', background: colors.surface, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4, fontFamily: 'monospace' }} />
            {btn(sendCustom, '发送自定义帧', <><Send size={14} /> 发送帧</>, { primary: true })}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: colors.textTertiary }}>原始字节</span>
            <input
              value={rawHex}
              onChange={e => setRawHex(e.target.value)}
              placeholder="A1 F1 00 BF 16"
              style={{ flex: 1, minWidth: 220, padding: '6px 8px', background: colors.surface, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4, fontFamily: 'monospace' }}
            />
            {btn(sendRaw, '发送原始十六进制', <><Send size={14} /> 发送</>, { key: 'raw' })}
          </div>
        </div>

        {/* Status */}
        <div style={{
          marginTop: 14, minHeight: 22, fontSize: 12,
          color: /失败|未连接|断开/.test(status)
            ? colors.error
            : /无 ACK/.test(status)
              ? colors.warning
              : /已发送|已连接/.test(status)
                ? colors.success
                : colors.textSecondary,
          display: 'flex', alignItems: 'center', gap: 6,
        }}>
          {sendingKey && <Loader size={12} style={{ animation: 'spin 1s linear infinite' }} />}
          {status}
        </div>
      </div>
    </div>
  );
};
