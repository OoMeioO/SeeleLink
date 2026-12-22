/**
 * netSerialStore.ts — Shared state for the Tailnet serial tab (zustand).
 *
 * Holds paired/discovered tailnet targets, connection preferences, per-session
 * connection status + event logs and the in-memory device token. The token is
 * NEVER persisted (no localStorage / config.yaml / URL); it is only passed via
 * the dedicated `token` field of serial:connect.
 */
import { create } from 'zustand';
import type {
  NetSerialConfig,
  NetSerialPeer,
  SerialConnectionStatus,
  TailnetDiscoverResult,
} from '../types';
import {
  DEFAULT_NET_SERIAL_BAUD,
  NET_SERIAL_TRANSPORT_DEFAULT_PORTS,
  type NetSerialTransport,
  describeNetSerialConnectError,
  describeNetSerialError,
  describeNetSerialState,
  formatRetryDelay,
  validateNetSerialTarget,
} from '../netSerialLogic';

export interface NetSerialSettings {
  transport: NetSerialTransport;
  /** Service port text (validated on connect/pair). */
  port: string;
  baudRate: string;
  /** Remote serial device path (Device Agent only, optional). */
  device: string;
  /** TLS for Device Agent (default false). */
  tls: boolean;
  /** Auto-reconnect with exponential backoff. */
  reconnect: boolean;
  /** Ephemeral device token (memory only; never persisted). */
  token: string;
}

export interface NetSerialLogEntry {
  id: number;
  time: string;
  level: 'info' | 'warn' | 'error';
  text: string;
}

interface NetSerialState {
  config: NetSerialConfig | null;
  configLoaded: boolean;
  configError: string;
  discover: TailnetDiscoverResult | null;
  discoverLoaded: boolean;
  discovering: boolean;
  discoverError: string;
  settings: NetSerialSettings;
  statuses: Record<string, SerialConnectionStatus>;
  statusAt: Record<string, number>;
  logs: Record<string, NetSerialLogEntry[]>;
  /** connId -> ephemeral token (memory only). */
  tokens: Record<string, string>;

  loadConfig: () => Promise<{ ok: boolean; error?: string }>;
  runDiscover: () => Promise<void>;
  pairTarget: (params: { host: string; port?: string | number; name?: string }) => Promise<{ ok: boolean; error?: string; added?: boolean }>;
  unpairTarget: (host: string) => Promise<{ ok: boolean; error?: string; removed?: boolean }>;
  setSettings: (patch: Partial<NetSerialSettings>) => void;
  setToken: (connId: string, token: string) => void;
  clearToken: (connId: string) => void;
  seedStatus: (connId: string, status: SerialConnectionStatus) => void;
  setStatus: (connId: string, status: SerialConnectionStatus) => void;
  failConnection: (connId: string, message: string, code?: string) => void;
  appendLog: (connId: string, level: NetSerialLogEntry['level'], text: string) => void;
  clearLogs: (connId: string) => void;
  removeSession: (connId: string) => void;
}

const MAX_LOGS_PER_SESSION = 200;

let logSeq = 1;

function makeLog(level: NetSerialLogEntry['level'], text: string): NetSerialLogEntry {
  return {
    id: logSeq++,
    time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    level,
    text,
  };
}

function appendLogList(list: NetSerialLogEntry[] | undefined, entry: NetSerialLogEntry): NetSerialLogEntry[] {
  const next = [...(list || []), entry];
  return next.length > MAX_LOGS_PER_SESSION ? next.slice(next.length - MAX_LOGS_PER_SESSION) : next;
}

function defaultSettings(): NetSerialSettings {
  return {
    transport: 'agent',
    port: String(NET_SERIAL_TRANSPORT_DEFAULT_PORTS.agent),
    baudRate: DEFAULT_NET_SERIAL_BAUD,
    device: '',
    tls: false,
    reconnect: true,
    token: '',
  };
}

function configFieldsFromResponse(r: Record<string, unknown>): Partial<NetSerialConfig> {
  const out: Partial<NetSerialConfig> = {};
  if (typeof r.requirePaired === 'boolean') out.requirePaired = r.requirePaired;
  if (Array.isArray(r.allowlist)) out.allowlist = r.allowlist.filter((x): x is string => typeof x === 'string');
  if (Array.isArray(r.peers)) out.peers = r.peers as NetSerialPeer[];
  return out;
}

