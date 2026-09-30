/**
 * AndroidPage — Android 会话右内容区(截屏 + 控制)
 *
 * 只渲染「已连接设备会话」的内容:工具栏(刷新/保存截图/刷新间隔)、
 * 截屏视图(点击=点击屏幕)、底部方向键/滑动/快捷键、QuickKeys。
 * 设备发现列表在全局左栏(AndroidDeviceSidebar),会话标签在全局标签栏
 * (workspaceStore 镜像),本组件全部读写 androidStore,无 props。
 */
import React, { useEffect, useRef } from 'react';
import { useTheme, textColorForBg } from '../themes';
import { RefreshCw, Cable, Wifi, AlertTriangle, Smartphone, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, CornerDownLeft, Home, LayoutGrid, Download } from 'lucide-react';
import { useAndroidStore } from '../store/androidStore';
import { QuickKeys } from './QuickKeys';

export const AndroidPage: React.FC = () => {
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
  const execAdb = useAndroidStore(s => s.execAdb);

  const activeTab = tabs.find(t => t.id === activeTabId) || null;

  const imageRef = useRef<HTMLImageElement>(null);
  // 避免 setInterval / 异步回调里读到旧 tab 的 stale closure
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  // 自动刷新截图(quiet:后台刷新不抖 spinner)
  useEffect(() => {
    if (!activeTab || refreshInterval <= 0) return;

    const timer = setInterval(() => {
      const tab = activeTabRef.current;
      if (tab && !useAndroidStore.getState().loading) {
        refreshPageInfo(tab, true);
      }
    }, refreshInterval);

    return () => clearInterval(timer);
  }, [activeTab, refreshInterval, refreshPageInfo]);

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

  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!imageRef.current) return;
    const img = imageRef.current;
    const rect = img.getBoundingClientRect();
    const scaleX = (img.naturalWidth || 1080) / rect.width;
    const scaleY = (img.naturalHeight || 2400) / rect.height;

    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);

    handleTap(x, y);
  };

  const sendKey = async (code: number | string) => {
    const tab = activeTabRef.current;
    if (!tab) return;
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

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', background: colors.bg, color: colors.text }}>
      {activeTab ? (
        <>
          {/* Controls */}
          <div style={{
            padding: '8px 12px', background: colors.bgSecondary, borderBottom: `1px solid ${colors.border}`,
            display: 'flex', alignItems: 'center', gap: 8,
          }}>
            <button
              onClick={() => refreshPageInfo(activeTab, false)}
              disabled={loading}
              style={{
                padding: '6px 12px', background: colors.primary, color: whiteTxt(colors.primary),
                border: 'none', borderRadius: 4, cursor: loading ? 'not-allowed' : 'pointer',
              }}
            >
              {loading ? '...' : <><RefreshCw size={13} style={{ verticalAlign: 'middle' }} /> Refresh</>}
            </button>
            {activeTab.screenshot && (
              <button
                onClick={async () => {
                  const r = await window.electronAPI?.workspaceSaveScreenshot?.(activeTab.screenshot);
                  useAndroidStore.setState({ error: r && r.ok && r.file ? '截图已保存: ' + r.file : (r?.error || '保存失败') });
                }}
                style={{ padding: '6px 12px', background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4, cursor: 'pointer' }}
              >
                <Download size={13} style={{ verticalAlign: 'middle' }} /> 保存截图
              </button>
            )}
            <select
              value={refreshInterval}
              onChange={e => setRefreshInterval(Number(e.target.value))}
              style={{ padding: 6, background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4 }}
            >
              <option value={0}>不自动刷新</option>
              <option value={1000}>1s</option>
              <option value={3000}>3s</option>
              <option value={5000}>5s</option>
              <option value={10000}>10s</option>
            </select>
            <span style={{ color: colors.textTertiary, fontSize: 12, marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
              {activeTab.device.type === 'usb' ? <Cable size={13} style={{ verticalAlign: 'middle' }} /> : <Wifi size={13} style={{ verticalAlign: 'middle' }} />} {activeTab.deviceId}
            </span>
          </div>

          {/* Screenshot - device viewer stays dark */}
          <div
            style={{
              flex: 1, overflow: 'auto', display: 'flex', alignItems: 'center',
              justifyContent: 'center', padding: 16, background: '#000000',
            }}
          >
            {activeTab.screenshot ? (
              <img
                ref={imageRef}
                src={`data:image/png;base64,${activeTab.screenshot}`}
                onClick={handleImageClick}
                style={{
                  // minWidth/minHeight:0 必须:flex 子项默认 min-size:auto 会让 img 保持固有尺寸
                  // (如 1080x2400),无视 max-height,把截图撑满整个区域无法缩小
                  maxWidth: '100%', maxHeight: '100%', objectFit: 'contain',
                  minWidth: 0, minHeight: 0, width: 'auto', height: 'auto',
                  cursor: 'crosshair', border: `1px solid ${colors.border}`,
                }}
                alt="Device screenshot"
              />
            ) : (
              <div style={{ color: colors.textTertiary }}>
                {loading ? '正在截屏...' : '无截图'}
              </div>
            )}
          </div>

          {/* Navigation D-pad + quick actions */}
          <div style={{
            padding: '8px 12px', background: colors.bgSecondary, borderTop: `1px solid ${colors.border}`,
            display: 'flex', gap: 16, alignItems: 'center', justifyContent: 'center',
          }}>
            {/* D-pad: up / left / confirm / right / down */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 44px)', gridTemplateRows: 'repeat(3, 44px)', gap: 2 }}>
              <div />
              <button
                type="button"
                onClick={() => sendKey(19)}
                style={{ ...btnStyle, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: colors.primary, color: whiteTxt(colors.primary) }}
                title="上"
              ><ArrowUp size={16} /></button>
              <div />
              <button
                type="button"
                onClick={() => sendKey(21)}
                style={{ ...btnStyle, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: colors.primary, color: whiteTxt(colors.primary) }}
                title="左"
              ><ArrowLeft size={16} /></button>
              <button
                type="button"
                onClick={() => sendKey(23)}
                style={{ ...btnStyle, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: colors.success, color: whiteTxt(colors.success) }}
                title="确认 (DPAD_CENTER)"
              ><CornerDownLeft size={16} /></button>
              <button
                type="button"
                onClick={() => sendKey(22)}
                style={{ ...btnStyle, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: colors.primary, color: whiteTxt(colors.primary) }}
                title="右"
              ><ArrowRight size={16} /></button>
              <div />
              <button
                type="button"
                onClick={() => sendKey(20)}
                style={{ ...btnStyle, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: colors.primary, color: whiteTxt(colors.primary) }}
                title="下"
              ><ArrowDown size={16} /></button>
              <div />
            </div>

            {/* Divider */}
            <div style={{ width: 1, height: 60, background: colors.border }} />

            {/* Swipe buttons */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 10, color: colors.textTertiary, textAlign: 'center', marginBottom: 2 }}>滑动</div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button type="button" onClick={() => handleSwipe('up')} style={btnStyle} title="上滑"><ArrowUp size={14} /></button>
                <button type="button" onClick={() => handleSwipe('down')} style={btnStyle} title="下滑"><ArrowDown size={14} /></button>
                <button type="button" onClick={() => handleSwipe('left')} style={btnStyle} title="左滑"><ArrowLeft size={14} /></button>
                <button type="button" onClick={() => handleSwipe('right')} style={btnStyle} title="右滑"><ArrowRight size={14} /></button>
              </div>
            </div>

            {/* Divider */}
            <div style={{ width: 1, height: 60, background: colors.border }} />

            {/* Quick action buttons */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 10, color: colors.textTertiary, textAlign: 'center', marginBottom: 2 }}>快捷</div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button type="button" onClick={() => sendKey(4)} style={btnStyle} title="返回"><ArrowLeft size={14} /></button>
                <button type="button" onClick={() => sendKey(3)} style={btnStyle} title="主页"><Home size={14} /></button>
                <button type="button" onClick={() => sendKey(187)} style={btnStyle} title="最近任务"><LayoutGrid size={14} /></button>
              </div>
            </div>
          </div>

          {/* Port forward + HDMI remote keys */}
          <div style={{
            padding: '10px 12px', background: colors.bgSecondary, borderTop: `1px solid ${colors.border}`,
          }}>
            <QuickKeys
              deviceId={activeTab.deviceId}
              execAdb={execAdb}
              onKey={() => refreshPageInfo(activeTab, false)}
            />
          </div>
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