/**
 * DevicePage — 局域网设备（agent）的多页签控制区。
 *
 * 一个已连接设备 = 一个页签（和 Serial / PowerShell 一样）；
 * 每个页签内部再按设备能力切换 HDMI / USB / 串口 / FTP。
 * 设备列表、设备信息、Token 在全局左栏 DeviceSidebar。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '../themes';
import {
  Monitor, Usb, Cable, FolderOpen, RefreshCw, Loader, Check, X,
  Plug, Power, FileImage, AlertTriangle, Folder, File, Send,
  Wifi, Lock, Trash2,
} from 'lucide-react';
import { useDevice, type Device } from './DeviceContext';

type Cap = 'display' | 'usb' | 'serial' | 'ftp' | 'net';

const CAP_META: Record<Cap, { label: string; Icon: React.ComponentType<{ size?: number | string }> }> = {
  display: { label: 'HDMI', Icon: Monitor },
  usb: { label: 'USB', Icon: Usb },
  serial: { label: '串口', Icon: Cable },
  ftp: { label: 'FTP', Icon: FolderOpen },
  net: { label: '网络', Icon: Wifi },
};

function fmtSize(n: number) {
  if (!Number.isFinite(n) || n < 0) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function decodeBase64Text(b64: string) {
  try {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

export function DevicePage({ visible }: { visible: boolean }) {
  const { theme } = useTheme();
  const c = theme.colors;
  const { openTabs, activeKey } = useDevice();

  return (
    <div
      data-testid="device-page"
      className="page-shell"
      style={{
        display: visible ? 'flex' : 'none',
        flex: 1,
        minHeight: 0,
        flexDirection: 'column',
        background: 'var(--bg, #0E0F12)',
        color: 'var(--text, #ECEDEF)',
      }}
    >
      {openTabs.length === 0 ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            color: c.textTertiary,
          }}
        >
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: 'var(--radius-lg, 12px)',
              background: 'var(--surface, #17191E)',
              border: '1px solid var(--border, #262A33)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: 'var(--shadow-xs)',
            }}
          >
            <Monitor size={28} style={{ opacity: 0.5, color: 'var(--primary, #7FA8FF)' }} />
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary, #A6AAB3)' }}>选择左侧设备开始控制</div>
          <div style={{ display: 'flex', gap: 6 }}>
            {(['HDMI 画面', 'U 盘模拟', '串口桥接', 'FTP 浏览'] as const).map((t) => (
              <span key={t} style={{ fontSize: 11, padding: '3px 9px', borderRadius: 999, background: 'var(--surface, #17191E)', border: '1px solid var(--border, #262A33)', color: 'var(--text-tertiary, #7C818C)' }}>
                {t}
              </span>
            ))}
          </div>
        </div>
      ) : (
        openTabs.map((d) => (
          <div
            key={d.key}
            style={{
              display: d.key === activeKey ? 'flex' : 'none',
              flex: 1,
              minHeight: 0,
              flexDirection: 'column',
            }}
          >
            <DevicePane device={d} />
          </div>
        ))
      )}
    </div>
  );
}

function DevicePane({ device }: { device: Device }) {
  const { theme } = useTheme();
  const c = theme.colors;
  const { statusOf, connectedOf, token, setToken, connect, refreshStatus, notify } = useDevice();

  const status = statusOf(device.key);
  const connected = connectedOf(device.key);

  const [tab, setTab] = useState<Cap>('display');
  const [busy, setBusy] = useState('');

  // display
  const [preview, setPreview] = useState<string | null>(null);
  const [imageName, setImageName] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  // serial
  const [ports, setPorts] = useState<any[]>([]);
  const [serialDev, setSerialDev] = useState('');
  const [baud, setBaud] = useState(115200);
  const [serialOpen, setSerialOpen] = useState(false);
  const [serialLog, setSerialLog] = useState('');
  const [serialInput, setSerialInput] = useState('');
  const serialLogRef = useRef<HTMLDivElement | null>(null);

  // ftp
  const [ftpPath, setFtpPath] = useState('/');
  const [ftpEntries, setFtpEntries] = useState<any[]>([]);
  const [ftpLoading, setFtpLoading] = useState(false);

  // network / wifi provisioning
  const [netStatus, setNetStatus] = useState<any>(null);
  const [networks, setNetworks] = useState<any[]>([]);
  const [netProfiles, setNetProfiles] = useState<any[]>([]);
  const [netScanning, setNetScanning] = useState(false);
  const [netSelected, setNetSelected] = useState('');
  const [netPassword, setNetPassword] = useState('');
  const [netBusy, setNetBusy] = useState(false);
  const [netError, setNetError] = useState('');

  // uvc camera
  const uvcFileRef = useRef<HTMLInputElement | null>(null);
  const [uvcImageName, setUvcImageName] = useState('');

  // 预览图 object URL 在切换/卸载时释放
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  // ── websocket events (每个设备页签各自订阅) ─────────────────────────────
  useEffect(() => {
    const api: any = (window as any).electronAPI;
    const off = api?.onDeviceEvent?.(({ key, data }: { key: string; data: string }) => {
      if (key !== device.key) return;
      try {
        const msg = JSON.parse(data);
        if (msg.type === 'serial:data' && msg.data) {
          const text = decodeBase64Text(msg.data);
          if (text) setSerialLog((prev) => (prev + text).slice(-12000));
        }
      } catch {
        /* ignore malformed frames */
      }
    });
    return () => {
      try {
        off?.();
      } catch {
        /* ignore */
      }
    };
  }, [device.key]);

  useEffect(() => {
    const el = serialLogRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [serialLog]);

  // ── helpers ────────────────────────────────────────────────────────────
  const call = useCallback(
    async (cmd: string, args?: any) => {
      const api: any = (window as any).electronAPI;
      const r = await api.deviceCommand(device.host, device.port, token, cmd, args || {});
      return r || { ok: false, error: 'no response' };
    },
    [device.host, device.port, token],
  );

  const caps: Cap[] = useMemo(() => {
    const list = status?.caps || {};
    return (Object.keys(list) as Cap[]).filter((k) => CAP_META[k]);
  }, [status]);

  useEffect(() => {
    if (caps.length && !caps.includes(tab)) setTab(caps[0]);
  }, [caps, tab]);

  const plugged = status?.caps?.display?.plugged !== false;
  const blanked = Boolean(status?.caps?.display?.blanked);
  const currentRes = status?.caps?.display?.current?.join(' × ') || '-';
  const maxRes = status?.caps?.display?.max?.join(' × ') || '-';
  const usbBound = Boolean(status?.caps?.usb?.bound);
  const udiskMounted = Boolean(status?.caps?.usb?.udisk_mounted ?? status?.caps?.usb?.bound);
  const ftpPort = status?.caps?.ftp?.port || 2121;
  const ftpUser = status?.caps?.ftp?.user || 'seelelink';
  const uvcRaw = status?.caps?.usb?.uvc;
  const uvcInfo = uvcRaw && typeof uvcRaw === 'object' ? uvcRaw : null;
  const usbNet = status?.caps?.usb?.usb_net;
  const uvcSupported = uvcInfo ? Boolean(uvcInfo.supported) : Boolean(uvcRaw);
  const uvcBound = Boolean(uvcInfo?.bound);
  const uvcVideo = uvcInfo?.video || '-';
  const uvcTool = uvcInfo?.tool || '-';
  const uvcStreaming = Boolean(uvcInfo?.streaming);

  // ── display actions ────────────────────────────────────────────────────
  const pushImage = async (file: File) => {
    if (!file.type.includes('png') && !file.name.toLowerCase().endsWith('.png')) {
      notify(false, '请选择 PNG 图片');
      return;
    }
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    const b64 = btoa(binary);
    setPreview(URL.createObjectURL(file));
    setImageName(file.name);
    setBusy('display');
    const r = await call('device:display:image', { format: 'png', data: b64, fit: 'contain' });
    setBusy('');
    if (r.ok) {
      notify(true, `已推送 ${file.name}`);
      refreshStatus();
    } else {
      notify(false, r.error || '推送失败');
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (f) pushImage(f);
  };

  const togglePlug = async () => {
    setBusy('plug');
    const next = !plugged;
    const r = await call('device:display:plug', { on: next });
    setBusy('');
    if (r.ok) {
      notify(true, next ? '已模拟插入' : '已模拟拔出');
      refreshStatus();
    } else {
      notify(false, r.error || '操作失败');
    }
  };

  const toggleBlank = async () => {
    setBusy('blank');
    const next = !blanked;
    const r = await call('device:display:blank', { on: next });
    setBusy('');
    if (r.ok) {
      notify(true, next ? '已黑屏' : '已恢复输出');
      refreshStatus();
    } else {
      notify(false, r.error || '操作失败');
    }
  };

  // ── usb actions ────────────────────────────────────────────────────────
  const mountUdisk = async () => {
    setBusy('usb');
    const backing = status?.caps?.usb?.udisk || '/dev/mmcblk2p1';
    const r = await call('device:usb:udisk:mount', { backing });
    setBusy('');
    notify(!!r.ok, r.ok ? `U 盘已挂载 (${backing})` : r.error || '挂载失败');
    refreshStatus();
  };

  const ejectUdisk = async () => {
    setBusy('usb');
    const r = await call('device:usb:udisk:eject');
    setBusy('');
    notify(!!r.ok, r.ok ? 'U 盘已弹出' : r.error || '弹出失败');
    refreshStatus();
  };

  // ── UVC camera actions ─────────────────────────────────────────────────
  const uvcOn = async () => {
    setBusy('uvc');
    const r = await call('device:usb:uvc:on');
    setBusy('');
    notify(!!r.ok, r.ok ? `UVC 已启用 ${r.result?.video || ''}` : r.error || '启用失败');
    refreshStatus();
  };

  const uvcOff = async () => {
    setBusy('uvc');
    const r = await call('device:usb:uvc:off');
    setBusy('');
    notify(!!r.ok, r.ok ? 'UVC 已停用' : r.error || '停用失败');
    refreshStatus();
  };

  const pushUvcImage = async (file: File) => {
    if (!file.type.includes('png') && !file.name.toLowerCase().endsWith('.png')) {
      notify(false, '请选择 PNG 图片');
      return;
    }
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    setBusy('uvc');
    const r = await call('device:usb:uvc:image', { format: 'png', data: btoa(binary) });
    setBusy('');
    if (r.ok) {
      setUvcImageName(file.name);
      notify(true, `摄像头画面已推送 (${r.result?.tool || 'uvc'})`);
    } else {
      notify(false, r.error || '推送失败');
    }
    refreshStatus();
  };

  // ── serial actions ─────────────────────────────────────────────────────
  const loadPorts = async () => {
    const r = await call('device:serial:list');
    if (r.ok) {
      const list = r.result?.ports || r.ports || [];
      setPorts(list);
      if (!serialDev && list.length) setSerialDev(list[0].path);
    } else {
      notify(false, r.error || '读取串口失败');
    }
  };

  const openSerial = async () => {
    if (!serialDev) return;
    const r = await call('device:serial:open', { device: serialDev, baud });
    if (r.ok) {
      setSerialOpen(true);
      setSerialLog('');
      notify(true, `已打开 ${serialDev} @ ${baud}`);
    } else {
      notify(false, r.error || '打开失败');
    }
  };

  const closeSerial = async () => {
    await call('device:serial:close');
    setSerialOpen(false);
    notify(true, '串口已关闭');
  };

  const sendSerial = async () => {
    if (!serialInput) return;
    const b64 = btoa(serialInput + '\r\n');
    await call('device:serial:write', { data: b64 });
    setSerialInput('');
  };

  // ── ftp actions ────────────────────────────────────────────────────────
  const loadFtp = async (path: string) => {
    setFtpLoading(true);
    const r = await call('device:ftp:list', { path });
    setFtpLoading(false);
    if (r.ok) {
      setFtpPath(r.result?.path || path);
      setFtpEntries(r.result?.entries || r.entries || []);
    } else {
      notify(false, r.error || '读取目录失败');
    }
  };

  // ── network actions ────────────────────────────────────────────────────
  const loadNet = async () => {
    const r = await call('device:net:status');
    if (r.ok) setNetStatus(r.result || r);
    else setNetError(r.error || '读取网络状态失败');
  };

  const loadNetProfiles = async () => {
    const r = await call('device:net:wifi:profiles');
    if (r.ok) setNetProfiles(r.result?.profiles || []);
  };

  const scanNetworks = async () => {
    setNetScanning(true);
    setNetError('');
    const r = await call('device:net:wifi:scan');
    setNetScanning(false);
    if (r.ok) {
      setNetworks(r.result?.networks || r.networks || []);
    } else {
      setNetError(r.error || '扫描失败');
    }
  };

  const connectWifi = async () => {
    if (!netSelected) return;
    const target = networks.find((n) => n.ssid === netSelected);
    setNetBusy(true);
    setNetError('');
    const r = await call('device:net:wifi:connect', {
      ssid: netSelected,
      password: netPassword,
      security: target?.security || '',
    });
    setNetBusy(false);
    if (r.ok) {
      notify(true, `正在连接 ${netSelected}…`);
      setNetPassword('');
    } else {
      setNetError(r.error || '连接失败');
    }
  };

  const forgetWifi = async (ssid: string) => {
    const r = await call('device:net:wifi:forget', { ssid });
    if (r.ok) {
      notify(true, `已删除 ${ssid}`);
      loadNetProfiles();
      loadNet();
    } else {
      notify(false, r.error || '删除失败');
    }
  };

  // 连接过程中轮询状态（关联 + DHCP 可能要几十秒）
  useEffect(() => {
    if (netStatus?.connect?.state !== 'connecting') return;
    const timer = window.setInterval(async () => {
      const r = await call('device:net:status');
      if (r.ok) setNetStatus(r.result || r);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [netStatus?.connect?.state, call]);

  // 连接结束时提示一次
  const lastConnectRef = useRef('');
  useEffect(() => {
    const st = netStatus?.connect;
    if (!st) return;
    const marker = `${st.ssid}:${st.state}:${st.finished || ''}`;
    if (marker === lastConnectRef.current) return;
    lastConnectRef.current = marker;
    if (st.state === 'ok') notify(true, `已连接 ${st.ssid}`);
    if (st.state === 'failed') notify(false, st.error || `连接 ${st.ssid} 失败`);
  }, [netStatus, notify]);

  useEffect(() => {
    if (connected && tab === 'serial' && ports.length === 0) loadPorts();
    if (connected && tab === 'ftp' && ftpEntries.length === 0) loadFtp('/');
    if (connected && tab === 'net' && !netStatus) {
      loadNet();
      loadNetProfiles();
      scanNetworks();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, tab]);

  // ── styles ─────────────────────────────────────────────────────────────
  const panel: React.CSSProperties = {
    background: c.bgElevated,
    border: `1px solid ${c.border}`,
    borderRadius: 10,
    padding: 16,
  };
  const btn = (kind: 'primary' | 'ghost' | 'danger' = 'ghost'): React.CSSProperties => {
    const bg = kind === 'primary' ? c.primary : c.bgTertiary;
    const color = kind === 'primary' ? '#fff' : kind === 'danger' ? c.error : c.text;
    const border = kind === 'primary' ? c.primary : kind === 'danger' ? c.error : c.border;
    return {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      padding: '7px 12px',
      borderRadius: 7,
      fontSize: 12,
      fontWeight: 500,
      cursor: 'pointer',
      border: `1px solid ${border}`,
      background: bg,
      color,
      whiteSpace: 'nowrap',
    };
  };
  const label: React.CSSProperties = { fontSize: 11, color: c.textTertiary, marginBottom: 5 };
  const input: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '7px 9px',
    fontSize: 12,
    borderRadius: 7,
    border: `1px solid ${c.border}`,
    background: c.bgTertiary,
    color: c.text,
    outline: 'none',
  };
  const grid: React.CSSProperties = {
    display: 'grid',
    gap: 14,
    gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
    alignItems: 'start',
  };
  const statRow = (k: string, v: React.ReactNode) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: `1px solid ${c.borderLight}`, fontSize: 12 }}>
      <span style={{ color: c.textTertiary, minWidth: 76 }}>{k}</span>
      <span style={{ color: c.text, fontFamily: 'Consolas, monospace' }}>{v}</span>
    </div>
  );

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: c.bg }}>
      {!connected ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            color: c.textTertiary,
          }}
        >
          <Power size={30} style={{ opacity: 0.3 }} />
          <div style={{ fontSize: 13, color: c.textSecondary }}>未连接 {device.name}</div>
          <div style={{ fontSize: 11 }}>输入访问 Token（留空使用已保存）后点击连接</div>
          <input
            type="password"
            data-testid="device-page-token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="agent token（留空使用已保存）"
            aria-label="设备 Token"
            style={{
              width: 240,
              maxWidth: '80%',
              boxSizing: 'border-box',
              padding: '7px 9px',
              fontSize: 12,
              borderRadius: 7,
              border: `1px solid ${c.border}`,
              background: c.bgTertiary,
              color: c.text,
            }}
          />
          <button data-testid="device-page-connect" style={{ ...btn('primary'), marginTop: 4 }} onClick={() => connect(device)}>
            <Power size={12} /> 连接设备
          </button>
        </div>
      ) : (
        <>
          {/* 能力页签 */}
          <div
            style={{
              flexShrink: 0,
              height: 40,
              display: 'flex',
              alignItems: 'stretch',
              borderBottom: `1px solid ${c.border}`,
              background: c.bgSecondary,
              overflowX: 'auto',
            }}
          >
            {caps.map((cap) => {
              const meta = CAP_META[cap];
              const active = tab === cap;
              return (
                <div
                  key={cap}
                  data-testid={`device-tab-${cap}`}
                  onClick={() => setTab(cap)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '0 14px',
                    fontSize: 12,
                    color: active ? c.text : c.textSecondary,
                    borderBottom: `2px solid ${active ? c.primary : 'transparent'}`,
                    background: active ? c.bg : 'transparent',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    transition: 'background-color 0.1s, color 0.1s',
                  }}
                >
                  <meta.Icon size={13} /> {meta.label}
                </div>
              );
            })}
            {caps.length === 0 && (
              <span style={{ fontSize: 11, color: c.textTertiary, padding: '0 14px', display: 'flex', alignItems: 'center' }}>
                设备未上报任何能力
              </span>
            )}
          </div>

          {/* body */}
          <div style={{ flex: 1, overflow: 'auto', padding: 18 }}>
            <div style={{ maxWidth: 1180, margin: '0 auto', width: '100%' }}>
              {/* display */}
              {tab === 'display' && caps.includes('display') && (
                <div style={grid}>
                  <div style={panel}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 10 }}>
                      <FileImage size={13} color={c.primary} />
                      <span style={{ fontSize: 12, fontWeight: 600 }}>画面推送</span>
                      <span style={{ marginLeft: 'auto', fontSize: 10, color: c.textTertiary }}>PNG</span>
                    </div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/png"
                      style={{ display: 'none' }}
                      onChange={(e) => e.target.files?.[0] && pushImage(e.target.files[0])}
                    />
                    <div
                      data-testid="device-display-dropzone"
                      onClick={() => fileRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={onDrop}
                      style={{
                        borderRadius: 8,
                        border: `1px dashed ${c.border}`,
                        background: '#0b0d10',
                        aspectRatio: '16 / 9',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        overflow: 'hidden',
                        cursor: 'pointer',
                      }}
                    >
                      {preview ? (
                        <img src={preview} alt="preview" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                      ) : (
                        <div style={{ textAlign: 'center', color: '#6b7280', fontSize: 11, lineHeight: 1.8 }}>
                          <FileImage size={26} style={{ opacity: 0.5 }} />
                          <div>点击选择或拖入 PNG</div>
                          <div style={{ opacity: 0.7 }}>按 contain 缩放，黑边填充</div>
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                      <button data-testid="device-display-choose" style={btn('primary')} onClick={() => fileRef.current?.click()} disabled={busy === 'display'}>
                        {busy === 'display' ? <Loader size={12} /> : <FileImage size={12} />} 选择 PNG
                      </button>
                      <button data-testid="device-display-blank" style={btn()} onClick={toggleBlank} disabled={busy === 'blank'}>
                        {busy === 'blank' ? <Loader size={12} /> : <Power size={12} />}
                        {blanked ? '恢复输出' : '黑屏'}
                      </button>
                      {imageName && (
                        <span style={{ fontSize: 10, color: c.textTertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {imageName}
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={panel}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 10 }}>
                      <Monitor size={13} color={c.primary} />
                      <span style={{ fontSize: 12, fontWeight: 600 }}>输出状态</span>
                    </div>
                    {statRow('当前分辨率', currentRes)}
                    {statRow('上限', maxRes)}
                    {statRow('插入状态', plugged ? '已插入' : '已拔出')}
                    {statRow('画面', blanked ? '黑屏' : '正常')}
                    <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                      <button
                        data-testid="device-display-plug"
                        style={btn(plugged ? 'danger' : 'primary')}
                        onClick={togglePlug}
                        disabled={busy === 'plug'}
                      >
                        {busy === 'plug' ? <Loader size={12} /> : <Plug size={12} />}
                        {plugged ? '模拟拔出' : '模拟插入'}
                      </button>
                    </div>
                    <div style={{ fontSize: 11, color: c.textTertiary, marginTop: 12, lineHeight: 1.65 }}>
                      X3 板通过关闭 LT8618 的 TMDS 输出模拟拔出，电视会显示无信号；再次插入后需重新推送画面。
                    </div>
                  </div>
                </div>
              )}

              {/* usb */}
              {tab === 'usb' && caps.includes('usb') && (
                <div style={grid}>
                  <div style={panel}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 10 }}>
                      <Usb size={13} color={c.primary} />
                      <span style={{ fontSize: 12, fontWeight: 600 }}>U 盘模拟</span>
                      <span
                        style={{
                          marginLeft: 'auto',
                          fontSize: 10,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: udiskMounted ? c.success : c.bgTertiary,
                          color: udiskMounted ? '#fff' : c.textTertiary,
                        }}
                      >
                        {udiskMounted ? '已挂载' : '未挂载'}
                      </span>
                    </div>
                    {statRow('后端', status?.caps?.usb?.udisk || '未配置')}
                    {statRow('控制器', status?.caps?.usb?.udc || '-')}
                    <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                      <button data-testid="device-usb-mount" style={btn('primary')} onClick={mountUdisk} disabled={busy === 'usb' || udiskMounted}>
                        {busy === 'usb' ? <Loader size={12} /> : <Usb size={12} />} 挂载为 U 盘
                      </button>
                      <button data-testid="device-usb-eject" style={btn()} onClick={ejectUdisk} disabled={busy === 'usb' || !udiskMounted}>
                        <Power size={12} /> 拔出
                      </button>
                    </div>
                    <div style={{ fontSize: 11, color: c.textTertiary, marginTop: 12, lineHeight: 1.65 }}>
                      挂载后电脑会识别为一个 U 盘；拔出等价于拔掉 USB 线。同名文件不会自动覆盖。
                    </div>
                  </div>

                  <div style={panel}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 10 }}>
                      <Cable size={13} color={c.primary} />
                      <span style={{ fontSize: 12, fontWeight: 600 }}>USB 功能</span>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                      {(status?.caps?.usb?.functions || []).map((f: string) => (
                        <span key={f} style={{ fontSize: 11, padding: '3px 9px', borderRadius: 6, background: c.bgTertiary, color: c.textSecondary }}>
                          {f}
                        </span>
                      ))}
                      {(status?.caps?.usb?.functions || []).length === 0 && (
                        <span style={{ fontSize: 11, color: c.textTertiary }}>未上报</span>
                      )}
                    </div>
                    {statRow('已绑定', usbBound ? '是' : '否')}
                    {statRow('串口功能', status?.caps?.usb?.serial ? '开启' : '关闭')}
                    <div style={{ fontSize: 11, color: c.textTertiary, marginTop: 12, lineHeight: 1.65 }}>
                      UVC 摄像头在右侧卡片单独启用和推送画面。
                    </div>
                  </div>

                  <div style={panel}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 10 }}>
                      <Usb size={13} color={c.primary} />
                      <span style={{ fontSize: 12, fontWeight: 600 }}>USB 摄像头 (UVC)</span>
                      <span
                        style={{
                          marginLeft: 'auto',
                          fontSize: 10,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: uvcBound ? c.success : c.bgTertiary,
                          color: uvcBound ? '#fff' : c.textTertiary,
                        }}
                      >
                        {uvcBound ? '已绑定' : uvcSupported ? '未绑定' : '不可用'}
                      </span>
                    </div>
                    {statRow('设备节点', uvcVideo)}
                    {statRow('帧工具', uvcTool)}
                    {statRow('推流', uvcStreaming ? '运行中' : '停止')}
                    <input
                      ref={uvcFileRef}
                      type="file"
                      accept="image/png"
                      style={{ display: 'none' }}
                      onChange={(e) => e.target.files?.[0] && pushUvcImage(e.target.files[0])}
                    />
                    <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                      <button
                        data-testid="device-uvc-on"
                        style={btn('primary')}
                        onClick={uvcOn}
                        disabled={busy === 'uvc' || !uvcSupported || uvcBound}
                      >
                        {busy === 'uvc' ? <Loader size={12} /> : <Usb size={12} />} 启用摄像头
                      </button>
                      <button data-testid="device-uvc-off" style={btn()} onClick={uvcOff} disabled={busy === 'uvc' || !uvcBound}>
                        <Power size={12} /> 停用
                      </button>
                      <button
                        data-testid="device-uvc-choose"
                        style={btn()}
                        onClick={() => uvcFileRef.current?.click()}
                        disabled={busy === 'uvc' || !uvcSupported}
                      >
                        <FileImage size={12} /> 选择画面
                      </button>
                    </div>
                    {uvcImageName && (
                      <div style={{ fontSize: 10, color: c.textTertiary, marginTop: 8 }}>{uvcImageName}</div>
                    )}
                    <div style={{ fontSize: 11, color: c.textTertiary, marginTop: 10, lineHeight: 1.6 }}>
                      需要 USB 3.0 口；当前内核 control 缺 hs 描述符，USB 2.0 主机可能无法枚举。画面用 GStreamer/ffmpeg 写入 /dev/videoN。
                    </div>
                  </div>
                </div>
              )}

              {/* serial */}
              {tab === 'serial' && caps.includes('serial') && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ ...panel, display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                    <div style={{ flex: '1 1 220px', minWidth: 180 }}>
                      <div style={label}>端口</div>
                      <select data-testid="device-serial-port" value={serialDev} onChange={(e) => setSerialDev(e.target.value)} style={input}>
                        {ports.map((p) => (
                          <option key={p.path} value={p.path}>
                            {p.path} {p.description ? `(${p.description})` : ''}
                          </option>
                        ))}
                        {ports.length === 0 && <option value="">无可用端口</option>}
                      </select>
                    </div>
                    <div style={{ width: 110 }}>
                      <div style={label}>波特率</div>
                      <input
                        data-testid="device-serial-baud"
                        list={`device-baud-${device.key}`}
                        value={baud}
                        onChange={(e) => setBaud(Number(e.target.value) || 115200)}
                        style={input}
                      />
                      <datalist id={`device-baud-${device.key}`}>
                        {[9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600].map((b) => (
                          <option key={b} value={b} />
                        ))}
                      </datalist>
                    </div>
                    <button data-testid="device-serial-refresh" style={btn()} onClick={loadPorts}>
                      <RefreshCw size={12} /> 刷新
                    </button>
                    {serialOpen ? (
                      <button data-testid="device-serial-close" style={btn('danger')} onClick={closeSerial}>
                        <X size={12} /> 关闭
                      </button>
                    ) : (
                      <button data-testid="device-serial-open" style={btn('primary')} onClick={openSerial} disabled={!serialDev}>
                        <Cable size={12} /> 打开
                      </button>
                    )}
                  </div>

                  <div
                    ref={serialLogRef}
                    style={{
                      ...panel,
                      padding: 12,
                      height: 340,
                      overflow: 'auto',
                      background: '#0b0d10',
                      borderColor: c.border,
                      fontFamily: 'Consolas, "Cascadia Mono", monospace',
                      fontSize: 12,
                      lineHeight: 1.55,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-all',
                      color: '#c9d4df',
                    }}
                  >
                    {serialLog || (
                      <span style={{ color: '#5b6673' }}>
                        {serialOpen ? '等待串口数据…' : '串口未打开。选择端口后点击「打开」。'}
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      data-testid="device-serial-input"
                      value={serialInput}
                      onChange={(e) => setSerialInput(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && sendSerial()}
                      placeholder={serialOpen ? '输入要发送的内容，回车发送' : '先打开串口'}
                      disabled={!serialOpen}
                      style={{ ...input, flex: 1 }}
                    />
                    <button data-testid="device-serial-send" style={btn('primary')} onClick={sendSerial} disabled={!serialOpen}>
                      <Send size={12} /> 发送
                    </button>
                  </div>
                </div>
              )}

              {/* ftp */}
              {tab === 'ftp' && caps.includes('ftp') && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ ...panel, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, color: c.textSecondary }}>
                      FTP <span style={{ fontFamily: 'Consolas, monospace' }}>{device.host}:{ftpPort}</span>
                      <span style={{ color: c.textTertiary }}> · {ftpUser}</span>
                    </span>
                    <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                      {ftpPath !== '/' && (
                        <button data-testid="device-ftp-up" style={btn()} onClick={() => loadFtp(ftpPath.replace(/\/[^/]+\/?$/, '') || '/')}>
                          上一级
                        </button>
                      )}
                      <button data-testid="device-ftp-root" style={btn()} onClick={() => loadFtp('/')}>
                        <RefreshCw size={12} /> 根目录
                      </button>
                    </div>
                  </div>

                  <div style={panel}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        paddingBottom: 8,
                        marginBottom: 4,
                        borderBottom: `1px solid ${c.border}`,
                        fontSize: 12,
                        fontFamily: 'Consolas, monospace',
                        color: c.textSecondary,
                      }}
                    >
                      <FolderOpen size={13} color={c.primary} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ftpPath}</span>
                      <span style={{ marginLeft: 'auto', fontSize: 10, color: c.textTertiary }}>
                        {ftpLoading ? '读取中…' : `${ftpEntries.length} 项`}
                      </span>
                    </div>
                    <div style={{ maxHeight: 440, overflow: 'auto' }}>
                      {ftpEntries.map((e) => (
                        <div
                          key={e.name}
                          data-testid={`device-ftp-item-${e.name}`}
                          onClick={() => e.dir && loadFtp(`${ftpPath.replace(/\/$/, '')}/${e.name}`)}
                          style={{
                            padding: '7px 8px',
                            fontSize: 12,
                            cursor: e.dir ? 'pointer' : 'default',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            borderRadius: 6,
                            borderBottom: `1px solid ${c.borderLight}`,
                          }}
                        >
                          {e.dir ? <Folder size={13} color={c.primary} /> : <File size={13} color={c.textTertiary} />}
                          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {e.name}
                          </span>
                          <span style={{ color: c.textTertiary, fontSize: 11, fontFamily: 'Consolas, monospace' }}>
                            {e.dir ? '目录' : fmtSize(Number(e.size))}
                          </span>
                        </div>
                      ))}
                      {ftpEntries.length === 0 && !ftpLoading && (
                        <div style={{ fontSize: 12, color: c.textTertiary, padding: 12 }}>空目录</div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* network / wifi provisioning */}
              {tab === 'net' && caps.includes('net') && (
                <div style={grid}>
                  <div style={panel}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 10 }}>
                      <Wifi size={13} color={c.primary} />
                      <span style={{ fontSize: 12, fontWeight: 600 }}>当前网络</span>
                      <span
                        style={{
                          marginLeft: 'auto',
                          fontSize: 10,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: netStatus?.wifi?.state?.includes('connected') ? c.success : c.bgTertiary,
                          color: netStatus?.wifi?.state?.includes('connected') ? '#fff' : c.textTertiary,
                        }}
                      >
                        {netStatus?.wifi?.state || '未知'}
                      </span>
                    </div>
                    {statRow('SSID', netStatus?.wifi?.ssid || '-')}
                    {statRow('IP', netStatus?.wifi?.ip || '-')}
                    {statRow('网关', netStatus?.wifi?.gateway || '-')}
                    {statRow('信号', netStatus?.wifi?.signal != null ? `${netStatus.wifi.signal} dBm` : '-')}
                    {statRow('速率', netStatus?.wifi?.bitrate || '-')}
                    {statRow(
                      'USB 网卡',
                      usbNet?.up ? `${usbNet.iface} ${usbNet.addresses?.[0] || usbNet.ip}` : '未启用',
                    )}
                    <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                      <button data-testid="device-wifi-refresh" style={btn()} onClick={() => { loadNet(); loadNetProfiles(); }}>
                        <RefreshCw size={12} /> 刷新状态
                      </button>
                    </div>
                    <div style={{ fontSize: 11, color: c.textTertiary, marginTop: 12, lineHeight: 1.65 }}>
                      WiFi 改坏了也不影响 USB 连接：插着 USB 线就能从这里重新配置。
                    </div>
                  </div>

                  <div style={panel}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 10 }}>
                      <Wifi size={13} color={c.primary} />
                      <span style={{ fontSize: 12, fontWeight: 600 }}>可用网络</span>
                      <button
                        data-testid="device-wifi-scan"
                        style={{ ...btn(), marginLeft: 'auto', padding: '4px 8px', fontSize: 11 }}
                        onClick={scanNetworks}
                        disabled={netScanning}
                      >
                        {netScanning ? <Loader size={11} /> : <RefreshCw size={11} />} 扫描
                      </button>
                    </div>
                    <div style={{ maxHeight: 320, overflow: 'auto' }}>
                      {networks.map((n: any) => {
                        const active = netSelected === n.ssid;
                        return (
                          <div
                            key={n.ssid}
                            data-testid={`device-wifi-network-${n.ssid}`}
                            onClick={() => { setNetSelected(n.ssid); setNetPassword(''); setNetError(''); }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              padding: '7px 8px',
                              borderRadius: 6,
                              cursor: 'pointer',
                              borderBottom: `1px solid ${c.borderLight}`,
                              background: active ? c.bgSelected : 'transparent',
                            }}
                          >
                            <Wifi size={13} color={active ? c.primary : c.textTertiary} />
                            <span style={{ flex: 1, minWidth: 0, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {n.ssid}
                            </span>
                            {n.in_use && (
                              <span style={{ fontSize: 9, padding: '1px 6px', borderRadius: 999, background: c.success, color: '#fff' }}>
                                已连接
                              </span>
                            )}
                            {n.security && <Lock size={10} color={c.textTertiary} />}
                            <span style={{ fontSize: 10, color: c.textTertiary, fontFamily: 'Consolas, monospace', width: 26, textAlign: 'right' }}>
                              {n.signal}
                            </span>
                          </div>
                        );
                      })}
                      {networks.length === 0 && !netScanning && (
                        <div style={{ fontSize: 12, color: c.textTertiary, padding: 12 }}>
                          未扫描到网络，点「扫描」重试
                        </div>
                      )}
                    </div>

                    {netSelected && (() => {
                      const target = networks.find((n: any) => n.ssid === netSelected);
                      const needsPassword = Boolean(target?.security);
                      return (
                        <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${c.border}` }}>
                          <div style={label}>{netSelected}</div>
                          {needsPassword && (
                            <input
                              type="password"
                              data-testid="device-wifi-password"
                              value={netPassword}
                              onChange={(e) => setNetPassword(e.target.value)}
                              onKeyDown={(e) => e.key === 'Enter' && connectWifi()}
                              placeholder="WiFi 密码"
                              style={input}
                            />
                          )}
                          <button
                            data-testid="device-wifi-connect"
                            style={{ ...btn('primary'), width: '100%', marginTop: 8 }}
                            onClick={connectWifi}
                            disabled={netBusy || (needsPassword && !netPassword)}
                          >
                            {netBusy ? <Loader size={12} /> : <Wifi size={12} />} 连接
                          </button>
                        </div>
                      );
                    })()}

                    {netError && (
                      <div style={{ fontSize: 11, color: c.error, marginTop: 8 }}>{netError}</div>
                    )}
                    {netStatus?.connect?.state === 'connecting' && (
                      <div style={{ fontSize: 11, color: c.warning, marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Loader size={11} /> 正在连接 {netStatus.connect.ssid}…
                      </div>
                    )}
                  </div>

                  <div style={panel}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 10 }}>
                      <FolderOpen size={13} color={c.primary} />
                      <span style={{ fontSize: 12, fontWeight: 600 }}>已保存网络</span>
                    </div>
                    {netProfiles.map((p: any) => (
                      <div
                        key={p.name}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: `1px solid ${c.borderLight}`, fontSize: 12 }}
                      >
                        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.ssid || p.name}
                        </span>
                        {p.autoconnect === 'yes' && (
                          <span style={{ fontSize: 9, color: c.textTertiary }}>自动</span>
                        )}
                        <button
                          data-testid={`device-wifi-forget-${p.ssid || p.name}`}
                          style={{ ...btn('danger'), padding: '3px 7px', fontSize: 10 }}
                          onClick={() => forgetWifi(p.ssid || p.name)}
                          title="删除该 WiFi 配置"
                        >
                          <Trash2 size={10} /> 忘记
                        </button>
                      </div>
                    ))}
                    {netProfiles.length === 0 && (
                      <div style={{ fontSize: 12, color: c.textTertiary, padding: 8 }}>暂无保存的 WiFi</div>
                    )}
                    <div style={{ fontSize: 11, color: c.textTertiary, marginTop: 12, lineHeight: 1.65 }}>
                      选一个网络，输入密码，点「连接」即可。设备会保存配置并在开机时自动连接。
                    </div>
                  </div>
                </div>
              )}

              {caps.length === 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: c.warning, fontSize: 12 }}>
                  <AlertTriangle size={14} /> 设备没有上报能力，检查 agent 版本
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
