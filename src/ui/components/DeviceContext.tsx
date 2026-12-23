/**
 * DeviceContext — 局域网 agent 设备的共享状态。
 *
 * 一个已连接设备 = 一个页签（和 Serial / PowerShell 一样）。左侧栏负责
 * 发现、打开页签、设备信息和 Token；右侧 DevicePage 按页签渲染。
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '../themes';
import { Check, X } from 'lucide-react';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useUiStore } from '../store/uiStore';

export type Device = {
  key: string;
  host: string;
  port: number;
  name: string;
  caps: string[];
  auth: boolean;
  version: string;
  /** Sender-side interface from the discovery beacon (usb0 / wlan0). */
  iface?: string;
};

const emptyStatus = { caps: {} as Record<string, any> };

type DeviceContextValue = {
  devices: Device[];
  openTabs: Device[];
  activeKey: string;
  selected: Device | null;
  token: string;
  setToken: (v: string) => void;
  connected: boolean;
  status: any;
  statusOf: (key: string) => any;
  connectedOf: (key: string) => boolean;
  connect: (d: Device) => Promise<void>;
  activateTab: (key: string) => void;
  closeTab: (key: string) => void;
  refreshStatus: () => Promise<void>;
  refreshDiscovery: () => Promise<void>;
  notify: (ok: boolean, text: string) => void;
  trustedHosts: string[];
  pairDevice: (host: string, port?: number) => Promise<any>;
};

const DeviceContext = createContext<DeviceContextValue | null>(null);

/** 供 App 的全局会话标签栏关闭设备页签（Provider 外无法 useDevice）。 */
export const deviceTabBridge: { close: (key: string) => void } = { close: () => {} };

const DEVICE_KEY_PREFIX = 'device-';

export function useDevice() {
  const ctx = useContext(DeviceContext);
  if (!ctx) throw new Error('useDevice must be used inside <DeviceProvider>');
  return ctx;
}

