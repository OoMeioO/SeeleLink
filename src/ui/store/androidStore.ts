/**
 * androidStore.ts — Android 设备的唯一数据源(zustand)
 *
 * 接管原 AndroidPage 的全部状态:设备发现(ADB 列表 / LAN 发现 / USB /
 * 手动 IP / 自动扫描)与会话(已连接设备 tabs + 截图 + 刷新间隔)。
 * 左栏(AndroidDeviceSidebar)与右内容区(AndroidPage)都从本 store 读写;
 * App 通过订阅把 sessions 镜像进 workspaceStore(全局标签栏)。
 */
import { create } from 'zustand';
import type { AndroidDevice } from '../types';
import { syncTabsWithDevices } from './androidTabs';

export interface AndroidConnTab {
  id: string;
  deviceId: string;
  device: AndroidDevice;
  screenshot?: string;
  /** 设备是否仍在线(adb devices 里有且 state=device);掉线置 false,重新插上自动恢复 */
  connected?: boolean;
  /** scrcpy 实时投屏是否已启动 */
  streaming?: boolean;
  streamError?: string;
  videoWidth?: number;
  videoHeight?: number;
  videoFps?: number;
  streamDeviceName?: string;
}

export interface NetworkInterface {
  name: string;
  ip: string;
  netmask: string;
  mac: string;
}

function isNetworkDevice(deviceId: string): boolean {
  return deviceId.includes(':') || deviceId.includes('._adb-tls-connect._tcp');
}

// 从 adb devices -l 单行解析设备信息
function parseDeviceInfo(line: string): Partial<AndroidDevice> {
  const info: Partial<AndroidDevice> = { status: 'connected' };

  const modelMatch = line.match(/model:(\S+)/);
  if (modelMatch) info.model = modelMatch[1].replace(/_/g, ' ');

  const productMatch = line.match(/product:(\S+)/);
  if (productMatch) info.product = productMatch[1];

  const deviceMatch = line.match(/device:(\S+)/);
  if (deviceMatch) {
    if (deviceMatch[1] === 'unauthorized') {
      info.status = 'unauthorized';
    } else if (deviceMatch[1] === 'offline') {
      info.status = 'disconnected';
    }
  }

  const usbMatch = line.match(/usb:([^\s]+)/);
  if (usbMatch) info.serial = usbMatch[1];

  return info;
}

async function execAdbRaw(args: string[]): Promise<string> {
  if (!window.electronAPI?.execAdb) return Promise.reject(new Error('execAdb not available'));
  try {
    const result = await window.electronAPI.execAdb(args);
    if (result.ok) return result.stdout || '';
    throw new Error(result.error || result.stderr || `exit code ${result.code}`);
  } catch (e: any) {
    throw new Error(e.message || 'adb command failed');
  }
}

interface AndroidState {
  // ── 发现区 ──
  usbDevices: AndroidDevice[];
  networkDevices: AndroidDevice[];
  lanDiscoveredDevices: AndroidDevice[];
  lanScanning: boolean;
  lanScanProgress: string;
  localIps: NetworkInterface[];
  scanning: boolean;
  connecting: boolean;
  connectingId: string | null;
  error: string;
  autoScan: boolean;
  manualIp: string;

  // ── 会话区(已连接的设备标签) ──
  tabs: AndroidConnTab[];
  activeTabId: string | null;
  loading: boolean;
  refreshInterval: number; // 0 = 不自动刷新

