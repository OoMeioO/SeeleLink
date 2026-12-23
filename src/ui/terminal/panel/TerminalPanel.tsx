/**
 * TerminalPanel.tsx — Mount-all terminal container
 *
 * Responsibilities:
 * - Render all TerminalCore instances simultaneously (CSS display controls visibility)
 * - Build per-tab protocol adapters (send function)
 * - Register typed IPC listeners (onSshData, onSerialData, etc.) keyed by connId
 * - Route incoming IPC data to the correct terminal handle
 */
import React, { useEffect, useRef, useCallback } from 'react';
import { TerminalCore } from '../core/TerminalCore.js';
import { createProtocolAdapter } from '../protocols/index.js';
import { electronAPI } from '../../electronAPI.js';
import { SerialPresetBar } from '../../components/SerialPresetBar.js';
import { connectNetSerialSession } from '../../netSerialClient.js';
import type { TerminalHandle, ProtocolAdapter } from '../core/types.js';

export interface TerminalPanelTab {
  id: string;
  connId: string;
  conn: {
    id: string;
    type: string;
    name: string;
    host?: string;
    port?: string;
    username?: string;
    password?: string;
    serialPort?: string;
    baudRate?: string;
    url?: string;
    // Tailnet network serial session (type === 'netserial')
    serialTransport?: 'local' | 'tcp' | 'agent';
    serialHost?: string;
    serialTcpPort?: number;
    serialDevice?: string;
    serialTls?: boolean;
    serialReconnect?: boolean;
  };
  isConnected: boolean;
}

export interface TerminalPanelProps {
  connTabs: TerminalPanelTab[];
  activeConnTabId: string | null;
  /**
   * N2 split view: tab ids visible side-by-side (1–2 panes). All sessions stay
   * mounted in this single TerminalPanel instance (hidden panes display:none);
   * never instantiate a second TerminalPanel for split panes.
   */
  visibleTabIds?: string[] | null;
  onTerminalReady?: (tabId: string, connId: string, connType: string) => void;
  /** Called whenever terminal data arrives for a tab (used for unread markers). */
  onTerminalOutput?: (tabId: string) => void;
  /** v4.3: Omni moves serial presets into the serial domain panel fold; classic keeps the top strip. */
  showSerialPresets?: boolean;
}