export function DeviceProvider({ children }: { children: React.ReactNode }) {
  const { theme } = useTheme();
  const c = theme.colors;

  const [devices, setDevices] = useState<Device[]>([]);
  const [openTabs, setOpenTabs] = useState<Device[]>([]);
  const [activeKey, setActiveKey] = useState('');
  const [statusMap, setStatusMap] = useState<Record<string, any>>({});
  const [connectedMap, setConnectedMap] = useState<Record<string, boolean>>({});
  // Device token is kept in session memory only; persistent storage lives in
  // the OS keychain (main process). Legacy localStorage values are migrated
  // once and removed.
  const [token, setToken] = useState('');
  const [hasStoredToken, setHasStoredToken] = useState(false);
  const [trustedHosts, setTrustedHosts] = useState<string[]>([]);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const openTabsRef = useRef<Device[]>([]);
  useEffect(() => {
    openTabsRef.current = openTabs;
  }, [openTabs]);

  const wsActiveKey = useWorkspaceStore((s) => s.activeKey);

  // 打开的设备页签镜像到全局会话栏（和 Serial / PowerShell 同一行）
  useEffect(() => {
    useWorkspaceStore.getState().syncDevices(
      openTabs.map((d) => ({ key: DEVICE_KEY_PREFIX + d.key, connId: d.key, title: d.name })),
    );
    // Keep the Omni active view on the device session after the session is
    // registered (setting it before syncDevices can race with App's
    // "missing session → home" fallback).
    if (useUiStore.getState().layoutPreset === 'omni'
      && activeKey
      && openTabs.some((d) => d.key === activeKey)) {
      useUiStore.getState().setActiveView({ kind: 'session', key: DEVICE_KEY_PREFIX + activeKey });
    }
  }, [openTabs, activeKey]);

  // 全局会话栏点击设备页签 → 同步激活对应设备
  useEffect(() => {
    if (wsActiveKey && wsActiveKey.startsWith(DEVICE_KEY_PREFIX)) {
      setActiveKey(wsActiveKey.slice(DEVICE_KEY_PREFIX.length));
    }
  }, [wsActiveKey]);

  const notify = useCallback((ok: boolean, text: string) => {
    setToast({ ok, text });
    window.setTimeout(() => setToast(null), 3500);
  }, []);

  const pairDevice = useCallback(async (host: string, port?: number) => {
    const api: any = (window as any).electronAPI;
    if (!api?.devicePair) {
      notify(false, '仅桌面端支持添加/信任局域网设备');
      return { ok: false, error: 'unsupported' };
    }
    const r = await api.devicePair({ host, port });
    if (r?.ok) {
      setTrustedHosts(r.lanAllowlist || []);
      const h = String(host || '').trim();
      const p = Number(port) || 9400;
      setDevices((prev) => {
        const key = `${h}:${p}`;
        if (prev.some((x) => x.key === key)) return prev;
        return [...prev, { key, host: h, port: p, name: h, caps: [], auth: false, version: '' }];
      });
      notify(true, `已信任 ${h}`);
    } else {
      notify(false, r?.error || '添加失败');
    }
    return r;
  }, [notify]);

  useEffect(() => {
    const api: any = (window as any).electronAPI;
    let legacy = '';
    try {
      legacy = localStorage.getItem('seelelink.deviceToken') || '';
      if (legacy) localStorage.removeItem('seelelink.deviceToken');
    } catch { /* ignore */ }
    (async () => {
      if (legacy && api?.deviceTokenSet) {
        try {
          const r = await api.deviceTokenSet(legacy);
          if (r?.ok) setHasStoredToken(!!r.hasToken);
          else setToken(legacy); // keep for this session only; keychain unavailable
        } catch {
          setToken(legacy);
        }
      }
      try {
        const st = await api?.deviceTokenStatus?.();
        if (st?.ok) setHasStoredToken(!!st.hasToken);
      } catch { /* ignore */ }
      try {
        const trusted = await api?.deviceTrustedList?.();
        if (trusted?.ok) setTrustedHosts(trusted.lanAllowlist || []);
      } catch { /* ignore */ }
    })();
  }, []);

  // ── UDP discovery ──────────────────────────────────────────────────────
  useEffect(() => {
    const api: any = (window as any).electronAPI;
    api?.deviceDiscoveryStart?.();
    api?.deviceList?.().then((r: any) => {
      if (r?.ok) setDevices(r.devices || []);
    });
    api?.onDeviceFound?.((d: Device) => {
      setDevices((prev) => {
        const idx = prev.findIndex((x) => x.key === d.key);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = d;
          return next;
        }
        return [...prev, d];
      });
    });
    api?.onDeviceLost?.((d: { key: string }) => {
      setDevices((prev) => prev.filter((x) => x.key !== d.key));
      setConnectedMap((prev) => (prev[d.key] ? { ...prev, [d.key]: false } : prev));
    });
    return () => {
      api?.deviceDiscoveryStop?.();
    };
  }, []);

  // /api/status 只返回 capabilities；display 的 plugged/blanked 需要额外查一次。
  const loadStatus = useCallback(
    async (host: string, port: number) => {
      const api: any = (window as any).electronAPI;
      const r = await api.deviceStatus(host, port, token);
      if (!r || !r.ok) return r;
      let st = r.result;
      try {
        const d = await api.deviceCommand(host, port, token, 'device:display:status', {});
        if (d && d.ok && d.result) {
          st = { ...st, caps: { ...st.caps, display: { ...(st.caps?.display || {}), ...d.result } } };
        }
      } catch {
        /* device without display backend */
      }
      try {
        const u = await api.deviceCommand(host, port, token, 'device:usb:status', {});
        if (u && u.ok && u.result) {
          st = { ...st, caps: { ...st.caps, usb: { ...(st.caps?.usb || {}), ...u.result } } };
        }
      } catch {
        /* device without usb backend */
      }
      return { ok: true, result: st };
    },
    [token],
  );

  const connect = useCallback(
    async (dev: Device) => {
      setOpenTabs((prev) => {
        const idx = prev.findIndex((d) => d.key === dev.key);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = dev;
          return next;
        }
        return [...prev, dev];
      });
      setActiveKey(dev.key);
      useWorkspaceStore.getState().activate(DEVICE_KEY_PREFIX + dev.key);
      if (useUiStore.getState().layoutPreset === 'omni') {
        useUiStore.getState().setActiveView({ kind: 'session', key: DEVICE_KEY_PREFIX + dev.key });
      }
      const api: any = (window as any).electronAPI;
      // Persist an explicitly entered token in the OS keychain before connecting.
      if (token && api?.deviceTokenSet) {
        try {
          const saved = await api.deviceTokenSet(token);
          if (saved?.ok) setHasStoredToken(!!saved.hasToken);
        } catch { /* ignore */ }
      }
      const r = await loadStatus(dev.host, dev.port);
      if (r && r.ok) {
        setStatusMap((prev) => ({ ...prev, [dev.key]: r.result || emptyStatus }));
        setConnectedMap((prev) => ({ ...prev, [dev.key]: true }));
        api.deviceSubscribe?.(dev.host, dev.port, token);
        notify(true, `已连接 ${dev.name}`);
      } else {
        setStatusMap((prev) => ({ ...prev, [dev.key]: emptyStatus }));
        setConnectedMap((prev) => ({ ...prev, [dev.key]: false }));
        notify(false, r?.error || '连接失败，检查 token');
      }
    },
    [token, loadStatus, notify],
  );

  const activateTab = useCallback((key: string) => {
    setActiveKey(key);
    useWorkspaceStore.getState().activate(DEVICE_KEY_PREFIX + key);
    if (useUiStore.getState().layoutPreset === 'omni') {
      useUiStore.getState().setActiveView({ kind: 'session', key: DEVICE_KEY_PREFIX + key });
    }
  }, []);

  const closeTab = useCallback((key: string) => {
    const api: any = (window as any).electronAPI;
    api?.deviceUnsubscribe?.(key);
    const wasActive = activeKey === key;
    const next = openTabsRef.current.filter((d) => d.key !== key);
    setOpenTabs(next);
    setActiveKey((cur) => (cur === key ? (next.length ? next[next.length - 1].key : '') : cur));
    if (wasActive && next.length) {
      useWorkspaceStore.getState().activate(DEVICE_KEY_PREFIX + next[next.length - 1].key);
    }
    if (useUiStore.getState().layoutPreset === 'omni') {
      const nextKey = next.length ? next[next.length - 1].key : null;
      if (nextKey) {
        useUiStore.getState().setActiveView({ kind: 'session', key: DEVICE_KEY_PREFIX + nextKey });
      } else {
        const av = useUiStore.getState().activeView;
        if (av !== 'home' && av.kind === 'session' && av.key === DEVICE_KEY_PREFIX + key) {
          useUiStore.getState().setActiveView('home');
        }
      }
    }
    setStatusMap((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
    setConnectedMap((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
  }, [activeKey]);

  useEffect(() => {
    deviceTabBridge.close = closeTab;
  }, [closeTab]);

  const refreshStatus = useCallback(async () => {
    const dev = openTabsRef.current.find((d) => d.key === activeKey);
    if (!dev) return;
    const r = await loadStatus(dev.host, dev.port);
    if (r && r.ok) {
      setStatusMap((prev) => ({ ...prev, [dev.key]: r.result || emptyStatus }));
      setConnectedMap((prev) => ({ ...prev, [dev.key]: true }));
    } else {
      setConnectedMap((prev) => ({ ...prev, [dev.key]: false }));
      notify(false, r?.error || '连接失败');
    }
  }, [activeKey, loadStatus, notify]);

  const refreshDiscovery = useCallback(async () => {
    const api: any = (window as any).electronAPI;
    await api?.deviceDiscoveryStop?.();
    await api?.deviceDiscoveryStart?.();
    const r = await api?.deviceList?.();
    if (r?.ok) setDevices(r.devices || []);
  }, []);

  const statusOf = useCallback((key: string) => statusMap[key] || emptyStatus, [statusMap]);
  const connectedOf = useCallback((key: string) => Boolean(connectedMap[key]), [connectedMap]);

  const selected = useMemo(
    () => openTabs.find((d) => d.key === activeKey) || null,
    [openTabs, activeKey],
  );

  const value = useMemo(
    () => ({
      devices,
      openTabs,
      activeKey,
      selected,
      token,
      setToken,
      connected: Boolean(connectedMap[activeKey]),
      status: statusMap[activeKey] || emptyStatus,
      statusOf,
      connectedOf,
      connect,
      activateTab,
      closeTab,
      refreshStatus,
      refreshDiscovery,
      notify,
      trustedHosts,
      pairDevice,
    }),
    [
      devices, openTabs, activeKey, selected, token, connectedMap, statusMap,
      statusOf, connectedOf, connect, activateTab, closeTab, refreshStatus,
      refreshDiscovery, notify, trustedHosts, pairDevice,
    ],
  );

  return (
    <DeviceContext.Provider value={value}>
      {children}
      {toast && (
        <div
          style={{
            position: 'fixed',
            bottom: 52,
            right: 24,
            padding: '10px 14px',
            borderRadius: 8,
            fontSize: 12,
            color: '#fff',
            background: toast.ok ? c.success : c.error,
            boxShadow: '0 8px 28px rgba(0,0,0,0.4)',
            zIndex: 200,
            display: 'flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          {toast.ok ? <Check size={13} /> : <X size={13} />}
          {toast.text}
        </div>
      )}
    </DeviceContext.Provider>
  );
}
