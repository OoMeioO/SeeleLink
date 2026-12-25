/**
 * AndroidPage — Android 会话右内容区(截屏 + 控制)
 *
 * 布局:顶部工具栏 → 中部「左:等比截屏(居中、完整显示) + 右:方向键侧栏」
 *      → 底部 QuickKeys(端口转发 + HDMI 遥控按键,可折叠)。
 *
 * 截图用 width/height:100% + object-fit:contain:只要容器高度确定,图片一定
 * 完整可见且等比,不会再把底部按键顶出窗口。点击坐标按 contain 后的实际显示
 * 区域换算(黑边不误触)。
 *
 * 注意:根 div 必须有 minHeight:0 —— 否则 flex 子项 min-height:auto 会让
 * 截图的固有高度(如 1080×2400)顶穿布局,截图区的 max-height/百分比高度失效。
 *
 * 设备发现列表在全局左栏(AndroidDeviceSidebar),会话标签在全局标签栏
 * (workspaceStore 镜像),本组件全部读写 androidStore,无 props。
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTheme, textColorForBg } from '../themes';
import {
  RefreshCw, Cable, Wifi, Smartphone, ArrowUp, ArrowDown, ArrowLeft, ArrowRight,
  CornerDownLeft, Home, LayoutGrid, Download, ChevronDown, ChevronRight, Power, Loader,
} from 'lucide-react';
import { useAndroidStore, ANDROID_STREAM_PRESETS } from '../store/androidStore';
import type { AndroidStreamQuality } from '../store/androidStore';
import { initialWatchdogState, stepStreamWatchdog } from '../store/androidStreamWatchdog';
import type { StreamWatchdogState } from '../store/androidStreamWatchdog';
import { QuickKeys } from './QuickKeys';
import { AndroidVideo } from './AndroidVideo';

/** 侧栏方向键格子的边长 */
const PAD = 44;

interface AndroidPageProps {
  /** 页面是否处于可见页签。false 时暂停截图轮询(组件仍挂载,状态保留) */
  visible?: boolean;
  /** v4.3: Omni moves port-forward / HDMI keys into the Android domain panel fold. */
  showQuickKeys?: boolean;
}