  // ── actions ──
  setManualIp: (v: string) => void;
  setRefreshInterval: (v: number) => void;
  toggleAutoScan: (on: boolean) => void;
  scanDevices: (quiet?: boolean) => Promise<void>;
  handleLanDiscovery: () => Promise<void>;
  backgroundScan: () => Promise<void>;
  manualConnect: () => Promise<void>;
  connect: (device: AndroidDevice) => Promise<void>;
  refreshPageInfo: (tab: AndroidConnTab | null, quiet?: boolean, force?: boolean) => Promise<void>;
  /** 启动 scrcpy 实时投屏(失败时保留截图轮询兜底) */
  startStream: (tabId: string) => Promise<void>;
  /** 停止实时投屏 */
  stopStream: (tabId: string) => Promise<void>;
  /** 更新投屏统计(fps/分辨率) */
  setStreamStats: (tabId: string, stats: { fps: number; width: number; height: number }) => void;
  activateTab: (tabId: string | null) => void;
  disconnectTab: (tabId: string) => void;
  /** main 进程 adb 设备列表推送 → 同步已打开会话的在线状态(掉线断开/回插恢复) */
  syncAdbDevices: (devices: Array<{ id: string; state: string }>) => void;
  execAdb: (args: string[]) => Promise<string>;
}

