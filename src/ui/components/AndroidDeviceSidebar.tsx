/**
 * AndroidDeviceSidebar — Android 页的全局左栏(核心:扫描设备)
 *
 * 与 SSH/FTP 左栏同一范式:标题栏(sidebarHeader)+ 扫描主操作(全宽主按钮)
 * + 统一列表项(圆点状态 / hover 高亮 / 整行点击即连接)。数据全部来自
 * androidStore(与右内容区 AndroidPage 共享),会话标签在全局标签栏。
 *
 *   [ANDROID                              +手动IP]
 *   [  局域网发现  ]   ← 扫描主入口(全宽)
 *   [ 刷新adb ] [✓自动扫描]
 *   本机 IP chips / 扫描进度
 *   发现结果 ▸ USB 设备 ▸ WiFi 已配对(统一列表项,点击连接)
 *   手动IP 连接(展开)
 *   错误条
 */
import React, { useEffect, useState } from 'react';
import { useTheme, textColorForBg } from '../themes';
import { RefreshCw, Wifi, Cable, Plus, AlertTriangle, Smartphone, Loader, Search } from 'lucide-react';
import type { AndroidDevice } from '../types';
import { useAndroidStore } from '../store/androidStore';

export const AndroidDeviceSidebar: React.FC = () => {
  const { theme, styles } = useTheme();
  const colors = theme.colors;
  const whiteTxt = (bg: string) => textColorForBg(bg);
  const [manualIpOpen, setManualIpOpen] = useState(false);

  // ── store 订阅 ──
  const usbDevices = useAndroidStore(s => s.usbDevices);
  const networkDevices = useAndroidStore(s => s.networkDevices);
  const lanDiscoveredDevices = useAndroidStore(s => s.lanDiscoveredDevices);
  const lanScanning = useAndroidStore(s => s.lanScanning);
  const lanScanProgress = useAndroidStore(s => s.lanScanProgress);
  const localIps = useAndroidStore(s => s.localIps);
  const scanning = useAndroidStore(s => s.scanning);
  const refreshingDevices = useAndroidStore(s => s.refreshingDevices);
  const connecting = useAndroidStore(s => s.connecting);
  const connectingId = useAndroidStore(s => s.connectingId);
  const error = useAndroidStore(s => s.error);
  const autoScan = useAndroidStore(s => s.autoScan);
  const manualIp = useAndroidStore(s => s.manualIp);
  const tabs = useAndroidStore(s => s.tabs);
  const setManualIp = useAndroidStore(s => s.setManualIp);
  const toggleAutoScan = useAndroidStore(s => s.toggleAutoScan);
  const scanDevices = useAndroidStore(s => s.scanDevices);
  const refreshDevices = useAndroidStore(s => s.refreshDevices);
  const handleLanDiscovery = useAndroidStore(s => s.handleLanDiscovery);
  const backgroundScan = useAndroidStore(s => s.backgroundScan);
  const manualConnect = useAndroidStore(s => s.manualConnect);
  const connect = useAndroidStore(s => s.connect);

  // ── 自动扫描:开启即扫一次,轮询时标题旁显示小圈(不闪主按钮/进度条);
  // 完成后按结果自调度(有设备 30s / 无设备 5s),扫描结果成功替换、失败保留,
  // 所以设备会一直显示直到确认不可达(成功空结果)才清除。 ──
  useEffect(() => {
    if (!autoScan) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (cancelled) return;
      await backgroundScan();
      if (cancelled) return;
      const n = useAndroidStore.getState().lanDiscoveredDevices.length;
      timer = setTimeout(tick, n > 0 ? 30000 : 5000);
    };
    tick();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [autoScan, backgroundScan]);

  // ADB 设备增删/状态变化(main 进程 1s 轮询,变化才推送)→ 静默刷新设备列表,
  // 插拔设备不用等局域网自动扫描(30s)才能看到。
  useEffect(() => {
    const api = window.electronAPI as any;
    if (!api?.onAdbStatusChanged) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = api.onAdbStatusChanged(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { scanDevices(true).catch(() => { /* ignore */ }); }, 150);
    });
    return () => {
      if (timer) clearTimeout(timer);
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [scanDevices]);

  // 兜底轮询:tracker 长连接漏推/僵死时,每 3s 拉一次主进程快照。
  // 只有设备集合或状态变化才重新跑 scanDevices,避免无谓的 adb 调用。
  useEffect(() => {
    const api = window.electronAPI as any;
    if (!api?.adbGetStatus) return;
    let cancelled = false;
    let lastKey: string | null = null;
    const tick = async () => {
      try {
        const devices = await api.adbGetStatus();
        if (cancelled) return;
        const key = (Array.isArray(devices) ? devices : [])
          .map((d: any) => `${d.id}/${d.state}`)
          .join('|');
        // 首次快照由进入页面的 refreshDevices 负责,这里只记录基线
        if (lastKey === null) { lastKey = key; return; }
        if (key !== lastKey) {
          lastKey = key;
          scanDevices(true).catch(() => { /* ignore */ });
        }
      } catch { /* ignore */ }
    };
    const timer = setInterval(tick, 3000);
    tick();
    return () => { cancelled = true; clearInterval(timer); };
  }, [scanDevices]);

  // 初始加载 / 每次进入 Android 页面:本机 IP + 全量校验设备列表。
  // 不依赖自动扫描开关:进入页面先检查一遍当前显示的设备,失效的会被替换/清空,
  // 然后自动轮询再按结果继续刷新。
  useEffect(() => {
    try {
      window.electronAPI?.androidGetLocalIp?.().then(r => {
        if (r.ok && r.ips) useAndroidStore.setState({ localIps: r.ips });
      }).catch(() => { /* ignore */ });
    } catch { /* ignore */ }
    refreshDevices().catch(() => { /* ignore */ });
  }, [refreshDevices]);

  const discoveredCount = lanDiscoveredDevices.filter(d => d.status === 'discovered').length;
  const unauthorizedCount = lanDiscoveredDevices.filter(d => d.status === 'unauthorized').length;

  // 设备是否已在会话中(绿点:已连接)
  const isConnected = (deviceId: string) => tabs.some(t => t.deviceId === deviceId);

  /** 统一列表项(与 SSH/Serial 侧栏列表完全一致):圆角高亮块 + 左右 8px 留白 */
  const renderRow = (device: AndroidDevice, opts: {
    dot: string;
    name: string;
    sub?: string;
    hint?: string;
    hintColor?: string;
    disabled?: boolean;
    onClick: () => void;
  }) => {
    const active = isConnected(device.id);
    return (
      <div
        key={device.id}
        data-testid={`android-sidebar-device-${device.id}`}
        role="listitem"
        onClick={opts.disabled ? undefined : opts.onClick}
        className="fade-up"
        style={{
          display: 'flex', alignItems: 'center', gap: 10, margin: '2px 8px',
          padding: '8px 10px', cursor: 'pointer', borderRadius: theme.radius.md,
          backgroundColor: active ? colors.bgSelected : 'transparent',
          border: `1px solid ${active ? colors.primary + '40' : 'transparent'}`,
          opacity: opts.disabled ? 0.6 : (device.status === 'disconnected' ? 0.5 : 1),
          transition: 'background-color 0.12s, border-color 0.12s',
        }}
        onMouseEnter={e => { if (!active && !opts.disabled) e.currentTarget.style.backgroundColor = colors.bgHover; }}
        onMouseLeave={e => { if (!active && !opts.disabled) e.currentTarget.style.backgroundColor = 'transparent'; }}
      >
        <div style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, backgroundColor: opts.dot, boxShadow: opts.dot === colors.success ? `0 0 6px ${colors.success}aa` : 'none' }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{opts.name}</div>
          {opts.sub && <div style={{ fontSize: 11, color: colors.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, marginTop: 1 }}>{opts.sub}</div>}
        </div>
        {opts.hint && (
          <span style={{ fontSize: 10, color: opts.hintColor || colors.success, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            {opts.hint}
          </span>
        )}
        {connectingId === device.id && <span style={{ fontSize: 10, color: colors.textSecondary, flexShrink: 0 }}>...</span>}
      </div>
    );
  };

  const sectionTitle = (icon: React.ReactNode, text: string, badge?: React.ReactNode) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '10px 12px 4px', fontSize: 11, color: colors.textSecondary, fontWeight: 500, overflow: 'hidden', whiteSpace: 'nowrap' as const }}>
      <span style={{ display: 'inline-flex', flexShrink: 0 }}>{icon}</span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{text}</span>
      {badge && <span style={{ flexShrink: 0 }}>{badge}</span>}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* 标题栏(与 SSH 一致的 16px 左右内边距) */}
      <div style={{ ...styles.sidebarHeader, padding: '0 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span style={styles.sidebarTitle}>Android</span>
          {refreshingDevices && (
            <Loader
              size={12}
              style={{ animation: 'spin 1s linear infinite', color: colors.primary, flexShrink: 0 }}
            />
          )}
        </div>
        <button data-testid="android-sidebar-manual-toggle" style={styles.buttonAdd} onClick={() => setManualIpOpen(o => !o)} title="手动IP连接">
          <Plus size={13} style={{ verticalAlign: 'middle' }} /> {manualIpOpen ? '收起' : '手动IP'}
        </button>
      </div>

      {/* 扫描操作区(核心) */}
      <div style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6, borderBottom: `1px solid ${colors.border}` }}>
        <button
          data-testid="android-sidebar-lan-scan"
          onClick={handleLanDiscovery}
          disabled={lanScanning}
          style={{
            ...styles.buttonPrimary,
            width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            background: lanScanning ? colors.textTertiary : colors.success,
            color: whiteTxt(lanScanning ? colors.textTertiary : colors.success),
          }}
        >
          {lanScanning ? <><Loader size={13} style={{ animation: 'spin 1s linear infinite' }} /> 扫描中...</> : <><Search size={13} style={{ verticalAlign: 'middle' }} /> 局域网发现</>}
        </button>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button
            data-testid="android-sidebar-refresh"
            onClick={() => scanDevices()}
            disabled={scanning}
            style={{ ...styles.buttonSecondary, flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
          >
            <RefreshCw size={12} style={{ verticalAlign: 'middle' }} /> {scanning ? '...' : '刷新 adb'}
          </button>
          <label title="自动扫描:无设备 5 秒 / 有设备 30 秒;扫描时标题旁会显示小圈" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: colors.textSecondary, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}>
            <input data-testid="android-sidebar-autoscan" type="checkbox" checked={autoScan} onChange={e => toggleAutoScan(e.target.checked)} style={{ margin: 0 }} />
            自动扫描
          </label>
        </div>
      </div>

      {/* 更新提示:进入页面 / 自动轮询时显示,明确告诉用户列表正在刷新 */}
      {refreshingDevices && !lanScanning && (
        <div style={{ padding: '4px 12px', borderBottom: `1px solid ${colors.border}`, fontSize: 11, color: colors.primary, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Loader size={11} style={{ animation: 'spin 1s linear infinite' }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>正在更新设备列表...</span>
        </div>
      )}

      {/* 本机 IP */}
      {localIps.length > 0 && (
        <div style={{ padding: '6px 12px', borderBottom: `1px solid ${colors.border}`, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
          <span style={{ fontSize: 10, color: colors.textTertiary, marginRight: 2 }}>IP</span>
          {localIps.map((iface, i) => (
            <span key={i} style={{ fontSize: 10, color: colors.primary, background: colors.bgTertiary, padding: '1px 6px', borderRadius: 3 }} title={`${iface.name} (${iface.netmask})`}>
              {iface.ip}
            </span>
          ))}
        </div>
      )}

      {/* 扫描进度 */}
      {lanScanProgress && (
        <div style={{ padding: '4px 12px', borderBottom: `1px solid ${colors.border}`, fontSize: 11, color: colors.primary, display: 'flex', alignItems: 'center', gap: 6 }}>
          {lanScanning && <Loader size={11} style={{ animation: 'spin 1s linear infinite' }} />}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lanScanProgress}</span>
        </div>
      )}

      {/* 设备列表(统一列表项样式) */}
      <div style={styles.sidebarContent}>
        {/* 发现的设备 */}
        {lanDiscoveredDevices.length > 0 && (
          <div style={{ marginBottom: 4 }}>
            {sectionTitle(
              <Plus size={11} style={{ verticalAlign: 'middle' }} />,
              '发现的设备',
              <span style={{ fontSize: 10, background: colors.success, color: '#fff', padding: '0 6px', borderRadius: 8 }}>{discoveredCount}</span>
            )}
            {lanDiscoveredDevices.map(d => renderRow(d, {
              dot: d.status === 'unauthorized' ? colors.error : colors.success,
              name: d.model || (d.type === 'network' ? 'Android 设备' : 'Unknown'),
              sub: d.ip && d.port ? `${d.ip}:${d.port}` : d.id,
              hint: d.status === 'unauthorized' ? '待授权' : '点击连接',
              hintColor: d.status === 'unauthorized' ? colors.error : colors.success,
              disabled: d.status === 'unauthorized',
              onClick: () => connect(d),
            }))}
          </div>
        )}

        {/* USB 设备 */}
        {usbDevices.length > 0 && (
          <div style={{ marginBottom: 4 }}>
            {sectionTitle(<Cable size={11} style={{ verticalAlign: 'middle' }} />, `USB 设备 (${usbDevices.length})`)}
            {usbDevices.map(d => renderRow(d, {
              dot: isConnected(d.id) ? colors.success : colors.textTertiary,
              name: d.model || 'Unknown',
              sub: d.serial || d.id,
              hint: isConnected(d.id) ? '已连接' : undefined,
              onClick: () => connect(d),
            }))}
          </div>
        )}

        {/* WiFi 已配对 */}
        {networkDevices.length > 0 && (
          <div style={{ marginBottom: 4 }}>
            {sectionTitle(<Wifi size={11} style={{ verticalAlign: 'middle' }} />, `WiFi 已配对 (${networkDevices.length})`)}
            {networkDevices.map(d => renderRow(d, {
              dot: isConnected(d.id) ? colors.success : colors.textTertiary,
              name: d.model || 'Android 设备',
              sub: d.ip && d.port ? `${d.ip}:${d.port}` : d.id,
              hint: isConnected(d.id) ? '已连接' : undefined,
              onClick: () => connect(d),
            }))}
          </div>
        )}

        {/* 空态 */}
        {usbDevices.length === 0 && networkDevices.length === 0 && lanDiscoveredDevices.length === 0 && !scanning && !lanScanning && !refreshingDevices && (
          <div style={{ textAlign: 'center', color: colors.textTertiary, padding: '24px 16px' }}>
            <Smartphone size={36} style={{ marginBottom: 10, opacity: 0.4 }} />
            <div style={{ fontSize: 13, marginBottom: 4, color: colors.textSecondary }}>未发现设备</div>
            <div style={{ fontSize: 11, lineHeight: 1.6 }}>
              1. 点上方「局域网发现」扫描同网段设备<br />
              2. 或 USB 连接并开启调试
            </div>
          </div>
        )}

        {/* 手动 IP 连接(标题栏 + 展开) */}
        {manualIpOpen && (
          <div style={{ padding: '10px 12px', borderTop: `1px solid ${colors.border}`, marginTop: 4 }}>
            <div style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
              <Plus size={11} style={{ verticalAlign: 'middle' }} /> 手动IP连接
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                data-testid="android-sidebar-manual-ip"
                aria-label="手动 IP"
                value={manualIp}
                onChange={e => setManualIp(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && manualConnect()}
                placeholder="192.0.2.100:5555"
                style={{ ...styles.input, flex: 1, minWidth: 0 }}
              />
              <button
                data-testid="android-sidebar-manual-connect"
                onClick={manualConnect}
                disabled={connecting || !manualIp.trim()}
                style={{ ...styles.buttonPrimary, flexShrink: 0, background: connecting || !manualIp.trim() ? colors.textTertiary : colors.success }}
              >
                {connecting ? '...' : '连接'}
              </button>
            </div>
            <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 4 }}>输入IP:端口,默认 :5555</div>
          </div>
        )}
      </div>

      {/* 错误条 */}
      {error && (
        <div data-testid="android-sidebar-error" role="alert" style={{ padding: '6px 12px', background: colors.bgTertiary, borderTop: `1px solid ${colors.error}`, fontSize: 11, color: colors.error, display: 'flex', alignItems: 'center', gap: 5 }}>
          <AlertTriangle size={11} style={{ verticalAlign: 'middle', flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{error}</span>
        </div>
      )}
    </div>
  );
};

export default AndroidDeviceSidebar;