export const useNetSerialStore = create<NetSerialState>((set, get) => ({
  config: null,
  configLoaded: false,
  configError: '',
  discover: null,
  discoverLoaded: false,
  discovering: false,
  discoverError: '',
  settings: defaultSettings(),
  statuses: {},
  statusAt: {},
  logs: {},
  tokens: {},

  loadConfig: async () => {
    const api = window.electronAPI;
    if (!api?.netSerialConfigGet) {
      set({ configLoaded: true, configError: '当前环境不支持 tailnet 串口配置读取' });
      return { ok: false, error: '当前环境不支持 tailnet 串口配置读取' };
    }
    try {
      const r = await api.netSerialConfigGet();
      if (r && (r as { ok?: boolean }).ok === false) {
        const msg = describeNetSerialConnectError((r as { error?: string }).error || 'config failed');
        set({ configLoaded: true, configError: msg });
        return { ok: false, error: msg };
      }
      const fields = configFieldsFromResponse(r as unknown as Record<string, unknown>);
      set((s) => ({
        config: {
          requirePaired: fields.requirePaired !== undefined ? fields.requirePaired : true,
          allowlist: fields.allowlist || [],
          peers: fields.peers || [],
        },
        configLoaded: true,
        configError: '',
      }));
      return { ok: true };
    } catch (e) {
      const msg = describeNetSerialConnectError((e as Error)?.message || e);
      set({ configLoaded: true, configError: msg });
      return { ok: false, error: msg };
    }
  },

  runDiscover: async () => {
    if (get().discovering) return;
    const api = window.electronAPI;
    if (!api?.netSerialDiscover) {
      set({ discoverLoaded: true, discoverError: '当前环境不支持 Tailscale 节点发现（可手动添加）' });
      return;
    }
    set({ discovering: true, discoverError: '' });
    try {
      const r = await api.netSerialDiscover();
      if (r && typeof r === 'object') {
        set({ discover: r, discoverLoaded: true, discovering: false });
        if (r.ok === false) {
          // Discovery failure is expected when Tailscale is absent: keep the
          // result for the UI's manual-fallback hint; don't treat as fatal.
          set({ discoverError: '' });
        }
      } else {
        set({ discoverLoaded: true, discovering: false, discoverError: '发现结果为空，已回退手动输入' });
      }
    } catch (e) {
      set({
        discoverLoaded: true,
        discovering: false,
        discoverError: describeNetSerialConnectError((e as Error)?.message || e),
      });
    }
  },

  pairTarget: async (params) => {
    const checked = validateNetSerialTarget({
      host: params.host,
      port: params.port === undefined || params.port === '' ? get().settings.port : params.port,
      name: params.name,
    });
    if (!checked.ok) return { ok: false, error: checked.error || '输入无效' };
    const api = window.electronAPI;
    if (!api?.netSerialPair) {
      return { ok: false, error: '当前环境不支持配对操作：请在本机 SeeleLink 桌面端配对 tailnet 节点。' };
    }
    try {
      const r = await api.netSerialPair({
        host: checked.host,
        port: checked.port,
        ...(checked.name ? { name: checked.name } : {}),
      });
      if (!r || r.ok === false) {
        const raw = (r as { error?: string } | null)?.error || 'pair failed';
        return { ok: false, error: describeNetSerialConnectError(raw) };
      }
      const fields = configFieldsFromResponse(r as unknown as Record<string, unknown>);
      set((s) => ({
        config: {
          requirePaired: fields.requirePaired !== undefined ? fields.requirePaired : (s.config?.requirePaired ?? true),
          allowlist: fields.allowlist || s.config?.allowlist || [],
          peers: fields.peers || s.config?.peers || [],
        },
        configLoaded: true,
        configError: '',
        // Manual add with an explicit port also sets the connection port.
        settings: { ...s.settings, port: String(checked.port) },
      }));
      return { ok: true, added: r.added };
    } catch (e) {
      return { ok: false, error: describeNetSerialConnectError((e as Error)?.message || e) };
    }
  },

  unpairTarget: async (host) => {
    const api = window.electronAPI;
    if (!api?.netSerialUnpair) {
      return { ok: false, error: '当前环境不支持取消配对：请在本机 SeeleLink 桌面端操作。' };
    }
    try {
      const r = await api.netSerialUnpair({ host });
      if (!r || r.ok === false) {
        const raw = (r as { error?: string } | null)?.error || 'unpair failed';
        return { ok: false, error: describeNetSerialConnectError(raw) };
      }
      const fields = configFieldsFromResponse(r as unknown as Record<string, unknown>);
      set((s) => ({
        config: {
          requirePaired: fields.requirePaired !== undefined ? fields.requirePaired : (s.config?.requirePaired ?? true),
          allowlist: fields.allowlist || s.config?.allowlist || [],
          peers: fields.peers || s.config?.peers || [],
        },
      }));
      return { ok: true, removed: r.removed };
    } catch (e) {
      return { ok: false, error: describeNetSerialConnectError((e as Error)?.message || e) };
    }
  },

  setSettings: (patch) => set((s) => {
    const prev = s.settings;
    const next: NetSerialSettings = { ...prev, ...patch };
    // Switching transport updates the port only when it was still the old default.
    if (patch.transport && patch.transport !== prev.transport && patch.port === undefined) {
      if (prev.port === String(NET_SERIAL_TRANSPORT_DEFAULT_PORTS[prev.transport])) {
        next.port = String(NET_SERIAL_TRANSPORT_DEFAULT_PORTS[patch.transport]);
      }
    }
    return { settings: next };
  }),

  setToken: (connId, token) => set((s) => ({
    tokens: { ...s.tokens, [connId]: token || '' },
  })),

  clearToken: (connId) => set((s) => {
    const tokens = { ...s.tokens };
    delete tokens[connId];
    return { tokens };
  }),

  seedStatus: (connId, status) => set((s) => ({
    statuses: { ...s.statuses, [connId]: status },
    statusAt: { ...s.statusAt, [connId]: Date.now() },
  })),

  setStatus: (connId, status) => set((s) => {
    const prev = s.statuses[connId];
    const token = s.tokens[connId] || '';
    const secrets = token ? [token] : [];
    let logs = s.logs[connId];
    const stateChanged = !prev || prev.state !== status.state;
    const prevErrKey = prev && prev.lastError ? `${prev.lastError.code}|${prev.lastError.message}` : '';
    const nextErrKey = status.lastError ? `${status.lastError.code}|${status.lastError.message}` : '';
    const errChanged = prevErrKey !== nextErrKey;

    if (stateChanged) {
      const label = describeNetSerialState(status.state).label;
      if (status.state === 'reconnecting') {
        const attempt = status.reconnectAttempt || 1;
        const delay = formatRetryDelay(status.nextRetryMs);
        logs = appendLogList(logs, makeLog('warn', `状态：${label}（第 ${attempt} 次重试，下次重试 ${delay} 后）`));
      } else if (status.state === 'ready' && prev && prev.state === 'reconnecting') {
        logs = appendLogList(logs, makeLog('info', `状态：${label}（重连成功）`));
      } else if (status.state === 'error') {
        logs = appendLogList(logs, makeLog('error', `状态：${label}`));
      } else {
        logs = appendLogList(logs, makeLog(status.state === 'closed' ? 'warn' : 'info', `状态：${label}`));
      }
    }
    if (errChanged && status.lastError) {
      const hint = describeNetSerialError(status.lastError, secrets);
      const code = status.lastError.code || 'ERROR';
      const retry = status.lastError.retryable ? '（可重试）' : '（不可重试）';
      logs = appendLogList(logs, makeLog('error', `错误 ${code}${retry}：${hint}`));
    }
    if (stateChanged && status.state === 'ready' && status.host && !(prev && prev.state === 'reconnecting')) {
      const endpoint = status.endpoint || `${status.host}${status.tcpPort ? ':' + status.tcpPort : ''}`;
      logs = appendLogList(logs, makeLog('info', `已就绪：${endpoint} · ${status.baudRate || ''} 8N1`));
    }
    return {
      statuses: { ...s.statuses, [connId]: status },
      statusAt: { ...s.statusAt, [connId]: Date.now() },
      logs: logs ? { ...s.logs, [connId]: logs } : s.logs,
    };
  }),

  failConnection: (connId, message, code) => set((s) => {
    const prev = s.statuses[connId];
    const token = s.tokens[connId] || '';
    const secrets = token ? [token] : [];
    const normalizedCode = code ? String(code).toUpperCase() : '';
    const codeHint = normalizedCode ? describeNetSerialError({ code: normalizedCode, message: String(message || '') }, secrets) : '';
    const hint = codeHint && !codeHint.startsWith('连接出错')
      ? codeHint
      : describeNetSerialConnectError(message, secrets);
    const raw = String(message || '').replace(/^error:\s*/i, '').trim() || 'connect failed';
    const alreadySame = prev?.lastError && prev.lastError.message === raw && prev.state === 'error';
    const status: SerialConnectionStatus = {
      ...(prev || {
        connId,
        transport: 'agent',
        endpoint: undefined,
        host: null,
        tcpPort: null,
        device: null,
        baudRate: undefined,
        shared: false,
        generation: 0,
      }),
      connId,
      state: 'error',
      isOpen: false,
      reconnectAttempt: 0,
      nextRetryMs: null,
      lastError: prev?.lastError && prev.state === 'error' ? prev.lastError : { code: normalizedCode || 'CONNECT_FAILED', message: raw, retryable: false },
    };
    const logs = alreadySame
      ? s.logs[connId]
      : appendLogList(s.logs[connId], makeLog('error', `连接失败：${hint}`));
    return {
      statuses: { ...s.statuses, [connId]: status },
      statusAt: { ...s.statusAt, [connId]: Date.now() },
      logs: logs ? { ...s.logs, [connId]: logs } : s.logs,
    };
  }),

  appendLog: (connId, level, text) => set((s) => ({
    logs: { ...s.logs, [connId]: appendLogList(s.logs[connId], makeLog(level, text)) },
  })),

  clearLogs: (connId) => set((s) => ({
    logs: { ...s.logs, [connId]: [] },
  })),

  removeSession: (connId) => set((s) => {
    const statuses = { ...s.statuses };
    const statusAt = { ...s.statusAt };
    const logs = { ...s.logs };
    const tokens = { ...s.tokens };
    delete statuses[connId];
    delete statusAt[connId];
    delete logs[connId];
    delete tokens[connId];
    return { statuses, statusAt, logs, tokens };
  }),
}));