export const useAndroidStore = create<AndroidState>((set, get) => {
  const execAdb = async (args: string[]): Promise<string> => execAdbRaw(args);

  async function getDeviceProperties(deviceId: string): Promise<Partial<AndroidDevice>> {
    try {
      const modelOut = await execAdb(['-s', deviceId, 'shell', 'getprop', 'ro.product.model']);
      const manufacturerOut = await execAdb(['-s', deviceId, 'shell', 'getprop', 'ro.product.manufacturer']);
      const versionOut = await execAdb(['-s', deviceId, 'shell', 'getprop', 'ro.build.version.release']);
      return {
        model: modelOut.trim() || undefined,
        manufacturer: manufacturerOut.trim() || undefined,
        version: versionOut.trim() || undefined,
      };
    } catch {
      return {};
    }
  }

  async function fetchLocalIps() {
    if (!window.electronAPI?.androidGetLocalIp) return;
    try {
      const result = await window.electronAPI.androidGetLocalIp();
      if (result.ok && result.ips) set({ localIps: result.ips });
    } catch { /* ignore */ }
  }

  // 截图刷新(quiet=true 用于后台自动刷新,避免 spinner 抖动)
  // force=true: 即使用户正在实时投屏,也强制取一张(「保存截图」/手动 Refresh)
  async function refreshPageInfo(tab: AndroidConnTab | null, quiet = false, force = false) {
    if (!tab) return;
    if (tab.connected === false) return; // 设备已掉线,不再发截图请求
    if (tab.streaming && !force) return; // 实时投屏期间不做 1s 截图轮询
    if (!quiet) set({ loading: true });
    try {
      const result = await window.electronAPI.execAdbScreenshot(tab.deviceId);
      const screenshot = result.ok ? result.screenshot || '' : '';
      set(s => ({ tabs: s.tabs.map(t => (t.id === tab.id ? { ...t, screenshot } : t)) }));
    } catch (e: any) {
      console.error('Page info error:', e);
    } finally {
      if (!quiet) set({ loading: false });
    }
  }

  // ── scrcpy 实时投屏 ─────────────────────────────────────────
  async function startStream(tabId: string) {
    const tab = get().tabs.find(t => t.id === tabId);
    if (!tab || tab.connected === false || tab.streaming) return;
    const api = window.electronAPI;
    if (!api?.androidStreamStart) return;

    try {
      const r = await api.androidStreamStart(tab.deviceId, {
        maxSize: 1920,
        maxFps: 60,
        videoBitRate: 8000000,
      });
      if (r.ok) {
        set(s => ({
          tabs: s.tabs.map(t => (t.id === tabId
            ? { ...t, streaming: true, streamError: undefined, videoWidth: r.width, videoHeight: r.height, streamDeviceName: r.deviceName }
            : t)),
        }));
      } else {
        set(s => ({
          tabs: s.tabs.map(t => (t.id === tabId
            ? { ...t, streaming: false, streamError: r.error || '投屏启动失败' }
            : t)),
        }));
      }
    } catch (e: any) {
      set(s => ({
        tabs: s.tabs.map(t => (t.id === tabId
          ? { ...t, streaming: false, streamError: e.message || '投屏启动失败' }
          : t)),
      }));
    }
  }

  async function stopStream(tabId: string) {
    const tab = get().tabs.find(t => t.id === tabId);
    if (!tab) return;
    set(s => ({ tabs: s.tabs.map(t => (t.id === tabId ? { ...t, streaming: false } : t)) }));
    try {
      await window.electronAPI?.androidStreamStop?.(tab.deviceId);
    } catch { /* ignore */ }
  }

  function setStreamStats(tabId: string, stats: { fps: number; width: number; height: number }) {
    set(s => ({
      tabs: s.tabs.map(t => (t.id === tabId
        ? { ...t, videoFps: stats.fps, videoWidth: stats.width || t.videoWidth, videoHeight: stats.height || t.videoHeight }
        : t)),
    }));
  }

  // 扫描 USB + WiFi 已配对设备
  // quiet=true:后台静默刷新(不点亮"扫描中"spinner),用于 adb 设备增删事件
  async function scanDevices(quiet = false) {
    if (!quiet) set({ scanning: true, error: '' });
    try {
      const output = await execAdb(['devices', '-l']);
      const usbList: AndroidDevice[] = [];
      const networkList: AndroidDevice[] = [];

      const lines = output.split('\n').filter((l: string) => l.trim() && !l.includes('List of devices'));

      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 2) continue;

        const deviceId = parts[0];
        const status = parts[1];
        if (status !== 'device' && status !== 'unauthorized' && status !== 'offline') continue;

        // 已在 LAN 发现列表的不重复出现
        const alreadyDiscovered = get().lanDiscoveredDevices.some(d => d.id === deviceId);
        const isNetwork = isNetworkDevice(deviceId);
        const baseInfo = parseDeviceInfo(line);

        const device: AndroidDevice = {
          id: deviceId,
          type: isNetwork ? 'network' : 'usb',
          status: baseInfo.status || 'connected',
          model: baseInfo.model,
          manufacturer: baseInfo.manufacturer,
          product: baseInfo.product,
          serial: baseInfo.serial,
        };

        const ipPortMatch = deviceId.match(/^(\d+\.\d+\.\d+\.\d+):(\d+)$/);
        if (isNetwork && ipPortMatch) {
          device.ip = ipPortMatch[1];
          device.port = parseInt(ipPortMatch[2], 10);
        } else if (isNetwork && deviceId.includes('._adb-tls-connect._tcp')) {
          device.ip = deviceId;
        }

        if (alreadyDiscovered) continue;

        if (isNetwork) networkList.push(device);
        else usbList.push(device);
      }

      set({ usbDevices: usbList, networkDevices: networkList });
    } catch (e: any) {
      console.error('Scan error:', e);
      if (!quiet) set({ error: '扫描失败: ' + e.message });
    } finally {
      if (!quiet) set({ scanning: false });
    }
  }

  // LAN 发现:扫描本地网段开放 5555 端口的 Android 设备
  // 注意:开始新一轮扫描时不清空上次结果(否则扫描期间用户看不到原有的可连设备);
  // 扫描成功后整体替换(失联设备自然消失),仅扫描失败/无本机IP时保留旧列表。
  // quiet=true(自动扫描):完全不碰 lanScanning/lanScanProgress/error(后台静默,按钮不闪"扫描中");
  // quiet=false(手动点击局域网发现):保留完整进度反馈。
  async function doLanScan(quiet: boolean) {
    const setProgress = (msg: string) => { if (!quiet) set({ lanScanProgress: msg }); };
    const setFail = (msg: string) => { if (!quiet) set({ error: msg, lanScanProgress: '' }); };

    try {
      const localIpResult = await window.electronAPI?.androidGetLocalIp();
      if (!localIpResult?.ok || !localIpResult.ips?.length) {
        setFail('未找到本机IP，请确保已连接网络');
        return;
      }
      set({ localIps: localIpResult.ips });
      setProgress(localIpResult.ips.length > 1
        ? `发现 ${localIpResult.ips.length} 个网卡，逐一扫描...`
        : `正在扫描 ${localIpResult.ips[0].ip} 所在网段...`);

      const result = await window.electronAPI?.androidScanNetwork({ timeout: 2000 });

      if (!result?.ok) {
        setFail(result?.error || '扫描失败');
        return;
      }

      if (!result.devices || result.devices.length === 0) {
        // 扫描成功但没有新发现 → 旧发现设备已失联,清空
        set({
          lanDiscoveredDevices: [],
          lanScanProgress: quiet ? '' : `扫描完成，未发现Android设备 (扫描了 ${result.scanned || 0} 个IP)`,
        });
        return;
      }

      const pairedIps = new Set(
        get().networkDevices
          .filter(d => d.ip)
          .map(d => `${d.ip}:${d.port || 5555}`)
      );

      const filtered = result.devices.filter(d => !pairedIps.has(d.id));

      const discovered = filtered
        .filter(d => d.status === 'discovered')
        .map(d => ({
          id: d.id,
          type: 'network' as const,
          ip: d.ip,
          port: d.port,
          status: 'discovered' as const,
          model: d.model,
          manufacturer: d.manufacturer,
          version: d.version,
        }));

      const unauthorized = filtered
        .filter(d => d.status === 'unauthorized')
        .map(d => ({
          id: d.id,
          type: 'network' as const,
          ip: d.ip,
          port: d.port,
          status: 'unauthorized' as const,
          model: d.model || d.ip,
          error: d.error,
        }));

      const all = [...discovered, ...unauthorized];
      const dCount = discovered.length;
      const uCount = unauthorized.length;
      let msg = `扫描完成`;
      if (dCount > 0) msg += `，发现 ${dCount} 台Android设备`;
      if (uCount > 0) msg += `${dCount > 0 ? '，' : ''}另有 ${uCount} 台待授权`;
      msg += ` (扫描了 ${result.scanned || 0} 个IP)`;

      set({ lanDiscoveredDevices: all, lanScanProgress: quiet ? '' : msg });
    } catch (e: any) {
      setFail('扫描异常: ' + e.message);
    }
  }

  let lanScanBusy = false; // 手动/自动扫描共用防重入(模块级,避免引用时序问题)

  async function handleLanDiscovery() {
    if (lanScanBusy) return;
    lanScanBusy = true;
    set({ lanScanning: true, lanScanProgress: '正在获取本机IP...', error: '' });
    try {
      await doLanScan(false);
    } finally {
      set({ lanScanning: false });
      lanScanBusy = false;
    }
  }

  /** 后台静默扫描(自动扫描调度用):不碰界面反馈状态,只更新发现结果 */
  async function backgroundScan() {
    if (lanScanBusy) return;
    lanScanBusy = true;
    try {
      await doLanScan(true);
    } finally {
      lanScanBusy = false;
    }
  }

  // 连接网络设备(设备项按钮 / 手动 IP 都走这里)
  async function connect(device: AndroidDevice) {
    const ip = device.ip;
    const port = device.port || 5555;
    if (!ip) { set({ error: '设备没有 IP 地址' }); return; }

    set({ connecting: true, connectingId: `${ip}:${port}`, error: '' });

    try {
      await execAdb(['connect', `${ip}:${port}`]);
      await new Promise(r => setTimeout(r, 1000));
      const output = await execAdb(['devices', '-l']);

      const deviceId = `${ip}:${port}`;
      if (!output.includes(deviceId)) {
        throw new Error('连接失败，请确认设备已开启无线ADB');
      }

      const props = await getDeviceProperties(deviceId);
      const deviceFull: AndroidDevice = { id: deviceId, type: 'network', ip, port, status: 'connected', ...props };

      // 从发现列表移除已连接的设备
      set(s => ({ lanDiscoveredDevices: s.lanDiscoveredDevices.filter(d => d.id !== deviceId) }));

      const newTab: AndroidConnTab = { id: `android_${Date.now()}`, deviceId: deviceFull.id, device: deviceFull, connected: true };
      set(s => ({ tabs: [...s.tabs, newTab], activeTabId: newTab.id }));

      await refreshPageInfo(newTab);
      await scanDevices();
    } catch (e: any) {
      set({ error: '连接失败: ' + e.message });
    } finally {
      set({ connecting: false, connectingId: null });
    }
  }

  async function manualConnect() {
    const input = get().manualIp.trim();
    if (!input) return;

    let ip = input;
    let port = 5555;
    if (input.includes(':')) {
      const [parsedIp, parsedPort] = input.split(':');
      ip = parsedIp;
      port = parseInt(parsedPort, 10) || 5555;
    }

    await connect({ id: `${ip}:${port}`, type: 'network', ip, port, status: 'connected' });
    set({ manualIp: '' });
  }

  function disconnectTab(tabId: string) {
    const s = get();
    const tab = s.tabs.find(t => t.id === tabId);
    // 停掉实时投屏(先停流再删 tab)
    if (tab?.streaming) stopStream(tabId);
    // 后端会话注册断开(WebBridge 同步),本地 execAdb 连接不在后端跟踪
    try {
      if (tab && window.electronAPI?.androidDisconnect) window.electronAPI.androidDisconnect(tab.id);
    } catch { /* ignore */ }
    const tabs = s.tabs.filter(t => t.id !== tabId);
    const activeTabId = s.activeTabId === tabId ? (tabs.length ? tabs[tabs.length - 1].id : null) : s.activeTabId;
    set({ tabs, activeTabId });
  }

  /** main 进程 1s 轮询 adb 设备(变化才推送) → 会话在线状态跟随:
   *  - 设备从列表消失 / offline / unauthorized:tab 标记 connected=false、清截图
   *  - 设备重新出现且 state=device:自动恢复 connected=true(继续自动刷新)
   *  注意:不删除 tab,用户正在看的会话保留,只是明确显示"已断开"。 */
  function syncAdbDevices(devices: Array<{ id: string; state: string }>) {
    set(s => {
      const prevConnected = new Map(s.tabs.map(t => [t.id, t.connected]));
      const next = syncTabsWithDevices(s.tabs, devices);
      // 设备从掉线恢复 → 清掉上次的投屏错误, 允许自动重连
      const tabs = next.map(t => {
        if (prevConnected.get(t.id) === false && t.connected !== false && t.streamError) {
          return { ...t, streamError: undefined };
        }
        return t;
      });
      return tabs === s.tabs ? {} : { tabs };
    });
    // 掉线的会话停掉投屏(设备端 encoder / adb forward 释放)
    for (const tab of get().tabs) {
      if (tab.connected === false && tab.streaming) stopStream(tab.id);
    }
  }

  return {
    // 发现区初始
    usbDevices: [],
    networkDevices: [],
    lanDiscoveredDevices: [],
    lanScanning: false,
    lanScanProgress: '',
    localIps: [],
    scanning: false,
    connecting: false,
    connectingId: null,
    error: '',
    autoScan: localStorage.getItem('seelelink-adb-autoscan') === '1',
    manualIp: '',

    // 会话区初始
    tabs: [],
    activeTabId: null,
    loading: false,
    refreshInterval: 1000,

    setManualIp: (v) => set({ manualIp: v }),
    setRefreshInterval: (v) => set({ refreshInterval: v }),

    toggleAutoScan: (on) => {
      localStorage.setItem('seelelink-adb-autoscan', on ? '1' : '0');
      set({ autoScan: on });
    },

    scanDevices,
    handleLanDiscovery,
    backgroundScan,
    manualConnect,
    connect,
    refreshPageInfo,
    startStream,
    stopStream,
    setStreamStats,
    activateTab: (tabId) => set({ activeTabId: tabId }),
    disconnectTab,
    syncAdbDevices,
    execAdb,
  };
});