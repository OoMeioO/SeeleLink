/**
 * netSerialClient.ts — Runtime glue between the net-serial UI and the main
 * process: status subscriptions + connect/disconnect/reconnect helpers.
 *
 * All state transitions are published to netSerialStore so the sidebar, the
 * page and the status bar stay in sync. The token lives in netSerialStore's
 * in-memory `tokens` map and is only sent via serialConnect's `token` field.
 */
import type { SavedConn, SerialConnectionStatus } from './types';
import { useNetSerialStore } from './store/netSerialStore';
import {
  buildSerialConnectConfig,
  describeNetSerialConnectError,
  describeNetSerialError,
  makeInitialNetSerialStatus,
} from './netSerialLogic';
import type { NetSerialConnLike } from './netSerialLogic';

const subscribedConnIds = new Set<string>();

/** Register the per-connId 'serial:state:<connId>' listener once. */
export function subscribeNetSerialStatus(connId: string): void {
  if (!connId || subscribedConnIds.has(connId)) return;
  const api = window.electronAPI;
  if (!api?.onSerialState) return;
  subscribedConnIds.add(connId);
  api.onSerialState(connId, (status: SerialConnectionStatus) => {
    if (!status || typeof status !== 'object') return;
    useNetSerialStore.getState().setStatus(connId, { ...status, connId });
  });
  // Snapshot in case the state event fired before the listener attached.
  try {
    api.serialStatus?.(connId).then((r) => {
      const st = r?.connections?.find((c) => c.connId === connId);
      if (st) useNetSerialStore.getState().setStatus(connId, st);
    }).catch(() => { /* ignore */ });
  } catch { /* ignore */ }
}

export function unsubscribeNetSerialStatus(connId: string): void {
  subscribedConnIds.delete(connId);
}

export function getSubscribedNetSerialIds(): string[] {
  return [...subscribedConnIds];
}

function connToken(connId: string): string {
  return useNetSerialStore.getState().tokens[connId] || '';
}

/** Connect a net-serial session. Returns a user-facing error on failure. */
export async function connectNetSerialSession(
  connId: string,
  conn: SavedConn | NetSerialConnLike | null | undefined,
): Promise<{ ok: boolean; error?: string }> {
  const store = useNetSerialStore.getState();
  if (!conn) {
    const msg = '会话缺少连接参数，请关闭该标签后重新连接。';
    store.failConnection(connId, msg);
    return { ok: false, error: msg };
  }
  const token = connToken(connId);
  const built = buildSerialConnectConfig(connId, conn as NetSerialConnLike, token);
  if (!built.ok || !built.config) {
    const msg = built.error || '连接参数无效';
    store.failConnection(connId, msg);
    return { ok: false, error: msg };
  }
  const cfg = built.config;
  const api = window.electronAPI;
  if (!api?.serialConnect) {
    const msg = '当前环境不支持串口连接 API，请确认 SeeleLink 主进程已就绪。';
    store.failConnection(connId, msg);
    return { ok: false, error: msg };
  }
  const endpoint = `${cfg.host}:${cfg.tcpPort}`;
  store.seedStatus(connId, makeInitialNetSerialStatus({
    connId,
    transport: cfg.transport || 'agent',
    host: cfg.host || '',
    tcpPort: Number(cfg.tcpPort) || 0,
    device: cfg.device || null,
    baudRate: cfg.baudRate,
    state: 'connecting',
  }));
  store.appendLog(
    connId,
    'info',
    `正在连接 ${cfg.transport === 'tcp' ? '原始 TCP' : 'Device Agent'} ${endpoint} · ${cfg.baudRate} 8N1${cfg.reconnect === false ? ' · 自动重连关闭' : ' · 自动重连开启'}`,
  );
  try {
    const res = await api.serialConnect(cfg) as unknown;
    if (typeof res === 'string') {
      const text = res.trim();
      if (text === '' || text === 'connected') return { ok: true };
      if (/^error\b/i.test(text)) {
        const raw = text.replace(/^error:\s*/i, '');
        useNetSerialStore.getState().failConnection(connId, raw);
        return { ok: false, error: describeNetSerialConnectError(raw, token ? [token] : []) };
      }
      // Legacy IPC returned a plain status string; treat as success unless error.
      return { ok: true };
    }
    if (res && typeof res === 'object' && (res as { ok?: boolean }).ok === false) {
      const obj = res as { error?: string; code?: string };
      const raw = String(obj.error || 'connect failed');
      const code = typeof obj.code === 'string' && obj.code ? obj.code : undefined;
      useNetSerialStore.getState().failConnection(connId, raw, code);
      const secrets = token ? [token] : [];
      const hint = code
        ? (() => {
          const byCode = describeNetSerialError({ code, message: raw }, secrets);
          return byCode && !byCode.startsWith('连接出错') ? byCode : describeNetSerialConnectError(raw, secrets);
        })()
        : describeNetSerialConnectError(raw, secrets);
      return { ok: false, error: hint };
    }
    return { ok: true };
  } catch (e) {
    const raw = String((e as Error)?.message || e || 'connect failed');
    useNetSerialStore.getState().failConnection(connId, raw);
    return { ok: false, error: describeNetSerialConnectError(raw, token ? [token] : []) };
  }
}

/** Manual disconnect: no auto-reconnect; keeps the session tab open. */
export async function disconnectNetSerialSession(connId: string): Promise<void> {
  const api = window.electronAPI;
  try {
    await api?.serialDisconnect?.(connId);
  } catch { /* ignore */ }
  const store = useNetSerialStore.getState();
  const prev = store.statuses[connId];
  const status: SerialConnectionStatus = {
    ...(prev || makeInitialNetSerialStatus({ connId, transport: 'agent', host: '', tcpPort: 0, baudRate: '' })),
    connId,
    state: 'closed',
    isOpen: false,
    reconnectAttempt: 0,
    nextRetryMs: null,
    lastError: null,
  };
  store.setStatus(connId, status);
  store.appendLog(connId, 'info', '已手动断开（不会触发自动重连）');
}

/** Disconnect then reconnect with the latest session config. */
export async function reconnectNetSerialSession(
  connId: string,
  conn: SavedConn | NetSerialConnLike | null | undefined,
): Promise<{ ok: boolean; error?: string }> {
  const api = window.electronAPI;
  try {
    await api?.serialDisconnect?.(connId);
  } catch { /* ignore */ }
  return connectNetSerialSession(connId, conn);
}
