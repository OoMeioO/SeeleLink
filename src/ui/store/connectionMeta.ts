/**
 * connectionMeta.ts — N1 connection library metadata (favorite / group / lastUsedAt)
 *
 * Additive-only persistence: old `SavedConn` records without these fields load
 * with defaults; if legacy records already carry `favorite` / `groupId` /
 * `lastUsedAt`, those values are preserved and merged with the local store.
 */
import type { SavedConn } from '../types';

export interface ConnectionMeta {
  favorite: boolean;
  groupId: string | null;
  lastUsedAt: number;
}

export interface ConnectionGroup {
  id: string;
  name: string;
}

export const CONNECTION_META_STORAGE_KEY = 'seelelink-connection-meta';
export const CONNECTION_GROUPS_STORAGE_KEY = 'seelelink-connection-groups';
export const DEFAULT_CONNECTION_META: ConnectionMeta = {
  favorite: false,
  groupId: null,
  lastUsedAt: 0,
};

export interface MetaStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function resolveStorage(storage?: MetaStorageLike | null): MetaStorageLike | null {
  if (storage) return storage;
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* storage unavailable */
  }
  return null;
}

export function normalizeMetaEntry(entry: Partial<ConnectionMeta> | null | undefined): ConnectionMeta {
  return {
    favorite: entry?.favorite === true,
    groupId: typeof entry?.groupId === 'string' && entry.groupId.length > 0 ? entry.groupId : null,
    lastUsedAt: typeof entry?.lastUsedAt === 'number' && Number.isFinite(entry.lastUsedAt)
      ? Math.max(0, entry.lastUsedAt)
      : 0,
  };
}

/**
 * Merge persisted metadata with the optional legacy fields on SavedConn.
 * Every connection gets an entry; old configs without fields get defaults.
 */
export function normalizeConnectionMeta(
  conns: SavedConn[],
  stored?: Record<string, ConnectionMeta> | null,
): Record<string, ConnectionMeta> {
  const out: Record<string, ConnectionMeta> = {};
  for (const [id, entry] of Object.entries(stored || {})) {
    if (id) out[id] = normalizeMetaEntry(entry);
  }
  for (const conn of Array.isArray(conns) ? conns : []) {
    if (!conn || !conn.id) continue;
    const storedEntry = out[conn.id];
    const legacyFavorite = typeof conn.favorite === 'boolean' ? conn.favorite : false;
    const legacyGroupId = conn.groupId !== undefined
      ? (typeof conn.groupId === 'string' && conn.groupId.length > 0 ? conn.groupId : null)
      : null;
    const legacyLastUsed = typeof conn.lastUsedAt === 'number' && Number.isFinite(conn.lastUsedAt)
      ? Math.max(0, conn.lastUsedAt)
      : 0;
    const favorite = storedEntry && typeof storedEntry.favorite === 'boolean' ? storedEntry.favorite : legacyFavorite;
    const groupId = storedEntry && storedEntry.groupId !== undefined ? storedEntry.groupId : legacyGroupId;
    const lastUsedAt = Math.max(storedEntry?.lastUsedAt || 0, legacyLastUsed);
    out[conn.id] = { favorite, groupId, lastUsedAt };
  }
  return out;
}

export function favoriteIdsFromMeta(meta: Record<string, ConnectionMeta> | null | undefined): string[] {
  return Object.entries(meta || {})
    .filter(([, entry]) => entry.favorite === true)
    .map(([id]) => id);
}

export function recentIdsFromMeta(
  meta: Record<string, ConnectionMeta> | null | undefined,
  limit = 8,
): string[] {
  return Object.entries(meta || {})
    .filter(([, entry]) => entry.lastUsedAt > 0)
    .sort((a, b) => b[1].lastUsedAt - a[1].lastUsedAt)
    .slice(0, Math.max(0, limit))
    .map(([id]) => id);
}

export function loadConnectionMeta(storage?: MetaStorageLike | null): Record<string, ConnectionMeta> {
  const store = resolveStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(CONNECTION_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, ConnectionMeta> = {};
    for (const [id, entry] of Object.entries(parsed)) {
      if (id) out[id] = normalizeMetaEntry(entry as Partial<ConnectionMeta>);
    }
    return out;
  } catch {
    return {};
  }
}

export function saveConnectionMeta(
  meta: Record<string, ConnectionMeta>,
  storage?: MetaStorageLike | null,
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(CONNECTION_META_STORAGE_KEY, JSON.stringify(meta || {}));
  } catch {
    /* ignore quota/security errors */
  }
}

export function loadConnectionGroups(storage?: MetaStorageLike | null): ConnectionGroup[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(CONNECTION_GROUPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((g): g is ConnectionGroup => !!g && typeof g.id === 'string' && typeof g.name === 'string')
      .map((g) => ({ id: g.id, name: g.name }));
  } catch {
    return [];
  }
}

export function saveConnectionGroups(
  groups: ConnectionGroup[],
  storage?: MetaStorageLike | null,
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(CONNECTION_GROUPS_STORAGE_KEY, JSON.stringify(Array.isArray(groups) ? groups : []));
  } catch {
    /* ignore quota/security errors */
  }
}

/** Create a group with a stable unique id (slug + numeric suffix on collision). */
export function createConnectionGroup(
  name: string,
  existing: ConnectionGroup[],
): ConnectionGroup {
  const clean = String(name || '').trim();
  if (!clean) return { id: '', name: '' };
  const base = clean
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'group';
  const ids = new Set((existing || []).map((g) => g.id));
  let id = `group-${base}`;
  let n = 2;
  while (ids.has(id)) id = `group-${base}-${n++}`;
  return { id, name: clean };
}
