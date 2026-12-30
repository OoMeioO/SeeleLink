/**
 * TerminalPanel.tsx — Mount-all terminal container
 *
 * Responsibilities:
 * - Render all TerminalCore instances simultaneously (CSS display controls visibility)
 * - Build per-tab protocol adapters (send function)
 * - Register typed IPC listeners (onSshData, onSerialData, etc.) keyed by connId
 * - Route incoming IPC data to the correct terminal handle
 */
import React, { useEffect, useRef, useCallback, useState } from 'react';
import { TerminalCore } from '../core/TerminalCore.js';
import { createProtocolAdapter } from '../protocols/index.js';
import { electronAPI } from '../../electronAPI.js';
import { SerialPresetBar } from '../../components/SerialPresetBar.js';
import { ConfirmDialog } from '../../components/ui';
import { connectNetSerialSession } from '../../netSerialClient.js';
import { useSessionStatusStore } from '../../store/sessionStatusStore.js';
import { useWorkspaceStore } from '../../store/workspaceStore.js';
import { describeConnectionError } from '../../components/connectionErrorModel.js';
import { connectionEndpoint } from '../../connectionFormat.js';
import type { TerminalHandle, ProtocolAdapter } from '../core/types.js';
import type { SavedConn, SerialConnectResult } from '../../types.js';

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
    serialLocationId?: string;
    serialAdapterLabel?: string;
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
  /** M-1: retry / edit actions shown in the terminal-area error block. */
  onRetrySession?: (tabId: string) => void;
  onEditSession?: (tabId: string) => void;
}

