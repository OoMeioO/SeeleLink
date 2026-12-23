/**
 * workspaceStore.ts — 统一会话注册表(zustand)
 *
 * 把原先并行三套 tab(connTabs 终端 / ftpTabs FTP / androidTabs 镜像)统一为一个
 * 全局会话模型:SSH/Serial/PS/CMD/WS/FTP 原生入册,Android 由 App 侧镜像同步。
 * 会话 keep-alive:只切显隐不重建;window.* 桥同步保留(main.cjs 调试读取)。
 */
import { create } from 'zustand';
import type { SavedConn } from '../types.js';
import {
  normalizeConnectionMeta,
  normalizeMetaEntry,
  loadConnectionMeta,
  saveConnectionMeta,
  loadConnectionGroups,
  saveConnectionGroups,
  createConnectionGroup,
  type ConnectionMeta,
  type ConnectionGroup,
} from './connectionMeta.js';

export type { ConnectionMeta, ConnectionGroup } from './connectionMeta.js';

export type SessionKind = 'ssh' | 'serial' | 'netserial' | 'powershell' | 'cmd' | 'websocket' | 'ftp' | 'android' | 'ir' | 'device';

export interface WorkSession {
  key: string;        // 全局唯一
  kind: SessionKind;
  connId: string;     // 后端会话 id(terminal/ftp 使用)
  title: string;
  conn: SavedConn | null;
  /** android 镜像会话:由 androidTabs 派生,关闭走 androidDisconnect */
  androidDeviceId?: string;
}

interface WorkspaceState {
  sessions: WorkSession[];
  activeKey: string | null;
  /** N1 connection library metadata keyed by SavedConn.id (additive). */
  connectionMeta: Record<string, ConnectionMeta>;
  /** N1 library groups (ordered). */
  groups: ConnectionGroup[];
  /** 打开(去重:同 key 已存在则聚焦)+ 激活;返回会话 key */
  open: (s: Omit<WorkSession, 'key'> & { key?: string }) => string;
  activate: (key: string) => void;
  /** 关闭并断开后端(按 kind 分派) */
  close: (key: string) => void;
  /** 更新某个会话的连接配置(如切换重连开关),不重建会话 */
  updateConn: (key: string, patch: Partial<SavedConn>) => void;
  /** 镜像同步(android 会话来自 androidTabs,由 App 调用来同步) */
  syncAndroid: (items: { key: string; connId: string; deviceId: string }[]) => void;
  /** 镜像同步(device 会话来自 DeviceContext.openTabs) */
  syncDevices: (items: { key: string; connId: string; title: string }[]) => void;
  // ── N1 connection library metadata actions ─────────────────────────────
  /** Merge SavedConn legacy fields + current meta into connectionMeta (no loss). */
  hydrateConnectionMeta: (conns: SavedConn[]) => void;
  setFavorite: (connId: string, favorite: boolean) => void;
  setConnectionGroup: (connId: string, groupId: string | null) => void;
  touchConnection: (connId: string, at?: number) => void;
  addGroup: (name: string) => ConnectionGroup;
  removeGroup: (groupId: string) => void;
  setGroups: (groups: ConnectionGroup[]) => void;
}