export const AndroidPage: React.FC<AndroidPageProps> = ({ visible = true, showQuickKeys = true }) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const whiteTxt = (bg: string) => textColorForBg(bg);

  // ── store 订阅 ──
  const tabs = useAndroidStore(s => s.tabs);
  const activeTabId = useAndroidStore(s => s.activeTabId);
  const loading = useAndroidStore(s => s.loading);
  const refreshInterval = useAndroidStore(s => s.refreshInterval);
  const setRefreshInterval = useAndroidStore(s => s.setRefreshInterval);
  const refreshPageInfo = useAndroidStore(s => s.refreshPageInfo);
  const startStream = useAndroidStore(s => s.startStream);
  const stopStream = useAndroidStore(s => s.stopStream);
  const setStreamStats = useAndroidStore(s => s.setStreamStats);
  const streamQuality = useAndroidStore(s => s.streamQuality);
  const setStreamQuality = useAndroidStore(s => s.setStreamQuality);
  const execAdb = useAndroidStore(s => s.execAdb);

  const activeTab = tabs.find(t => t.id === activeTabId) || null;

  // 实时投屏开关(记住上次选择);关掉后回到 1s 截图轮询
  const [liveEnabled, setLiveEnabled] = useState(() => localStorage.getItem('seelelink-android-live') !== '0');
  useEffect(() => { localStorage.setItem('seelelink-android-live', liveEnabled ? '1' : '0'); }, [liveEnabled]);

  // 投屏看门狗(画面变化检测): 这台电视 screenrecord 只在画面变化时出帧,
  // 静态画面 0fps 属正常, 不能误报; 但采集进程死/断流/解码卡住(有原始帧但
  // UI 不更新)要明确提示重试。状态机见 androidStreamWatchdog.ts。
  const [watchdog, setWatchdog] = useState<StreamWatchdogState>(initialWatchdogState);
  const streamStartedAtRef = useRef(0);
  // 切 tab / 重新起流时,先显示占位层;第一帧真正画到 canvas 后再淡入
  const [videoReady, setVideoReady] = useState(false);
  useEffect(() => { setVideoReady(false); }, [activeTabId, activeTab?.streaming]);
  // 静态画面(screenrecord 不出帧)时首帧可能永远不来: 占位层只显示 3s 就淡出,
  // 且始终 pointerEvents:none —— 否则会挡住画布, 导致鼠标点击完全无响应。
  const [startingOverlayDismissed, setStartingOverlayDismissed] = useState(false);
  useEffect(() => {
    setStartingOverlayDismissed(false);
    if (!activeTab?.streaming) return;
    const t = window.setTimeout(() => setStartingOverlayDismissed(true), 3000);
    return () => window.clearTimeout(t);
  }, [activeTabId, activeTab?.streaming]);
  useEffect(() => {
    if (!activeTab?.streaming || activeTab.connected === false || activeTab.streamError) {
      streamStartedAtRef.current = 0;
      setWatchdog(initialWatchdogState());
      return;
    }
    if (!streamStartedAtRef.current) streamStartedAtRef.current = Date.now();
    const tabId = activeTab.id;
    let cancelled = false;
    const tick = async () => {
      const tab = useAndroidStore.getState().tabs.find(t => t.id === tabId);
      if (!tab || cancelled) return;
      let st: any = null;
      try {
        st = await window.electronAPI?.androidStreamStatus?.(tab.deviceId);
      } catch { /* ignore */ }
      if (cancelled) return;
      const latest = useAndroidStore.getState().tabs.find(t => t.id === tabId) || tab;
      setWatchdog(prev => stepStreamWatchdog(prev, {
        now: Date.now(),
        streaming: !!latest.streaming,
        connected: latest.connected !== false,
        streamError: latest.streamError,
        uiFps: latest.videoFps,
        rawFrames: st && typeof st.rawFrames === 'number' ? st.rawFrames : undefined,
        captureAlive: st && typeof st.captureAlive === 'boolean' ? st.captureAlive : undefined,
      }));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [activeTab?.id, activeTab?.streaming, activeTab?.connected, activeTab?.streamError]);

  const streamStalled = watchdog.stalled;
  const retryStream = () => {
    if (!activeTab) return;
    streamStartedAtRef.current = 0;
    setWatchdog(initialWatchdogState());
    stopStream(activeTab.id);
    setTimeout(() => startStream(activeTab.id), 150);
  };

  const imageRef = useRef<HTMLImageElement>(null);
  // 避免 setInterval / 异步回调里读到旧 tab 的 stale closure
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  // 切 tab 时停掉上一个 tab 的投屏;延迟 20s 再停,切回来时流还活着,
// 可以直接用 bootstrap 关键帧恢复,不用重新起 scrcpy(避免黑屏/卡顿)。
  const prevTabIdRef = useRef<string | null>(null);
  const pendingStopsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  useEffect(() => {
    const prev = prevTabIdRef.current;
    if (prev && prev !== activeTabId) {
      const existing = pendingStopsRef.current.get(prev);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        pendingStopsRef.current.delete(prev);
        // 若当前活动 tab 就是同一台设备(或同一设备仍有其它 tab 在投屏), 不能按 deviceId 停掉共用会话
        const st = useAndroidStore.getState();
        const prevTab = st.tabs.find(t => t.id === prev);
        const otherActiveSameDevice = st.tabs.some(t => t.id !== prev && t.deviceId === prevTab?.deviceId && (t.streaming || t.id === st.activeTabId));
        if (otherActiveSameDevice) return;
        stopStream(prev);
      }, 20000);
      pendingStopsRef.current.set(prev, timer);
    }
    if (activeTabId) {
      const timer = pendingStopsRef.current.get(activeTabId);
      if (timer) { clearTimeout(timer); pendingStopsRef.current.delete(activeTabId); }
    }
    prevTabIdRef.current = activeTabId;
  }, [activeTabId, stopStream]);

  useEffect(() => () => {
    for (const timer of pendingStopsRef.current.values()) clearTimeout(timer);
    pendingStopsRef.current.clear();
    // 页面真正卸载时,把还在 grace period 里的投屏也停掉,避免后台残留
    for (const tab of useAndroidStore.getState().tabs) {
      if (tab.streaming) stopStream(tab.id);
    }
  }, [stopStream]);

  // 实时投屏生命周期:可见 + 开关打开 + 设备在线 → 启动;否则停止
  // streamError 时不再自动重试(避免失败循环),用户点「重试」再启动
  useEffect(() => {
    if (!activeTab) return;
    const shouldStream = visible && liveEnabled && activeTab.connected !== false;
    // 画质切换: 先停旧流, 下一轮 effect 用新参数重新起流
    if (shouldStream && activeTab.streaming && activeTab.streamQuality && activeTab.streamQuality !== streamQuality) {
      stopStream(activeTab.id);
      return;
    }
    if (shouldStream && !activeTab.streaming && !activeTab.streamError) {
      startStream(activeTab.id);
    } else if (!shouldStream) {
      // 包括"启动中还没变 streaming"的情况:stopStream 会让这次启动结果失效
      stopStream(activeTab.id);
    }
  }, [activeTab?.id, activeTab?.connected, activeTab?.streaming, activeTab?.streamError, activeTab?.streamQuality, visible, liveEnabled, streamQuality, startStream, stopStream]);

  // QuickKeys 折叠状态(记住上次选择)
  const [qkOpen, setQkOpen] = useState(() => localStorage.getItem('seelelink-android-qk') !== '0');
  useEffect(() => { localStorage.setItem('seelelink-android-qk', qkOpen ? '1' : '0'); }, [qkOpen]);

  // 自动刷新截图(quiet:后台刷新不抖 spinner);设备掉线时停止刷新
  // 页面切走后(visible=false)暂停轮询:状态和画面都保留,但不空耗 adb screencap
  useEffect(() => {
    if (!visible || !activeTab || activeTab.connected === false || activeTab.streaming || refreshInterval <= 0) return;

    const timer = setInterval(() => {
      const tab = activeTabRef.current;
      if (tab && tab.connected !== false && !useAndroidStore.getState().loading) {
        refreshPageInfo(tab, true);
      }
    }, refreshInterval);

    return () => clearInterval(timer);
  }, [activeTab, refreshInterval, refreshPageInfo, visible]);

  // ── 触控 ──
  const handleTap = async (x: number, y: number) => {
    const tab = activeTabRef.current;
    if (!tab) return;
    try {
      await execAdb(['-s', tab.deviceId, 'shell', 'input', 'tap', String(x), String(y)]);
      setTimeout(() => refreshPageInfo(activeTabRef.current, false), 500);
    } catch (e: any) {
      useAndroidStore.setState({ error: 'Tap failed: ' + e.message });
    }
  };

  const handleSwipe = async (direction: 'up' | 'down' | 'left' | 'right') => {
    const tab = activeTabRef.current;
    if (!tab || !imageRef.current) return;

    const img = imageRef.current;
    const w = img.naturalWidth || 1080;
    const h = img.naturalHeight || 2400;
    const sw = Math.round(w * 0.25);

    let startX: number, startY: number, endX: number, endY: number;
    switch (direction) {
      case 'up':
        startX = w / 2; startY = h * 0.8; endX = w / 2; endY = h * 0.2;
        break;
      case 'down':
        startX = w / 2; startY = h * 0.2; endX = w / 2; endY = h * 0.8;
        break;
      case 'left':
        startX = w * 0.8; startY = h / 2; endX = w * 0.2; endY = h / 2;
        break;
      case 'right':
        startX = w * 0.2; startY = h / 2; endX = w * 0.8; endY = h / 2;
        break;
    }

    try {
      await execAdb([
        '-s', tab.deviceId, 'shell', 'input', 'swipe',
        String(startX), String(startY), String(endX), String(endY), String(sw)
      ]);
      setTimeout(() => refreshPageInfo(activeTabRef.current, false), 500);
    } catch (e: any) {
      useAndroidStore.setState({ error: 'Swipe failed: ' + e.message });
    }
  };

  /**
   * 点击坐标换算:图片是 width/height:100% + object-fit:contain,
   * 元素框里含上下或左右黑边,必须按「实际内容区」换算,否则点击整体偏移。
   */
  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    const img = imageRef.current;
    if (!img) return;
    const rect = img.getBoundingClientRect();
    const nw = img.naturalWidth || 0;
    const nh = img.naturalHeight || 0;
    if (!nw || !nh || !rect.width || !rect.height) return;

    const scale = Math.min(rect.width / nw, rect.height / nh);
    const dispW = nw * scale;
    const dispH = nh * scale;
    const offX = rect.left + (rect.width - dispW) / 2;
    const offY = rect.top + (rect.height - dispH) / 2;

    const px = e.clientX - offX;
    const py = e.clientY - offY;
    if (px < 0 || py < 0 || px > dispW || py > dispH) return; // 点在黑边上

    handleTap(Math.round(px / scale), Math.round(py / scale));
  };

  const sendKey = async (code: number | string) => {
    const tab = activeTabRef.current;
    if (!tab) return;
    const keycode = Number(code);
    // 投屏中走控制 socket(延迟更低);否则回退 adb input keyevent
    if (tab.streaming && Number.isFinite(keycode)) {
      const api = window.electronAPI;
      api?.androidStreamControl?.(tab.deviceId, { type: 'key', action: 0, keycode, repeat: 0, metaState: 0 });
      api?.androidStreamControl?.(tab.deviceId, { type: 'key', action: 1, keycode, repeat: 0, metaState: 0 });
      return;
    }
    try {
      await execAdb(['-s', tab.deviceId, 'shell', 'input', 'keyevent', String(code)]);
      refreshPageInfo(tab, false);
    } catch { /* ignore */ }
  };

  const btnStyle: React.CSSProperties = {
    padding: '6px 12px',
    background: colors.bgTertiary,
    color: colors.text,
    border: `1px solid ${colors.border}`,
    borderRadius: 4,
    cursor: 'pointer',
    fontSize: 12,
  };

  // 侧栏小方块按钮(方向键 / 滑动 / 快捷)
  const offline = activeTab?.connected === false;
  const padBtn = (onClick: () => void, title: string, node: React.ReactNode, bg?: string, testId?: string): React.ReactElement => (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      title={title}
      disabled={offline}
      style={{
        ...btnStyle, padding: 0, width: PAD, height: PAD,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        opacity: offline ? 0.4 : 1, cursor: offline ? 'not-allowed' : 'pointer',
        ...(bg ? { background: bg, color: whiteTxt(bg), border: 'none' } : null),
      }}
    >{node}</button>
  );

  const sectionLabel = (text: string) => (
    <div style={{ fontSize: 10, color: colors.textTertiary, textAlign: 'center', marginBottom: 6 }}>{text}</div>
  );

  return (
    <div data-testid="android-page" className="page-shell" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg, #0E0F12)', color: 'var(--text, #ECEDEF)' }}>
      {activeTab ? (
        <>
          {/* Controls */}
          <div className="page-toolbar" style={{
            padding: '8px 12px', background: 'var(--bg-secondary, #131418)', borderBottom: '1px solid var(--border, #262A33)',
            display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0,
          }}>
            <button
              data-testid="android-refresh"
              onClick={() => refreshPageInfo(activeTab, false, true)}
              disabled={loading || activeTab.connected === false}
              style={{
                padding: '6px 12px', background: colors.primary, color: whiteTxt(colors.primary),
                border: 'none', borderRadius: 4, cursor: (loading || activeTab.connected === false) ? 'not-allowed' : 'pointer',
                opacity: activeTab.connected === false ? 0.5 : 1,
              }}
            >
              {loading ? '...' : <><RefreshCw size={13} style={{ verticalAlign: 'middle' }} /> Refresh</>}
            </button>
            <button
              data-testid="android-save-screenshot"
              onClick={async () => {
                // 投屏中截图不走轮询, 现取一张再保存
                const r = await window.electronAPI?.execAdbScreenshot?.(activeTab.deviceId);
                if (!r || !r.ok || !r.screenshot) {
                  useAndroidStore.setState({ error: r?.error || '截图失败' });
                  return;
                }
                const saved = await window.electronAPI?.workspaceSaveScreenshot?.(r.screenshot);
                useAndroidStore.setState({ error: saved && saved.ok && saved.file ? '截图已保存: ' + saved.file : (saved?.error || '保存失败') });
              }}
              style={{ padding: '6px 12px', background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4, cursor: 'pointer' }}
            >
              <Download size={13} style={{ verticalAlign: 'middle' }} /> 保存截图
            </button>
            <button
              data-testid="android-live-toggle"
              onClick={() => setLiveEnabled(v => !v)}
              title={liveEnabled ? '关闭实时投屏, 回到 1s 截图轮询' : '开启实时投屏(scrcpy)'}
              style={{
                padding: '6px 12px',
                background: liveEnabled ? colors.success : colors.bgTertiary,
                color: liveEnabled ? whiteTxt(colors.success) : colors.text,
                border: liveEnabled ? 'none' : `1px solid ${colors.border}`,
                borderRadius: 4, cursor: 'pointer', fontSize: 12,
              }}
            >
            {liveEnabled ? '实时: 开' : '实时: 关'}
            </button>
            <select
              data-testid="android-quality"
              value={streamQuality}
              onChange={e => setStreamQuality(e.target.value as AndroidStreamQuality)}
              title="投屏画质/帧率（切换后自动重连；高帧 = 旧版 1080p60/8Mbps）"
              style={{ padding: 6, background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4 }}
            >
              {(Object.keys(ANDROID_STREAM_PRESETS) as AndroidStreamQuality[]).map(q => (
                <option key={q} value={q}>{ANDROID_STREAM_PRESETS[q].label}</option>
              ))}
            </select>
            {activeTab.streaming && (
              <span style={{ fontSize: 11, color: colors.success }}>
                {activeTab.videoWidth && activeTab.videoHeight ? `${activeTab.videoWidth}×${activeTab.videoHeight}` : ''}
                {activeTab.videoFps ? ` · ${activeTab.videoFps}fps` : ''}
                {!activeTab.videoFps && watchdog.phase === 'static' ? ' · 画面静止' : ''}
                {activeTab.streamMode === 'screenrecord' ? ' · 兼容投屏' : ''}
              </span>
            )}
            {streamStalled && !activeTab.streamError && (
              <button
                type="button"
                data-testid="android-stream-retry"
                data-stall-reason={watchdog.reason || 'unknown'}
                onClick={retryStream}
                title={watchdog.reason === 'capture-dead'
                  ? '投屏采集进程/连接已中断，点此重试'
                  : '有视频帧但画面没有更新（解码卡住），点此重试；静态画面 0fps 属正常'}
                style={{
                  padding: '3px 8px', fontSize: 11, borderRadius: 4, cursor: 'pointer',
                  background: colors.bgTertiary, color: colors.text,
                  border: `1px solid ${colors.border}`, display: 'inline-flex', alignItems: 'center', gap: 4,
                }}
              >
                <RefreshCw size={11} /> {watchdog.reason === 'capture-dead' ? '投屏已中断 · 重试' : '画面无更新 · 重试'}
              </button>
            )}
            {activeTab.streamError && (
              <span style={{ fontSize: 11, color: colors.error, display: 'flex', alignItems: 'center', gap: 4, maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                投屏失败: {activeTab.streamError}
                <button
                  data-testid="android-stream-retry-error"
                  onClick={() => useAndroidStore.setState(s => ({
                    tabs: s.tabs.map(t => (t.id === activeTab.id ? { ...t, streamError: undefined } : t)),
                  }))}
                  style={{ padding: '2px 8px', background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4, cursor: 'pointer', fontSize: 11 }}
                >重试</button>
              </span>
            )}
            <select
              data-testid="android-refresh-interval"
              value={refreshInterval}
              onChange={e => setRefreshInterval(Number(e.target.value))}
              disabled={activeTab.streaming}
              title={activeTab.streaming ? '实时投屏中, 截图轮询已暂停' : '截图轮询间隔'}
              style={{ padding: 6, background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4, opacity: activeTab.streaming ? 0.5 : 1 }}
            >
              <option value={0}>不自动刷新</option>
              <option value={1000}>1s</option>
              <option value={3000}>3s</option>
              <option value={5000}>5s</option>
              <option value={10000}>10s</option>
            </select>
            <span style={{ color: colors.textTertiary, fontSize: 12, marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
              {activeTab.device.type === 'usb' ? <Cable size={13} style={{ verticalAlign: 'middle' }} /> : <Wifi size={13} style={{ verticalAlign: 'middle' }} />} {activeTab.deviceId}
              {activeTab.connected === false ? (
                <span style={{ fontSize: 11, color: colors.error, background: colors.error + '18', border: `1px solid ${colors.error}55`, borderRadius: 10, padding: '1px 8px' }}>已断开</span>
              ) : (
                <span style={{ fontSize: 11, color: colors.success, background: colors.success + '18', border: `1px solid ${colors.success}55`, borderRadius: 10, padding: '1px 8px' }}>已连接</span>
              )}
            </span>
          </div>

          {/* 主体:左画面 + 右方向键栏 */}
          <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
            {/* 画面区:等比缩放、居中、完整显示;点击=点屏幕 */}
            <div
              style={{
                flex: 1, minWidth: 0, display: 'flex', alignItems: 'center',
                justifyContent: 'center', padding: 12, background: '#000000', position: 'relative',
              }}
            >
              {activeTab.connected === false ? (
                <div style={{ color: colors.textSecondary, textAlign: 'center', fontSize: 13, lineHeight: 2 }}>
                  <div style={{ fontSize: 28, marginBottom: 6, opacity: 0.5 }}>⚡</div>
                  设备已断开
                  <div style={{ fontSize: 11, color: colors.textTertiary }}>
                    {activeTab.deviceId}
                    <br />重新连接设备后会自动恢复
                  </div>
                </div>
              ) : activeTab.streaming ? (
                <div style={{ position: 'relative', width: '100%', height: '100%' }}>
                  {activeTab.screenshot && (
                    <img
                      src={`data:image/png;base64,${activeTab.screenshot}`}
                      draggable={false}
                      alt=""
                      style={{
                        position: 'absolute', inset: 0, width: '100%', height: '100%',
                        objectFit: 'contain', pointerEvents: 'none',
                        opacity: videoReady ? 0 : 1, transition: 'opacity 0.25s',
                      }}
                    />
                  )}
                  <div style={{
                    position: 'absolute', inset: 0,
                    opacity: videoReady ? 1 : 0, transition: 'opacity 0.25s',
                  }}>
                    <AndroidVideo
                      key={activeTab.id}
                      deviceId={activeTab.deviceId}
                      initialWidth={activeTab.videoWidth}
                      initialHeight={activeTab.videoHeight}
                      onFirstFrame={() => setVideoReady(true)}
                      onSession={(w, h) => {
                        useAndroidStore.setState(s => ({
                          tabs: s.tabs.map(t => (t.id === activeTab.id ? { ...t, videoWidth: w, videoHeight: h } : t)),
                        }));
                      }}
                      onStats={(stats) => setStreamStats(activeTab.id, stats)}
                      onError={(msg) => {
                        // 解码/连接失败: 停流并回退到截图模式; 用户点「重试」再启动
                        useAndroidStore.setState(s => ({
                          tabs: s.tabs.map(t => (t.id === activeTab.id ? { ...t, streaming: false, streamError: msg } : t)),
                        }));
                        window.electronAPI?.androidStreamStop?.(activeTab.deviceId);
                      }}
                    />
                  </div>
                </div>
              ) : activeTab.screenshot ? (
                <img
                  ref={imageRef}
                  src={`data:image/png;base64,${activeTab.screenshot}`}
                  onClick={handleImageClick}
                  draggable={false}
                  style={{
                    // width/height 100% + contain:容器高度确定 → 图片一定完整、等比、居中,
                    // 不会再像 max-width/max-height 那样被固有尺寸顶穿。
                    width: '100%', height: '100%', objectFit: 'contain', display: 'block',
                    minWidth: 0, minHeight: 0, cursor: 'crosshair', userSelect: 'none',
                  }}
                  alt="Device screenshot"
                />
              ) : (
                <div style={{ color: colors.textTertiary }}>
                  {loading ? '正在截屏...' : '无截图'}
                </div>
              )}

              {/* 切 tab / 起流过渡层:遮住上一帧和黑屏,第一帧到了再淡出 */}
              {activeTab.connected !== false && liveEnabled && visible && !activeTab.streamError && (
                <div
                  data-testid="android-stream-overlay"
                  style={{
                    position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                    background: 'rgba(0,0,0,0.45)', transition: 'opacity 0.25s',
                    // 绝不拦截指针事件：静态画面无首帧时用户仍必须能点击/拖动反控。
                    opacity: videoReady || startingOverlayDismissed ? 0 : 1, pointerEvents: 'none',
                  }}
                >
                  <div style={{ textAlign: 'center', color: '#fff' }}>
                    <Loader size={26} style={{ animation: 'spin 1s linear infinite', color: colors.primary }} />
                    <div style={{ marginTop: 8, fontSize: 12, opacity: 0.9 }}>
                      {activeTab.streaming ? '正在恢复画面…' : '正在启动投屏…'}
                    </div>
                    {activeTab.streaming && activeTab.streamMode === 'screenrecord' && watchdog.phase === 'starting' && (
                      <div style={{ marginTop: 4, fontSize: 11, opacity: 0.75 }}>
                        电视画面静止时不会出帧，按方向键或操作遥控器后出帧
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 右侧控制栏:方向键 / 滑动 / 快捷 */}
            <aside style={{
              width: 200, flexShrink: 0, background: colors.bgSecondary,
              borderLeft: `1px solid ${colors.border}`, padding: 10,
              display: 'flex', flexDirection: 'column', gap: 14, overflowY: 'auto',
            }}>
              {/* D-pad:上 / 左 / 确认 / 右 / 下 */}
              <div>
                {sectionLabel('方向键')}
                <div style={{ display: 'grid', gridTemplateColumns: `repeat(3, ${PAD}px)`, gridTemplateRows: `repeat(3, ${PAD}px)`, gap: 2, justifyContent: 'center' }}>
                  <div />
                  {padBtn(() => sendKey(19), '上', <ArrowUp size={16} />, colors.primary, 'android-key-up')}
                  <div />
                  {padBtn(() => sendKey(21), '左', <ArrowLeft size={16} />, colors.primary, 'android-key-left')}
                  {padBtn(() => sendKey(23), '确认 (DPAD_CENTER)', <CornerDownLeft size={16} />, colors.success, 'android-key-ok')}
                  {padBtn(() => sendKey(22), '右', <ArrowRight size={16} />, colors.primary, 'android-key-right')}
                  <div />
                  {padBtn(() => sendKey(20), '下', <ArrowDown size={16} />, colors.primary, 'android-key-down')}
                  <div />
                </div>
              </div>

              {/* 滑动 */}
              <div>
                {sectionLabel('滑动')}
                <div style={{ display: 'grid', gridTemplateColumns: `repeat(2, ${PAD}px)`, gap: 2, justifyContent: 'center' }}>
                  {padBtn(() => handleSwipe('up'), '上滑', <ArrowUp size={14} />, undefined, 'android-swipe-up')}
                  {padBtn(() => handleSwipe('down'), '下滑', <ArrowDown size={14} />, undefined, 'android-swipe-down')}
                  {padBtn(() => handleSwipe('left'), '左滑', <ArrowLeft size={14} />, undefined, 'android-swipe-left')}
                  {padBtn(() => handleSwipe('right'), '右滑', <ArrowRight size={14} />, undefined, 'android-swipe-right')}
                </div>
              </div>

              {/* 快捷 */}
              <div>
                {sectionLabel('快捷')}
                <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
                  <button type="button" data-testid="android-key-back" onClick={() => sendKey(4)} title="返回" style={{ ...btnStyle, padding: 0, width: 58, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><ArrowLeft size={14} /></button>
                  <button type="button" data-testid="android-key-home" onClick={() => sendKey(3)} title="主页" style={{ ...btnStyle, padding: 0, width: 58, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Home size={14} /></button>
                  <button type="button" data-testid="android-key-recents" onClick={() => sendKey(187)} title="最近任务" style={{ ...btnStyle, padding: 0, width: 58, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LayoutGrid size={14} /></button>
                </div>
              </div>

              {/* 唤醒 */}
              <div>
                {sectionLabel('电源')}
                <button
                  type="button"
                  data-testid="android-key-wakeup"
                  onClick={() => sendKey(224)}
                  title="唤醒屏幕 (KEYCODE_WAKEUP)"
                  style={{ ...btnStyle, width: '100%', height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                ><Power size={13} /> 唤醒</button>
              </div>
            </aside>
          </div>

          {/* Port forward + HDMI remote keys(可折叠,省出画面高度; v4.3 Omni 下迁入 Android 域面板折叠区) */}
          {showQuickKeys && (
          <div style={{ flexShrink: 0, background: colors.bgSecondary, borderTop: `1px solid ${colors.border}` }}>
            <button
              type="button"
              data-testid="android-quickkeys-toggle"
              onClick={() => setQkOpen(v => !v)}
              style={{
                width: '100%', padding: '6px 12px', background: 'transparent', border: 'none',
                color: colors.textSecondary, cursor: 'pointer', display: 'flex', alignItems: 'center',
                gap: 6, fontSize: 11, fontWeight: 600,
              }}
            >
              {qkOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              端口转发 / HDMI 遥控按键
            </button>
            {qkOpen && (
              <div style={{ padding: '0 12px 10px' }}>
                <QuickKeys
                  deviceId={activeTab.deviceId}
                  execAdb={execAdb}
                  onKey={() => refreshPageInfo(activeTab, false)}
                />
              </div>
            )}
          </div>
          )}
        </>
      ) : (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', color: colors.textTertiary }}>
          <Smartphone size={56} style={{ marginBottom: 16, opacity: 0.3 }} />
          <div style={{ fontSize: 16, marginBottom: 8, color: colors.textSecondary }}>连接一个 Android 设备</div>
          <div style={{ fontSize: 12, color: colors.textTertiary }}>
            从左侧列表选择设备或点击「局域网发现」
          </div>
        </div>
      )}
    </div>
  );
};

export default AndroidPage;
