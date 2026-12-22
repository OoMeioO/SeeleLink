/**
 * DeviceSidebar — App 全局左栏里的设备列表 / 设备信息 / Token。
 *
 * 发现、连接和状态都来自 DeviceContext；右侧 DevicePage 只负责
 * 能力页签和具体控制面板。
 */
import React from 'react';
import { useTheme } from '../themes';
import {
  HardDrive, Wifi, RefreshCw, Check, Power, ShieldCheck, Radio,
} from 'lucide-react';
import { useDevice, type Device } from './DeviceContext';

const CAP_LABEL: Record<string, string> = {
  display: 'HDMI',
  usb: 'USB',
  serial: '串口',
  ftp: 'FTP',
  net: '网络',
};

export function DeviceSidebar() {
  const { theme } = useTheme();
  const c = theme.colors;
  const {
    devices, openTabs, selected, token, setToken, connected, status,
    connect, activateTab, connectedOf, refreshStatus, refreshDiscovery,
  } = useDevice();

  const usbBound = Boolean(status?.caps?.usb?.bound);
  const currentRes = status?.caps?.display?.current?.join(' × ') || '-';
  const plugged = status?.caps?.display?.plugged !== false;

  const label: React.CSSProperties = { fontSize: 10, color: c.textTertiary, marginBottom: 4 };
  const input: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '6px 8px',
    fontSize: 11,
    borderRadius: 6,
    border: `1px solid ${c.border}`,
    background: c.bgTertiary,
    color: c.text,
    outline: 'none',
  };
  const row = (k: string, v: React.ReactNode) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, lineHeight: '19px' }}>
      <span style={{ color: c.textTertiary, width: 44, flexShrink: 0 }}>{k}</span>
      <span
        style={{
          color: c.text,
          fontFamily: 'Consolas, monospace',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
        title={typeof v === 'string' ? v : undefined}
      >
        {v}
      </span>
    </div>
  );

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
        <HardDrive size={13} color={c.primary} />
        <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, textTransform: 'uppercase', color: c.textSecondary }}>
          设备
        </span>
        <span style={{ fontSize: 10, color: c.textTertiary }}>{devices.length}</span>
        <button
          onClick={refreshDiscovery}
          title="重新开始 UDP 发现"
          style={{
            marginLeft: 'auto',
            background: 'none',
            border: 'none',
            color: c.textSecondary,
            cursor: 'pointer',
            padding: 2,
            display: 'inline-flex',
          }}
        >
          <RefreshCw size={12} />
        </button>
      </div>

      {/* device list */}
      <div style={{ flex: '0 1 auto', maxHeight: '42%', overflow: 'auto', padding: '6px 8px' }}>
        {devices.length === 0 && (
          <div style={{ padding: '22px 10px', textAlign: 'center', fontSize: 11, color: c.textTertiary, lineHeight: 1.7 }}>
            <Radio size={22} style={{ opacity: 0.3, marginBottom: 6 }} />
            <div>未发现设备</div>
            <div style={{ opacity: 0.8 }}>确认板子 agent 已启动且在同一局域网</div>
          </div>
        )}
        {devices.map((d: Device) => {
          const active = selected?.key === d.key;
          const open = openTabs.some((t) => t.key === d.key);
          return (
            <div
              key={d.key}
              onClick={() => {
                if (open && connectedOf(d.key)) activateTab(d.key);
                else connect(d);
              }}
              style={{
                padding: '7px 8px',
                marginBottom: 4,
                borderRadius: 6,
                cursor: 'pointer',
                background: active ? c.bgSelected : 'transparent',
                border: `1px solid ${active ? c.primary + '55' : 'transparent'}`,
                transition: 'background-color 0.12s, border-color 0.12s',
              }}
              onMouseEnter={(e) => { if (!active) e.currentTarget.style.backgroundColor = c.bgHover; }}
              onMouseLeave={(e) => { if (!active) e.currentTarget.style.backgroundColor = 'transparent'; }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    flexShrink: 0,
                    background: active && connected ? c.success : c.textTertiary,
                  }}
                />
                <span style={{ fontSize: 12, fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {d.name}
                </span>
                {active && connected && <Check size={11} color={c.success} />}
              </div>
              <div style={{ fontSize: 10, color: c.textTertiary, marginTop: 2, fontFamily: 'Consolas, monospace', display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.host}:{d.port}</span>
                {d.iface === 'usb0' && (
                  <span
                    title="通过 USB 网卡连接"
                    style={{
                      fontSize: 8,
                      padding: '0 4px',
                      borderRadius: 3,
                      background: c.primary + '22',
                      color: c.primary,
                      lineHeight: '13px',
                      flexShrink: 0,
                    }}
                  >
                    USB
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: 3, marginTop: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                {d.caps.map((cap) => (
                  <span
                    key={cap}
                    style={{
                      fontSize: 9,
                      padding: '0 4px',
                      borderRadius: 3,
                      background: c.bgTertiary,
                      color: c.textSecondary,
                      lineHeight: '14px',
                    }}
                  >
                    {CAP_LABEL[cap] || cap}
                  </span>
                ))}
                {d.auth && (
                  <span title="需要 Token" style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 9, color: c.textTertiary, marginLeft: 'auto' }}>
                    <ShieldCheck size={9} />
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* device info */}
      {selected && (
        <div style={{ flexShrink: 0, borderTop: `1px solid ${c.border}`, padding: '8px 12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5 }}>
            <span style={{ fontSize: 10, fontWeight: 600, letterSpacing: 0.4, textTransform: 'uppercase', color: c.textSecondary }}>
              设备信息
            </span>
            <span
              style={{
                fontSize: 9,
                padding: '1px 6px',
                borderRadius: 999,
                background: connected ? c.success : c.bgTertiary,
                color: connected ? '#fff' : c.textSecondary,
              }}
            >
              {connected ? '已连接' : '未连接'}
            </span>
            <button
              title="刷新状态"
              onClick={refreshStatus}
              disabled={!connected}
              style={{
                marginLeft: 'auto',
                background: 'none',
                border: 'none',
                color: c.textSecondary,
                cursor: connected ? 'pointer' : 'default',
                display: 'inline-flex',
                padding: 2,
                opacity: connected ? 1 : 0.4,
              }}
            >
              <RefreshCw size={11} />
            </button>
          </div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {selected.name}
          </div>
          {row('地址', `${selected.host}:${selected.port}`)}
          {row('版本', `v${selected.version || '?'}`)}
          {row('分辨率', currentRes)}
          {row('HDMI', plugged ? '已插入' : '已拔出')}
          {row('U 盘', usbBound ? '已挂载' : '未挂载')}
          <button
            onClick={() => connect(selected)}
            style={{
              width: '100%',
              marginTop: 6,
              padding: '5px 8px',
              fontSize: 11,
              borderRadius: 6,
              border: `1px solid ${c.border}`,
              background: c.bgTertiary,
              color: c.text,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
            }}
          >
            <Power size={11} /> {connected ? '重新连接' : '连接设备'}
          </button>
        </div>
      )}

      <div style={{ flex: 1 }} />

      {/* token */}
      <div style={{ flexShrink: 0, padding: 10, borderTop: `1px solid ${c.border}` }}>
        <div style={label}>访问 Token</div>
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="agent token（留空使用已保存）"
          style={input}
        />
        <button
          onClick={() => selected && connect(selected)}
          disabled={!selected}
          style={{
            width: '100%',
            marginTop: 6,
            padding: '6px 8px',
            fontSize: 11,
            borderRadius: 6,
            border: `1px solid ${selected ? c.primary : c.border}`,
            background: selected ? c.primary : c.bgTertiary,
            color: selected ? '#fff' : c.textTertiary,
            cursor: selected ? 'pointer' : 'default',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
          }}
        >
          <Wifi size={11} /> 连接 / 重新连接
        </button>
      </div>
    </div>
  );
}