function backendDisconnect(s: WorkSession) {
  const e = window.electronAPI;
  if (!e) return;
  try {
    switch (s.kind) {
      case 'ssh': e.sshDisconnect(s.connId); break;
      case 'serial': e.serialDisconnect(s.connId); break;
      case 'netserial': e.serialDisconnect(s.connId); break;
      case 'powershell': e.psDisconnect(s.connId); break;
      case 'cmd': e.cmdDisconnect(s.connId); break;
      case 'websocket': e.wsDisconnect(s.connId); break;
      case 'ftp': e.ftpDisconnect(s.connId); break;
      case 'android': {
        if (e.androidDisconnect) {
          const p = (e as any).androidDisconnect(s.connId);
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
        break;
      }
      case 'device': break; // DeviceContext.closeTab 负责取消订阅与移除页签
    }
  } catch (err) { /* ignore */ }
}

/** 同步 window.* 调试桥(格式兼容 main.cjs 读取) */
function syncWindowBridge(sessions: WorkSession[], activeKey: string | null) {
  const w = window as any;
  const connTabs = sessions.filter(s => s.kind !== 'android').map(s => ({
    id: s.key, connId: s.connId, conn: s.conn,
    type: s.kind === 'powershell' ? 'ps' : s.kind,
  }));
  w.__seelelink_tabs = connTabs;
  w.__seelelink_conn_tabs = connTabs;
  const activeTerminal = connTabs.find(t => t.id === activeKey);
  w.__seelelink_active_tab = activeTerminal ? activeTerminal.conn : null;
  w.__seelelink_active_tab_id = activeKey;
  w.__seelelink_active_tab_type = activeTerminal ? activeTerminal.type : null;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  sessions: [],
  activeKey: null,
  connectionMeta: loadConnectionMeta(),
  groups: loadConnectionGroups(),

  open: (input) => {
    const key = input.key || (`${input.kind}-${Date.now().toString(36)}-${Math.random().toString(36).substr(2, 5)}`);
    set((state) => {
      const exists = state.sessions.find(s => s.key === key);
      const sessions = exists ? state.sessions : [...state.sessions, { ...input, key } as WorkSession];
      syncWindowBridge(sessions, key);
      return { sessions, activeKey: key };
    });
    return key;
  },

  activate: (key) => set((state) => {
    syncWindowBridge(state.sessions, key);
    return { activeKey: key };
  }),

  close: (key) => set((state) => {
    const target = state.sessions.find(s => s.key === key);
    if (target) backendDisconnect(target);
    const sessions = state.sessions.filter(s => s.key !== key);
    const activeKey = state.activeKey === key ? (sessions[sessions.length - 1]?.key ?? null) : state.activeKey;
    syncWindowBridge(sessions, activeKey);
    return { sessions, activeKey };
  }),

  updateConn: (key, patch) => set((state) => {
    const sessions = state.sessions.map(s => (
      s.key === key && s.conn ? { ...s, conn: { ...s.conn, ...patch } } : s
    ));
    syncWindowBridge(sessions, state.activeKey);
    return { sessions };
  }),

  syncAndroid: (items) => set((state) => {
    const nonAndroid = state.sessions.filter(s => s.kind !== 'android');
    const android = items.map(it => ({
      key: it.key,
      kind: 'android' as const,
      connId: it.connId,
      title: it.deviceId,
      conn: null,
      androidDeviceId: it.deviceId,
    }));
    const sessions = [...nonAndroid, ...android];
    // 若当前激活的 android 会话已不存在,回退
    const activeKey = state.activeKey && sessions.find(s => s.key === state.activeKey) ? state.activeKey : (sessions[sessions.length - 1]?.key ?? nonAndroid[nonAndroid.length - 1]?.key ?? null);
    syncWindowBridge(sessions, activeKey);
    return { sessions, activeKey };
  }),

  syncDevices: (items) => set((state) => {
    const nonDevice = state.sessions.filter(s => s.kind !== 'device');
    const device = items.map(it => ({
      key: it.key,
      kind: 'device' as const,
      connId: it.connId,
      title: it.title,
      conn: null,
    }));
    const sessions = [...nonDevice, ...device];
    const activeKey = state.activeKey && sessions.find(s => s.key === state.activeKey)
      ? state.activeKey
      : (sessions[sessions.length - 1]?.key ?? null);
    syncWindowBridge(sessions, activeKey);
    return { sessions, activeKey };
  }),

  hydrateConnectionMeta: (conns) => set((state) => {
    const connectionMeta = normalizeConnectionMeta(conns, state.connectionMeta);
    saveConnectionMeta(connectionMeta);
    return { connectionMeta };
  }),

  setFavorite: (connId, favorite) => set((state) => {
    if (!connId) return state;
    const prev = state.connectionMeta[connId] || normalizeMetaEntry(null);
    const connectionMeta = { ...state.connectionMeta, [connId]: { ...prev, favorite: !!favorite } };
    saveConnectionMeta(connectionMeta);
    return { connectionMeta };
  }),

  setConnectionGroup: (connId, groupId) => set((state) => {
    if (!connId) return state;
    const prev = state.connectionMeta[connId] || normalizeMetaEntry(null);
    const connectionMeta = { ...state.connectionMeta, [connId]: { ...prev, groupId: groupId || null } };
    saveConnectionMeta(connectionMeta);
    return { connectionMeta };
  }),

  touchConnection: (connId, at) => set((state) => {
    if (!connId) return state;
    const prev = state.connectionMeta[connId] || normalizeMetaEntry(null);
    const connectionMeta = {
      ...state.connectionMeta,
      [connId]: { ...prev, lastUsedAt: typeof at === 'number' && Number.isFinite(at) ? at : Date.now() },
    };
    saveConnectionMeta(connectionMeta);
    return { connectionMeta };
  }),

  addGroup: (name) => {
    const existing = get().groups;
    const created = createConnectionGroup(name, existing);
    if (!created.id) return created;
    const groups = [...existing, created];
    saveConnectionGroups(groups);
    set({ groups });
    return created;
  },

  removeGroup: (groupId) => set((state) => {
    const groups = state.groups.filter((g) => g.id !== groupId);
    saveConnectionGroups(groups);
    let changed = false;
    const connectionMeta: Record<string, ConnectionMeta> = {};
    for (const [id, entry] of Object.entries(state.connectionMeta)) {
      if (entry.groupId === groupId) {
        connectionMeta[id] = { ...entry, groupId: null };
        changed = true;
      } else {
        connectionMeta[id] = entry;
      }
    }
    if (changed) saveConnectionMeta(connectionMeta);
    return changed ? { groups, connectionMeta } : { groups };
  }),

  setGroups: (groups) => {
    const clean = (Array.isArray(groups) ? groups : [])
      .filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string')
      .map((g) => ({ id: g.id, name: g.name }));
    saveConnectionGroups(clean);
    set({ groups: clean });
  },
}));

/** Test helper: reset transient workspace state between unit tests. */
export function resetWorkspaceStoreForTests(): void {
  useWorkspaceStore.setState({
    sessions: [],
    activeKey: null,
    connectionMeta: {},
    groups: [],
  });
}