export function TerminalPanel({ connTabs, activeConnTabId, visibleTabIds, onTerminalReady, onTerminalOutput, showSerialPresets = true }: TerminalPanelProps) {
  const handleMapRef   = useRef<Map<string, TerminalHandle>>(new Map());
  const adapterMapRef  = useRef<Map<string, ProtocolAdapter>>(new Map());
  const ipcReadyRef    = useRef<Set<string>>(new Set()); // connIds that have IPC listeners
  // P1-9 fix: use ref to always access latest connTabs (avoid stale closure)
  const connTabsRef    = useRef<TerminalPanelTab[]>(connTabs);
  connTabsRef.current = connTabs;
  const onTerminalOutputRef = useRef(onTerminalOutput);
  onTerminalOutputRef.current = onTerminalOutput;

  // Build adapters for new tabs
  useEffect(() => {
    for (const tab of connTabs) {
      if (!adapterMapRef.current.has(tab.id)) {
        const adapter = createProtocolAdapter(tab.conn.type, {
          tabId: tab.id,
          connId: tab.connId,
          onError: (message: string) => {
            const handle = handleMapRef.current.get(tab.id);
            if (handle) {
              try { handle.write(`\r\n[串口错误] ${message}\r\n`); } catch { /* ignore */ }
            }
          },
        });
        if (adapter) adapterMapRef.current.set(tab.id, adapter);
      }
    }
    // P1-8 fix: call disconnect() before removing adapter to clean up resources
    for (const tabId of [...adapterMapRef.current.keys()]) {
      if (!connTabs.find(t => t.id === tabId)) {
        const adapter = adapterMapRef.current.get(tabId);
        if (adapter && typeof adapter.disconnect === 'function') {
          try { adapter.disconnect(); } catch (e) { /* ignore */ }
        }
        adapterMapRef.current.delete(tabId);
      }
    }
  }, [connTabs]);

  // 切换/新开终端标签后把焦点交给 xterm:否则焦点可能停在 body,
  // 用户必须点一下交互区才能输入或粘贴(串口页尤其明显)。
  // 50ms 处理已就绪的标签,300ms 兜底新标签(等 onReady 注册 handle)。
  useEffect(() => {
    if (!activeConnTabId) return;
    const focus = () => {
      const handle = handleMapRef.current.get(activeConnTabId);
      if (handle) { try { handle.focus(); } catch (e) { /* ignore */ } }
    };
    const t1 = setTimeout(focus, 50);
    const t2 = setTimeout(focus, 300);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [activeConnTabId]);

  // Register IPC listeners for new tabs (once per unique connId)
  useEffect(() => {
    // Wait for electronAPI to be ready in browser mode
    if (!window.electronAPI) return;

    for (const tab of connTabs) {
      const key = tab.connId;
      if (ipcReadyRef.current.has(key)) continue;
      ipcReadyRef.current.add(key);

      const writeToHandle = (data: string) => {
        for (const t of connTabsRef.current) {
          if (t.connId === tab.connId) onTerminalOutputRef.current?.(t.id);
        }
        for (const [tid, handle] of handleMapRef.current) {
          const t = connTabs.find(c => c.id === tid);
          if (t && t.connId === tab.connId) {
            handle.write(data);
          }
        }
      };

      switch (tab.conn.type) {
        case 'ssh':
          electronAPI.onSshData(tab.connId, writeToHandle);
          break;
        case 'powershell':
          // PSReadLine is disabled at startup — no input echo, data passes through directly
          electronAPI.onPsData(tab.connId, writeToHandle);
          electronAPI.onPsError(tab.connId, (data) => writeToHandle('[ERR] ' + data));
          break;
        case 'cmd':
          electronAPI.onCmdData(tab.connId, writeToHandle);
          break;
        case 'serial':
        case 'netserial':
          electronAPI.onSerialData(tab.connId, writeToHandle);
          break;
        case 'websocket':
          electronAPI.onWsData(tab.connId, writeToHandle);
          break;
      }
    }
    // P1-12 fix: clean up ipcReadyRef entries for connIds no longer in use
    for (const key of [...ipcReadyRef.current]) {
      if (!connTabs.some(t => t.connId === key)) {
        ipcReadyRef.current.delete(key);
      }
    }
  }, [connTabs]);

  // Sync terminal size to the backend PTY/SSH stream once xterm fits.
  const handleOnResize = useCallback((tabId: string, cols: number, rows: number) => {
    const adapter = adapterMapRef.current.get(tabId);
    if (adapter && typeof adapter.resize === 'function') {
      try { adapter.resize(cols, rows); } catch (e) { /* ignore */ }
    }
  }, []);

  // Connect a tab and register its handle
  // P1-9 fix: use connTabsRef to avoid stale closure
  const handleOnReady = useCallback(async (tabId: string, handle: TerminalHandle) => {
    handleMapRef.current.set(tabId, handle);
    const tab = connTabsRef.current.find(t => t.id === tabId);
    if (!tab) return;

    // Wait for electronAPI to be ready in browser mode
    if (!window.electronAPI) {
      handle.write('[Error: API not ready, please refresh]\r\n');
      return;
    }

    if (!tab.isConnected) {
      const { connId, conn } = tab;
      try {
        switch (conn.type) {
          case 'ssh':
            // Saved connection passwords stay in the OS keychain; main resolves
            // them via connectionId when password is omitted.
            await electronAPI.sshConnect({ connId, host: conn.host!, port: conn.port, username: conn.username!, password: conn.password || '', connectionId: conn.id });
            break;
          case 'powershell':
            await electronAPI.psConnect(connId);
            break;
          case 'cmd':
            await electronAPI.cmdConnect(connId);
            await electronAPI.cmdReady(connId);
            break;
          case 'serial':
            await electronAPI.serialConnect({ connId, port: conn.serialPort!, baudRate: conn.baudRate! });
            break;
          case 'netserial': {
            const r = await connectNetSerialSession(connId, conn as Parameters<typeof connectNetSerialSession>[1]);
            if (!r.ok) {
              handle.write(`[连接失败] ${r.error || '未知错误'}\r\n`);
            }
            break;
          }
          case 'websocket':
            await electronAPI.wsConnect(connId, conn.url!);
            break;
        }
      } catch (e) {
        handle.write(`[Connection error: ${e}]\r\n`);
      }
    }

    // 连接建立后同步一次 PTY 尺寸: TerminalCore 的首次 fit 可能发生在连接之前,
    // 那次 resize 会被丢掉, 远端 PTY 会停在 80x24; readline 按 80 列换行,
    // 长命令/粘贴时就会把提示符覆盖掉(表现为 (base) 变成 /713e) 之类)。
    try {
      const adapter = adapterMapRef.current.get(tabId);
      const h = handleMapRef.current.get(tabId);
      if (adapter && typeof adapter.resize === 'function' && h) {
        const before = h.getSize();
        h.resize(before.cols, before.rows); // 触发一次 fit
        const { cols, rows } = h.getSize();
        adapter.resize(cols, rows);
      }
    } catch (e) { /* ignore */ }

    onTerminalReady?.(tabId, tab.connId, tab.conn.type);
  }, [onTerminalReady]);

  // Wire xterm keystrokes → adapter.send()
  useEffect(() => {
    const sendInput = (tabId: string, data: string) => {
      const adapter = adapterMapRef.current.get(tabId);
      if (adapter) adapter.send(data);
    };
    (window as any).__terminalPanelInput = sendInput;
    return () => { delete (window as any).__terminalPanelInput; };
  }, [connTabs]);

  // Visible panes: split view passes 1–2 ids; otherwise fall back to activeConnTabId.
  const visibleIds = (visibleTabIds && visibleTabIds.length > 0)
    ? visibleTabIds
    : (activeConnTabId ? [activeConnTabId] : []);
  const visibleSet = new Set(visibleIds);
  const multiPane = visibleIds.length > 1;

  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'row', width: '100%', height: '100%' }}>
      {connTabs.map((tab) => {
        const visible = visibleSet.has(tab.id);
        const visibleIndex = visibleIds.indexOf(tab.id);
        return (
          // 每个会话包一层 column:serial 顶部挂预设指令条,其余直接透传。
          // 分屏时可见标签并排 flex:1;隐藏标签仍保持挂载(display:none),xterm 与 IPC 订阅不销毁。
          <div
            key={tab.id}
            style={{
              display: visible ? 'flex' : 'none',
              flexDirection: 'column',
              flex: visible ? (multiPane ? '1 1 0' : '1 1 auto') : undefined,
              width: multiPane ? undefined : '100%',
              minWidth: 0,
              minHeight: 0,
              height: '100%',
              borderLeft: multiPane && visibleIndex > 0 ? '1px solid var(--border, #262A33)' : 'none',
            }}
          >
            {showSerialPresets && (tab.conn.type === 'serial' || tab.conn.type === 'netserial') && (
              <SerialPresetBar connId={tab.connId} active={visible} />
            )}
            <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
              <TerminalCore
                tabId={tab.id}
                visible={visible}
                onReady={handleOnReady}
                onResize={handleOnResize}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