export function TerminalPanel({ connTabs, activeConnTabId, visibleTabIds, onTerminalReady, onTerminalOutput, showSerialPresets = true, onRetrySession, onEditSession }: TerminalPanelProps) {
  const sessionStatuses = useSessionStatusStore(s => s.statuses);
  const handleMapRef   = useRef<Map<string, TerminalHandle>>(new Map());
  const adapterMapRef  = useRef<Map<string, ProtocolAdapter>>(new Map());
  const ipcReadyRef    = useRef<Set<string>>(new Set()); // connIds that have IPC listeners
  const knownTerminalConnIdsRef = useRef<Set<string>>(new Set());
  // P1-9 fix: use ref to always access latest connTabs (avoid stale closure)
  const connTabsRef    = useRef<TerminalPanelTab[]>(connTabs);
  connTabsRef.current = connTabs;
  const onTerminalOutputRef = useRef(onTerminalOutput);
  onTerminalOutputRef.current = onTerminalOutput;
  // SSH 密码重试（不保存）与“连接成功后是否更新保存的密码”确认。
  const [sshRetryPasswords, setSshRetryPasswords] = useState<Record<string, string>>({});
  const [sshSavePrompt, setSshSavePrompt] = useState<{ tabId: string; conn: TerminalPanelTab['conn']; password: string; error?: string } | null>(null);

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
    // Drop lifecycle entries only for closed terminal tabs (FTP sessions share
    // this store and are managed by FtpPage, not by connTabs).
    const known = knownTerminalConnIdsRef.current;
    for (const tab of connTabs) known.add(tab.connId);
    for (const connId of [...known]) {
      if (!connTabs.some(t => t.connId === connId)) {
        useSessionStatusStore.getState().clearStatus(connId);
        known.delete(connId);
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
        // M-1: mirror backend reconnect/close notices into lifecycle state.
        if (data.includes('[Connection lost, reconnecting') || data.includes('[Connection lost; reconnecting')) {
          useSessionStatusStore.getState().setStatus(tab.connId, { state: 'reconnecting' });
        } else if (data.includes('[Connection closed]')) {
          useSessionStatusStore.getState().setStatus(tab.connId, { state: 'closed' });
        } else if (data.includes('[Reconnect failed')) {
          useSessionStatusStore.getState().setStatus(tab.connId, {
            state: 'error',
            error: '重连失败，请检查网络或目标服务后重试。',
            detail: data.trim(),
          });
        }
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
          if (tab.conn.type === 'serial' && typeof electronAPI.onSerialState === 'function') {
            electronAPI.onSerialState(tab.connId, (status: any) => {
              const st = status && status.state;
              if (st === 'ready') {
                useSessionStatusStore.getState().setStatus(tab.connId, { state: 'connected' });
              } else if (st === 'connecting') {
                useSessionStatusStore.getState().setStatus(tab.connId, { state: 'connecting' });
              } else if (st === 'reconnecting') {
                useSessionStatusStore.getState().setStatus(tab.connId, { state: 'reconnecting' });
              } else if (st === 'error') {
                const raw = status?.lastError?.message || status?.lastError?.code || 'serial error';
                const display = describeConnectionError('serial', raw, connectionEndpoint(tab.conn as any));
                useSessionStatusStore.getState().setStatus(tab.connId, {
                  state: 'error', error: display.message, detail: display.detail,
                });
              } else if (st === 'closed') {
                useSessionStatusStore.getState().setStatus(tab.connId, { state: 'closed' });
              }
            });
          }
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
      const endpoint = connectionEndpoint(conn as any);
      const setStatus = useSessionStatusStore.getState().setStatus;
      const statusFor = (kind: string, raw: unknown) => {
        const display = describeConnectionError(kind, raw, endpoint);
        return { state: 'error' as const, error: display.message, detail: display.detail };
      };
      // Main-process connect IPC handlers return `'error: <message>'` (or
      // `{ ok:false, error }`) instead of rejecting, so a resolved promise is
      // not proof of success — M-1: verify the result before marking connected.
      const assertConnectOk = (result: unknown) => {
        if (typeof result === 'string' && /^error\s*:/i.test(result.trim())) {
          throw new Error(result.trim().replace(/^error\s*:\s*/i, ''));
        }
        if (result && typeof result === 'object' && (result as any).ok === false) {
          throw new Error((result as any).error || 'connect failed');
        }
      };
      if (conn.type !== 'netserial') setStatus(connId, { state: 'connecting' });
      try {
        switch (conn.type) {
          case 'ssh':
            // Saved connection passwords stay in the OS keychain; main resolves
            // them via connectionId when password is omitted.
            assertConnectOk(await electronAPI.sshConnect({ connId, host: conn.host!, port: conn.port, username: conn.username!, password: conn.password || '', connectionId: conn.id }));
            break;
          case 'powershell':
            assertConnectOk(await electronAPI.psConnect(connId));
            break;
          case 'cmd':
            assertConnectOk(await electronAPI.cmdConnect(connId));
            await electronAPI.cmdReady(connId);
            break;
          case 'serial': {
            const serialRes = await electronAPI.serialConnect({
              connId,
              port: conn.serialPort!,
              baudRate: conn.baudRate!,
              ...(conn.serialLocationId ? { serialLocationId: conn.serialLocationId } : {}),
              ...(conn.serialAdapterLabel ? { serialAdapterLabel: conn.serialAdapterLabel } : {}),
            });
            assertConnectOk(serialRes);
            if (serialRes && typeof serialRes === 'object' && (serialRes as SerialConnectResult).ok !== false) {
              const info = serialRes as SerialConnectResult;
              const patch: Partial<SavedConn> = {};
              if (info.baudRate !== undefined && info.baudRate !== null) patch.baudRate = String(info.baudRate);
              if (info.port) patch.serialPort = info.port;
              if (info.locationId) patch.serialLocationId = info.locationId;
              if (info.adapterLabel) patch.serialAdapterLabel = info.adapterLabel;
              if (Object.keys(patch).length > 0) useWorkspaceStore.getState().updateConn(tab.id, patch);
            }
            break;
          }
          case 'netserial': {
            const r = await connectNetSerialSession(connId, conn as Parameters<typeof connectNetSerialSession>[1]);
            if (!r.ok) {
              handle.write(`[连接失败] ${r.error || '未知错误'}\r\n`);
            }
            break;
          }
          case 'websocket':
            assertConnectOk(await electronAPI.wsConnect(connId, conn.url!));
            break;
        }
        if (conn.type !== 'netserial') setStatus(connId, { state: 'connected' });
      } catch (e) {
        if (conn.type === 'netserial') {
          handle.write(`[连接失败] ${e instanceof Error ? e.message : String(e)}\r\n`);
        } else {
          const failure = statusFor(conn.type, e);
          setStatus(connId, failure);
          handle.write(`\r\n[连接失败] ${failure.error}\r\n`);
        }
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

  // 用用户新输入的密码重试 SSH；失败不改动已保存密码，成功后询问是否更新。
  const retrySshWithPassword = useCallback(async (tab: TerminalPanelTab, password: string) => {
    if (!password) return;
    const setStatus = useSessionStatusStore.getState().setStatus;
    const endpoint = connectionEndpoint(tab.conn as any);
    setStatus(tab.connId, { state: 'connecting' });
    try {
      const result: unknown = await electronAPI.sshConnect({
        connId: tab.connId, host: tab.conn.host!, port: tab.conn.port,
        username: tab.conn.username!, password, connectionId: tab.conn.id,
      });
      if (typeof result === 'string' && /^error\s*:/i.test(result.trim())) {
        throw new Error(result.trim().replace(/^error\s*:\s*/i, ''));
      }
      if (result && typeof result === 'object' && (result as any).ok === false) {
        throw new Error((result as any).error || 'connect failed');
      }
      setStatus(tab.connId, { state: 'connected' });
      setSshRetryPasswords(prev => { const next = { ...prev }; delete next[tab.id]; return next; });
      const handle = handleMapRef.current.get(tab.id);
      if (handle) { try { handle.write('\r\n[已使用新输入的密码连接成功]\r\n'); } catch { /* ignore */ } }
      if (tab.conn.id) {
        setSshSavePrompt({ tabId: tab.id, conn: tab.conn, password });
      }
    } catch (e) {
      const display = describeConnectionError('ssh', e, endpoint);
      setStatus(tab.connId, { state: 'error', error: display.message, detail: display.detail });
      const handle = handleMapRef.current.get(tab.id);
      if (handle) { try { handle.write(`\r\n[连接失败] ${display.message}\r\n`); } catch { /* ignore */ } }
    }
  }, []);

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
              {(() => {
                const st = sessionStatuses[tab.connId];
                if (!st || st.state !== 'error') return null;
                const kindLabel = tab.conn.type === 'ssh' ? 'SSH'
                  : tab.conn.type === 'websocket' ? 'WebSocket'
                    : tab.conn.type === 'serial' ? '串口' : '终端';
                return (
                  <div
                    data-testid="terminal-error-block"
                    role="alert"
                    style={{
                      position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                      background: 'color-mix(in srgb, var(--bg, #0E0F12) 88%, transparent)', padding: 16,
                    }}
                  >
                    <div style={{
                      maxWidth: 440, padding: '14px 16px', borderRadius: 10,
                      border: '1px solid var(--error, #E5646A)', background: 'var(--surface, #17191E)',
                      color: 'var(--text, #ECEDEF)', boxShadow: 'var(--shadow-md)',
                    }}>
                      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: 'var(--error, #E5646A)' }}>
                        {kindLabel} 连接失败
                      </div>
                      <div data-testid="terminal-error-message" style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--text-secondary, #A6AAB3)' }}>
                        {st.error || '无法连接到目标，请检查连接配置后重试。'}
                      </div>
                      {st.detail && (
                        <details style={{ marginTop: 6 }}>
                          <summary style={{ fontSize: 11, cursor: 'pointer', color: 'var(--text-tertiary, #7C818C)' }}>详情</summary>
                          <code style={{ display: 'block', marginTop: 4, fontSize: 10.5, wordBreak: 'break-all', color: 'var(--text-tertiary, #7C818C)' }}>{st.detail}</code>
                        </details>
                      )}
                      {tab.conn.type === 'ssh' && (
                        <form
                          data-testid="terminal-retry-password-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void retrySshWithPassword(tab, sshRetryPasswords[tab.id] || '');
                          }}
                          style={{ display: 'flex', gap: 6, marginTop: 10 }}
                        >
                          <input
                            data-testid="terminal-retry-password"
                            type="password"
                            value={sshRetryPasswords[tab.id] || ''}
                            onChange={(e) => setSshRetryPasswords(prev => ({ ...prev, [tab.id]: e.target.value }))}
                            placeholder="输入新密码重试连接"
                            style={{
                              flex: 1, minWidth: 0, padding: '5px 8px', fontSize: 12, borderRadius: 6,
                              border: '1px solid var(--border, #262A33)', background: 'var(--bg, #0E0F12)',
                              color: 'var(--text, #ECEDEF)', outline: 'none',
                            }}
                          />
                          <button
                            type="submit"
                            data-testid="terminal-retry-password-submit"
                            style={{
                              padding: '5px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
                              border: '1px solid var(--border, #262A33)', background: 'transparent',
                              color: 'var(--text, #ECEDEF)',
                            }}
                          >用此密码连接</button>
                        </form>
                      )}
                      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                        {onRetrySession && (
                          <button
                            type="button"
                            data-testid="terminal-error-retry"
                            onClick={() => onRetrySession(tab.id)}
                            style={{
                              padding: '5px 12px', borderRadius: 6, border: 'none', cursor: 'pointer',
                              background: 'var(--primary, #7FA8FF)', color: '#0B0D12', fontSize: 12, fontWeight: 500,
                            }}
                          >重试</button>
                        )}
                        {onEditSession && (
                          <button
                            type="button"
                            data-testid="terminal-error-edit"
                            onClick={() => onEditSession(tab.id)}
                            style={{
                              padding: '5px 12px', borderRadius: 6, cursor: 'pointer',
                              border: '1px solid var(--border, #262A33)', background: 'transparent',
                              color: 'var(--text, #ECEDEF)', fontSize: 12,
                            }}
                          >编辑连接</button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        );
      })}
      {sshSavePrompt && (
        <ConfirmDialog
          open
          title="是否更新保存的密码？"
          message={`使用新输入的密码连接「${sshSavePrompt.conn.name || sshSavePrompt.conn.host || 'SSH'}」成功。是否更新已保存的密码？`}
          confirmLabel="更新保存的密码"
          cancelLabel="暂不更新"
          onCancel={() => setSshSavePrompt(null)}
          onConfirm={async () => {
            try {
              const payload: Record<string, any> = { ...sshSavePrompt.conn, password: sshSavePrompt.password };
              delete payload.hasPassword;
              delete payload.passwordUnavailable;
              await electronAPI.saveConnection(payload as any);
              const handle = handleMapRef.current.get(sshSavePrompt.tabId);
              if (handle) { try { handle.write('\r\n[已更新保存的密码]\r\n'); } catch { /* ignore */ } }
              setSshSavePrompt(null);
            } catch (e: any) {
              setSshSavePrompt(prev => (prev ? { ...prev, error: '更新保存的密码失败: ' + (e?.message || '') } : prev));
              throw e;
            }
          }}
        >
          <div data-testid="ssh-update-password-prompt" style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.6, marginBottom: 12 }}>
            确认后才会更新已保存的密码；选择「暂不更新」将保留原保存密码。
            {sshSavePrompt.error && (
              <div data-testid="ssh-update-password-error" style={{ color: 'var(--error, #E5646A)', marginTop: 6 }}>{sshSavePrompt.error}</div>
            )}
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}
