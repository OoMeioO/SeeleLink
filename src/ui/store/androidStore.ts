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
  /** 'scrcpy' (video+control) or 'screenrecord' (compat fallback video + control-only scrcpy) */
  streamMode?: string;
  streamQuality?: AndroidStreamQuality;
}

export type AndroidStreamQuality = 'smooth' | 'hd' | 'high';

export const ANDROID_STREAM_PRESETS: Record<AndroidStreamQuality, {
  label: string;
  maxSize: number;
  maxFps: number;
  videoBitRate: number;
}> = {
  smooth: { label: '流畅 720p30', maxSize: 1280, maxFps: 30, videoBitRate: 4000000 },
  hd: { label: '高清 1080p30', maxSize: 1920, maxFps: 30, videoBitRate: 6000000 },
  high: { label: '高帧 1080p60', maxSize: 1920, maxFps: 60, videoBitRate: 8000000 },
};

/** 默认画质: 0.1.7 起改回 720p30 流畅 (smooth); hd/high 仍作为可选预设保留 */
export const DEFAULT_STREAM_QUALITY: AndroidStreamQuality = 'smooth';

/**
 * 解析持久化的画质选择:
 * - 旧版本只在用户手动切换画质时才写入 `seelelink-android-quality`,
 *   从未写过默认值, 所以「键不存在/值非法」= 用户从未手动改过 → 使用当前默认 smooth;
 * - 已存在合法值 = 用户手动选过 → 原样保留(包括显式选过的 hd/high)。
 */
export function resolveStreamQuality(stored: string | null | undefined): AndroidStreamQuality {
  if (stored === 'smooth' || stored === 'hd' || stored === 'high') return stored;
  return DEFAULT_STREAM_QUALITY;
}

export function readStreamQuality(): AndroidStreamQuality {
  try {
    return resolveStreamQuality(localStorage.getItem('seelelink-android-quality'));
  } catch {
    return DEFAULT_STREAM_QUALITY;
  }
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

// 从 adb devices -l 单行解析设备信息(model/product/usb 字段)。
// 注意:`device:` 是设备代号(product device),不是 adb 连接状态;状态取第 2 列。
function parseDeviceInfo(line: string): Partial<AndroidDevice> {
  const info: Partial<AndroidDevice> = {};

  const modelMatch = line.match(/model:(\S+)/);
  if (modelMatch) info.model = modelMatch[1].replace(/_/g, ' ');

  const productMatch = line.match(/product:(\S+)/);
  if (productMatch) info.product = productMatch[1];

  const usbMatch = line.match(/usb:([^\s]+)/);
  if (usbMatch) info.serial = usbMatch[1];

  return info;
}

/** Parse `adb devices -l` output into AndroidDevice rows (pure, testable). */
export function parseAdbDevicesOutput(output: string): AndroidDevice[] {
  const devices: AndroidDevice[] = [];
  const lines = String(output || '').split(/\r?\n/)
    .filter((l: string) => l.trim() && !l.includes('List of devices'));
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const deviceId = parts[0];
    const state = parts[1];
    if (state !== 'device' && state !== 'unauthorized' && state !== 'offline') continue;

    const isNetwork = isNetworkDevice(deviceId);
    const info = parseDeviceInfo(line);
    const device: AndroidDevice = {
      id: deviceId,
      type: isNetwork ? 'network' : 'usb',
      status: state === 'device' ? 'connected' : state === 'unauthorized' ? 'unauthorized' : 'disconnected',
      model: info.model,
      manufacturer: info.manufacturer,
      product: info.product,
      serial: info.serial,
    };
    const ipPortMatch = deviceId.match(/^(\d+\.\d+\.\d+\.\d+):(\d+)$/);
    if (isNetwork && ipPortMatch) {
      device.ip = ipPortMatch[1];
      device.port = parseInt(ipPortMatch[2], 10);
    } else if (isNetwork && deviceId.includes('._adb-tls-connect._tcp')) {
      device.ip = deviceId;
    }
    devices.push(device);
  }
  return devices;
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
  /** 进入页面/轮询时正在校验并刷新全部设备列表(USB + WiFi + 局域网发现) */
  refreshingDevices: boolean;
  connecting: boolean;
  connectingId: string | null;
  error: string;
  /** Non-blocking discovery status/diagnostic shown in Android panels. */
  discoveryNote: string;
  autoScan: boolean;
  manualIp: string;
  streamQuality: AndroidStreamQuality;

  // ── 会话区(已连接的设备标签) ──
  tabs: AndroidConnTab[];
  activeTabId: string | null;
  loading: boolean;
  refreshInterval: number; // 0 = 不自动刷新

  // ── actions ──
  setManualIp: (v: string) => void;
  setRefreshInterval: (v: number) => void;
  toggleAutoScan: (on: boolean) => void;
  setStreamQuality: (q: AndroidStreamQuality) => void;
  scanDevices: (quiet?: boolean) => Promise<void>;
  /** 校验并刷新全部设备列表:adb 设备 + 局域网发现(进入页面/自动轮询共用) */
  refreshDevices: (quiet?: boolean) => Promise<void>;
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

  // 投屏启动去重 + 代际:effect 在 streaming 变 true 前可能重复触发 startStream,
  // 第二次会先 stop 掉第一次的 scrcpy server,导致编码器争用/连接异常。
  const streamStarts = new Set<string>();
  const streamEpoch = new Map<string, number>();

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
    if (!tab || tab.connected === false || tab.streaming || streamStarts.has(tabId)) return;
    const api = window.electronAPI;
    if (!api?.androidStreamStart) return;

    streamStarts.add(tabId);
    const epoch = streamEpoch.get(tabId) || 0;
    const quality = get().streamQuality || DEFAULT_STREAM_QUALITY;
    const preset = ANDROID_STREAM_PRESETS[quality] || ANDROID_STREAM_PRESETS[DEFAULT_STREAM_QUALITY];
    try {
      // 默认高清 1080p30/6Mbps;用户可在工具栏切到流畅 720p 或高帧 1080p60/8Mbps。
      // 若设备 MediaCodec 拒绝 scrcpy,主进程会自动回退 screenrecord 兼容推流。
      const r = await api.androidStreamStart(tab.deviceId, {
        maxSize: preset.maxSize,
        maxFps: preset.maxFps,
        videoBitRate: preset.videoBitRate,
      });
      // 启动期间用户关了实时/切走/切画质/设备掉线: 迟到的启动结果不能回写 streaming。
      // 注意: 不能在这里再调 androidStreamStop —— 若期间已经发起了更新的 start,
      // 这次迟到的 stop 会把新会话杀掉(画质切换偶发「投屏会话已被新的启动请求替换」)。
      // 主进程 ScrcpyManager.start 已保证被替换/已停止的旧会话自行收尾。
      if ((streamEpoch.get(tabId) || 0) !== epoch) {
        return;
      }
      if (r.ok) {
        set(s => ({
          tabs: s.tabs.map(t => (t.id === tabId
            ? {
                ...t, streaming: true, streamError: undefined,
                videoWidth: r.width, videoHeight: r.height,
                streamDeviceName: r.deviceName,
                streamMode: r.mode || 'scrcpy',
                streamQuality: quality,
              }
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
      if ((streamEpoch.get(tabId) || 0) === epoch) {
        set(s => ({
          tabs: s.tabs.map(t => (t.id === tabId
            ? { ...t, streaming: false, streamError: e.message || '投屏启动失败' }
            : t)),
        }));
      }
    } finally {
      streamStarts.delete(tabId);
    }
  }

  async function stopStream(tabId: string) {
    // 代际 +1:让还在启动中的 startStream 结果失效
    streamEpoch.set(tabId, (streamEpoch.get(tabId) || 0) + 1);
    // 显式停止后允许立即发起新的 start(如启动中切画质), 不被旧的去重锁挡住
    streamStarts.delete(tabId);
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
      const parsed = parseAdbDevicesOutput(output);
      const usbList: AndroidDevice[] = [];
      const networkList: AndroidDevice[] = [];

      for (const device of parsed) {
        // 已在 LAN 发现列表的不重复出现
        const alreadyDiscovered = get().lanDiscoveredDevices.some(d => d.id === device.id);
        if (alreadyDiscovered) continue;

        if (device.type === 'network') networkList.push(device);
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

  // LAN 发现:扫描本地网段开放 5555 端口的 Android 设备 + adb mDNS 无线调试设备
  // 注意:开始新一轮扫描时不清空上次结果(否则扫描期间用户看不到原有的可连设备);
  // 扫描成功后整体替换(失联设备自然消失),仅扫描失败/无本机IP时保留旧列表。
  // quiet=true(自动扫描):完全不碰 lanScanning/lanScanProgress/error(后台静默,按钮不闪"扫描中");
  // quiet=false(手动点击局域网发现):保留完整进度反馈。
  let lanScanInFlight: Promise<void> | null = null;

  async function doLanScanInner(quiet: boolean) {
    const setProgress = (msg: string) => { if (!quiet) set({ lanScanProgress: msg }); };
    const setFail = (msg: string) => {
      if (!quiet) set({ error: msg, lanScanProgress: '' });
      // 自动扫描失败也必须留下可读诊断,不能静默吞掉(之前 auto scan 永远
      // 收到 implicit subnet scan disabled 却什么都不显示)。
      set({ discoveryNote: msg });
    };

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

      // UI 自动/手动发现都是本地显式发现入口,允许扫描本机私有网段;
      // F0-07 的隐式 /24 门禁仍作用于 Control API / WebBridge / MCP 调用方。
      // 自动扫描（quiet）用更短的探测超时：配合 254 并发，整个 /24 扫描
      // 约 1s 完成；手动扫描保留 2s 超时以照顾较慢的 Wi-Fi 设备。
      const result = await window.electronAPI?.androidScanNetwork({ timeout: quiet ? 1000 : 2000, allowSubnetScan: true });

      if (!result?.ok) {
        setFail(result?.error || '扫描失败');
        return;
      }

      if (!result.devices || result.devices.length === 0) {
        // 扫描成功但没有新发现 → 旧发现设备已失联,清空
        const note = `扫描完成，未发现Android设备 (扫描了 ${result.scanned || 0} 个IP)`;
        set({
          lanDiscoveredDevices: [],
          lanScanProgress: quiet ? '' : note,
          discoveryNote: result.hint || note,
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

      set({ lanDiscoveredDevices: all, lanScanProgress: quiet ? '' : msg, discoveryNote: msg });
    } catch (e: any) {
      setFail('扫描异常: ' + e.message);
    }
  }

  async function doLanScan(quiet: boolean) {
    if (lanScanInFlight) {
      await lanScanInFlight;
      return;
    }
    const run = doLanScanInner(quiet);
    lanScanInFlight = run.finally(() => { lanScanInFlight = null; });
    await lanScanInFlight;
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

  // 进入页面 / 自动轮询:先跑 adb devices 校验 USB/WiFi,再扫局域网。
  // 局域网扫描成功但无结果时 doLanScan 会清空旧列表,失联设备不会一直挂着。
  // 并发调用共享同一次刷新;refreshingDevices 让侧栏显示"正在更新"小圈。
  let refreshInFlight: Promise<void> | null = null;
  async function refreshDevices(quiet = false) {
    if (!quiet) set({ error: '' });
    set({ refreshingDevices: true });
    if (!refreshInFlight) {
      refreshInFlight = (async () => {
        try {
          await scanDevices(true);
          await doLanScan(true);
        } finally {
          refreshInFlight = null;
        }
      })();
    }
    try {
      await refreshInFlight;
    } finally {
      set({ refreshingDevices: false });
    }
  }

  /** 后台轮询(自动扫描调度用):与进入页面同一套校验,失败不弹错误 */
  async function backgroundScan() {
    await refreshDevices(true);
  }

  // 连接设备:USB 直接用 adb serial,网络设备先 adb connect
  async function connect(device: AndroidDevice) {
    const isUsb = device.type === 'usb';
    const ip = device.ip;
    const port = device.port || 5555;
    const deviceId = isUsb ? device.id : (ip ? `${ip}:${port}` : '');
    if (!deviceId) { set({ error: '设备没有 IP 地址' }); return; }

    // 已经开过这个设备的会话 → 直接切过去,不要重复开 tab
    const existing = get().tabs.find(t => t.deviceId === deviceId);
    if (existing) {
      set({ activeTabId: existing.id, error: '' });
      return;
    }
    // 双击/连点设备时并发 connect 会创建重复 tab(两个 tab 共用同一 deviceId,
    // 切 tab 的延迟 stop 会误杀正在投屏的会话) → 同一设备连接中直接忽略。
    if (get().connecting && get().connectingId === deviceId) return;

    set({ connecting: true, connectingId: deviceId, error: '' });

    try {
      if (isUsb) {
        // USB 设备没有 IP,不能走 adb connect;确认 adb 里是 device 状态即可
        const output = await execAdb(['devices', '-l']);
        const line = output.split('\n').find(l => l.trim().split(/\s+/)[0] === deviceId);
        const state = line ? line.trim().split(/\s+/)[1] : '';
        if (state !== 'device') {
          throw new Error(state === 'unauthorized'
            ? 'USB 设备未授权，请在电视上允许 USB 调试'
            : 'USB 设备未连接或已离线，请检查数据线');
        }
      } else {
        await execAdb(['connect', deviceId]);
        // adb connect is synchronous; give the daemon a short beat to update
        // `adb devices` so failures surface promptly (MED-02 feedback).
        await new Promise(r => setTimeout(r, 300));
        const output = await execAdb(['devices', '-l']);
        const line = output.split('\n').find(l => l.trim().split(/\s+/)[0] === deviceId);
        const state = line ? line.trim().split(/\s+/)[1] : '';
        if (!line) throw new Error('请确认设备已开启无线ADB');
        if (state === 'unauthorized') throw new Error('设备未授权，请在设备上允许无线调试');
        if (state === 'offline') throw new Error('设备离线，请重新开启无线ADB');
        if (state !== 'device') throw new Error('请确认设备已开启无线ADB');
      }

      const props = await getDeviceProperties(deviceId);
      const deviceFull: AndroidDevice = isUsb
        ? { ...device, status: 'connected', ...props }
        : { id: deviceId, type: 'network', ip, port, status: 'connected', ...props };

      // 从发现列表移除已连接的设备
      set(s => ({ lanDiscoveredDevices: s.lanDiscoveredDevices.filter(d => d.id !== deviceId) }));

      // await 期间可能已有同一设备的 tab 被创建 → 复用, 不再新增重复 tab
      const dup = get().tabs.find(t => t.deviceId === deviceFull.id);
      if (dup) {
        set({ activeTabId: dup.id, error: '' });
        return;
      }
      const newTab: AndroidConnTab = { id: `android_${Date.now()}`, deviceId: deviceFull.id, device: deviceFull, connected: true };
      set(s => ({ tabs: [...s.tabs, newTab], activeTabId: newTab.id }));

      // Best-effort backend registration so closing the tab can clean up the
      // main-process connection table / scrcpy stream. Local adb sessions still
      // work if registration is rejected (e.g. device already tracked by a
      // Control API / WebBridge client).
      try {
        await window.electronAPI?.androidConnect?.(newTab.id, deviceFull.id);
      } catch { /* non-fatal */ }

      await refreshPageInfo(newTab);
      await scanDevices();
    } catch (e: any) {
      const raw = String(e?.message || e || '').trim();
      const friendly = /failed to connect|连接失败/i.test(raw) ? '请确认设备已开启无线ADB' : raw;
      set({ error: /^连接失败/.test(friendly) ? friendly : `连接失败：${friendly}` });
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
    // Keep the typed address on failure so the user can retry; clear on success.
    if (!get().error) set({ manualIp: '' });
  }

  function disconnectTab(tabId: string) {
    const s = get();
    const tab = s.tabs.find(t => t.id === tabId);
    // 停掉实时投屏(先停流再删 tab);streaming 还是启动中也要停,避免迟到的启动结果回写
    if (tab) stopStream(tabId);
    // 后端会话注册断开(WebBridge 同步),本地 execAdb 连接不在后端跟踪
    try {
      if (tab && window.electronAPI?.androidDisconnect) {
        const p = window.electronAPI.androidDisconnect(tab.id);
        if (p && typeof (p as Promise<unknown>).catch === 'function') {
          (p as Promise<unknown>).catch(() => {});
        }
      }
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
    refreshingDevices: false,
    connecting: false,
    connectingId: null,
    error: '',
    discoveryNote: '',
    // 默认开启自动扫描;只有用户显式关过('0')才保持关闭
    autoScan: localStorage.getItem('seelelink-adb-autoscan') !== '0',
    manualIp: '',
    streamQuality: readStreamQuality(),

    // 会话区初始
    tabs: [],
    activeTabId: null,
    loading: false,
    refreshInterval: 1000,

    setManualIp: (v) => set({ manualIp: v }),
    setRefreshInterval: (v) => set({ refreshInterval: v }),

    setStreamQuality: (q) => {
      try { localStorage.setItem('seelelink-android-quality', q); } catch { /* ignore */ }
      set({ streamQuality: q });
    },

    toggleAutoScan: (on) => {
      localStorage.setItem('seelelink-adb-autoscan', on ? '1' : '0');
      set({ autoScan: on });
    },

    scanDevices,
    refreshDevices,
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
