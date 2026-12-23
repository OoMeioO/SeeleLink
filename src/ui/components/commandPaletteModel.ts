/**
 * commandPaletteModel.ts — pure palette data / search / selection logic
 *
 * Kept free of React and DOM so the command palette behavior (grouping,
 * search matching, empty state, page switching, keyboard selection) can be
 * unit-tested in the node environment.
 */
import type { SavedConn, LayoutPreset } from '../types';
import type { WorkSession } from '../store/workspaceStore';
import type { ShortcutPlatform } from '../shortcuts';
import { getShortcutLabel } from '../shortcuts';
import {
  getActionUnavailableHint,
  isActionAvailable,
  type CommandActionContext,
  type CommandActionDef,
  type CommandActionId,
  type PaletteTabType,
} from '../commandActions';

export type PaletteSectionId =
  | 'recent' | 'favorites' | 'connections' | 'sessions' | 'presets' | 'pages' | 'actions' | 'settings';

export type PaletteRowKind = 'connection' | 'session' | 'preset' | 'action' | 'page' | 'hint';

export interface PalettePresetLite {
  id: string;
  name: string;
  description?: string;
  category?: string;
}

export interface PaletteRow {
  id: string;
  kind: PaletteRowKind;
  section: PaletteSectionId;
  title: string;
  /** Secondary text (endpoint, kind, action hint, placeholder note). */
  hint?: string;
  /** Right-aligned keyboard shortcut label. */
  shortcut?: string;
  /** Semantic icon key mapped to a lucide icon by the component. */
  icon: string;
  /** Protocol badge key (ssh/serial/netserial/android/ftp/ir/device). */
  badge?: string;
  keywords: string[];
  actionId?: CommandActionId;
  tab?: PaletteTabType;
  disabled?: boolean;
  data?: {
    connectionId?: string;
    sessionKey?: string;
    presetId?: string;
  };
}

export interface PaletteSection {
  id: PaletteSectionId;
  title: string;
  rows: PaletteRow[];
}

export interface BuildPaletteInput {
  query: string;
  connections: SavedConn[];
  sessions: WorkSession[];
  activeKey?: string | null;
  recentConnectionIds?: string[];
  favoriteConnectionIds?: string[];
  presets?: PalettePresetLite[];
  actions: CommandActionDef[];
  actionContext: CommandActionContext;
  platform?: ShortcutPlatform;
  themeName?: string;
  nextThemeName?: string;
  layoutPreset?: LayoutPreset;
  pagesMode?: boolean;
}

export interface PaletteModel {
  query: string;
  sections: PaletteSection[];
  /** Flattened selectable rows (disabled / hint rows excluded). */
  selectable: PaletteRow[];
  isPagesMode: boolean;
  /** Set when a non-empty query has no results. */
  emptyMessage?: string;
  /** Suggested common actions shown alongside "没有匹配项". */
  suggestions: PaletteRow[];
}

export const NO_MATCH_MESSAGE = '没有匹配项';

// ── Tab pages (window:switchTab reachability) ────────────────────────────────

export interface PalettePageDef {
  tab: PaletteTabType;
  label: string;
  hint: string;
  icon: string;
  badge?: string;
}

/** All TabType values — kept in sync with App.tsx `TabType`. */
export const PALETTE_PAGES: PalettePageDef[] = [
  { tab: 'ssh', label: 'SSH', hint: 'SSH 连接与会话', icon: 'terminal', badge: 'ssh' },
  { tab: 'serial', label: 'Serial', hint: '本地串口连接与可用串口', icon: 'cable', badge: 'serial' },
  { tab: 'netserial', label: 'Tailnet 串口', hint: 'Tailnet 配对、发现与网络串口', icon: 'network', badge: 'netserial' },
  { tab: 'powershell', label: 'PowerShell', hint: 'Windows 本地 Shell', icon: 'terminal', badge: 'device' },
  { tab: 'cmd', label: '本地 Shell（Bash / Zsh / CMD）', hint: '本地终端', icon: 'terminal', badge: 'device' },
  { tab: 'websocket', label: 'WebSocket', hint: 'ws:// / wss:// 终端', icon: 'globe', badge: 'device' },
  { tab: 'android', label: 'Android', hint: 'Android 设备投屏与控制', icon: 'smartphone', badge: 'android' },
  { tab: 'ftp', label: 'FTP', hint: 'FTP 文件传输', icon: 'folder', badge: 'ftp' },
  { tab: 'device', label: '设备（局域网 Device Agent）', hint: '局域网设备能力页', icon: 'monitor', badge: 'device' },
  { tab: 'adb-bridge', label: 'ADB Bridge', hint: 'ADB 反向隧道（设置 → 集成）', icon: 'network', badge: 'device' },
  { tab: 'ir', label: 'IR 红外', hint: 'IR 遥控器与设备', icon: 'tv', badge: 'ir' },
  { tab: 'ir-library', label: 'IR 指令库', hint: 'IR 指令库（设置 → 工具：命令库 / 序列 / 类型配置）', icon: 'tv', badge: 'ir' },
  { tab: 'presets', label: '预设', hint: '操作预设库（设置 → 工具）', icon: 'play' },
  { tab: 'logs', label: '日志会话', hint: '设备 logcat 托管日志（设置 → 工具）', icon: 'file' },
  { tab: 'settings', label: '设置', hint: '外观、集成、工作区与关于', icon: 'settings' },
];

// ── Helpers ──────────────────────────────────────────────────────────────────

export function normalizeQuery(query: string): string {
  return (query || '').trim().toLowerCase();
}

/** Every whitespace-separated token must appear in at least one field. */
export function matchesQuery(query: string, fields: Array<string | undefined | null>): boolean {
  const q = normalizeQuery(query);
  if (!q) return true;
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  return q.split(/\s+/).every((token) => haystack.includes(token));
}

function endpointFor(conn: SavedConn): string {
  switch (conn.type) {
    case 'ssh':
      return `${conn.username ? `${conn.username}@` : ''}${conn.host || ''}${conn.port ? `:${conn.port}` : ''}`;
    case 'serial':
      return `${conn.serialPort || '串口'}${conn.baudRate ? ` · ${conn.baudRate}` : ''}`;
    case 'netserial':
      return `${conn.serialHost || conn.host || ''}${conn.serialTcpPort || conn.port ? `:${conn.serialTcpPort || conn.port}` : ''}`;
    case 'ftp':
      return `${conn.host || ''}${conn.port ? `:${conn.port}` : ''}`;
    case 'websocket':
      return conn.url || '';
    case 'powershell':
    case 'cmd':
      return '本地 Shell';
    default:
      return conn.host || conn.url || conn.serialPort || '';
  }
}

const CONN_KIND_LABELS: Record<string, string> = {
  ssh: 'SSH',
  serial: 'Serial',
  netserial: 'Tailnet 串口',
  powershell: 'PowerShell',
  cmd: 'Shell',
  websocket: 'WebSocket',
  ftp: 'FTP',
  android: 'Android',
  ir: 'IR',
  device: '设备',
};

function badgeForConnType(type: string): string {
  switch (type) {
    case 'ssh': return 'ssh';
    case 'serial': return 'serial';
    case 'netserial': return 'netserial';
    case 'ftp': return 'ftp';
    case 'android': return 'android';
    case 'ir': return 'ir';
    case 'websocket': return 'websocket';
    default: return 'device';
  }
}

function iconForConnType(type: string): string {
  switch (type) {
    case 'ssh':
    case 'powershell':
    case 'cmd':
      return 'terminal';
    case 'serial': return 'cable';
    case 'netserial': return 'network';
    case 'ftp': return 'folder';
    case 'websocket': return 'globe';
    default: return 'device';
  }
}

function iconForSessionKind(kind: string): string {
  switch (kind) {
    case 'ssh':
    case 'powershell':
    case 'cmd':
      return 'terminal';
    case 'serial': return 'cable';
    case 'netserial': return 'network';
    case 'ftp': return 'folder';
    case 'android': return 'smartphone';
    case 'ir': return 'tv';
    case 'websocket': return 'globe';
    default: return 'monitor';
  }
}

function buildConnectionRow(
  conn: SavedConn,
  section: PaletteSectionId,
  extraKeywords: string[] = [],
): PaletteRow {
  const endpoint = endpointFor(conn);
  const kindLabel = CONN_KIND_LABELS[conn.type] || conn.type;
  return {
    id: `conn:${conn.id}`,
    kind: 'connection',
    section,
    title: conn.name || endpoint || conn.id,
    hint: endpoint || kindLabel,
    icon: iconForConnType(conn.type),
    badge: badgeForConnType(conn.type),
    keywords: [
      conn.name, conn.type, kindLabel, endpoint, conn.host, conn.username,
      conn.serialPort, conn.url, conn.id, ...extraKeywords,
    ].filter(Boolean) as string[],
    data: { connectionId: conn.id },
  };
}

function buildSessionRow(sess: WorkSession, activeKey?: string | null): PaletteRow {
  const kindLabel = CONN_KIND_LABELS[sess.kind] || sess.kind;
  const endpoint = sess.conn ? endpointFor(sess.conn) : '';
  const isActive = !!activeKey && activeKey === sess.key;
  return {
    id: `session:${sess.key}`,
    kind: 'session',
    section: 'sessions',
    title: sess.title || sess.conn?.name || sess.key,
    hint: `${isActive ? '当前会话 · ' : ''}${kindLabel}${endpoint ? ` · ${endpoint}` : ''}`,
    icon: iconForSessionKind(sess.kind),
    badge: badgeForConnType(sess.kind),
    keywords: [sess.title, sess.key, sess.kind, kindLabel, endpoint, sess.conn?.name].filter(Boolean) as string[],
    data: { sessionKey: sess.key },
  };
}

function buildPresetRow(preset: PalettePresetLite): PaletteRow {
  return {
    id: `preset:${preset.id}`,
    kind: 'preset',
    section: 'presets',
    title: preset.name || preset.id,
    hint: preset.description || preset.category || '操作预设',
    icon: 'play',
    keywords: [preset.name, preset.id, preset.description, preset.category, '预设', 'preset'].filter(Boolean) as string[],
    data: { presetId: preset.id },
  };
}

function buildActionHint(def: CommandActionDef, input: BuildPaletteInput): string {
  if (!isActionAvailable(def, input.actionContext)) {
    return getActionUnavailableHint(def, input.actionContext) || def.hint;
  }
  if (def.id === 'ui:switchTheme') {
    const cur = input.themeName || input.actionContext.currentThemeName || '当前主题';
    const next = input.nextThemeName || input.actionContext.nextThemeName;
    return next ? `当前：${cur} → ${next}` : `当前：${cur}`;
  }
  if (def.id === 'ui:switchLayout') {
    const layout = input.layoutPreset || input.actionContext.currentLayout;
    const cur = layout === 'classic' ? '经典' : 'Omni';
    const next = cur === '经典' ? 'Omni' : '经典';
    return `当前：${cur} → ${next}（N1 接入后生效）`;
  }
  return def.hint;
}

function buildActionRow(def: CommandActionDef, input: BuildPaletteInput): PaletteRow {
  const available = isActionAvailable(def, input.actionContext);
  return {
    id: `action:${def.id}`,
    kind: 'action',
    section: def.section === 'settings' ? 'settings' : 'actions',
    title: def.label,
    hint: buildActionHint(def, input),
    shortcut: def.shortcutAction ? getShortcutLabel(def.shortcutAction, input.platform || '') : undefined,
    icon: def.icon,
    keywords: [def.id, def.label, def.hint, ...def.keywords],
    actionId: def.id,
    disabled: !available,
  };
}

export function buildPageRows(query = ''): PaletteRow[] {
  return PALETTE_PAGES
    .filter((page) => matchesQuery(query, [page.tab, page.label, page.hint, '页面', 'switchTab', 'window:switchTab']))
    .map((page) => ({
      id: `page:${page.tab}`,
      kind: 'page' as const,
      section: 'actions' as const,
      title: page.label,
      hint: page.hint,
      icon: page.icon,
      badge: page.badge,
      actionId: 'window:switchTab' as const,
      tab: page.tab,
      keywords: [page.tab, page.label, page.hint, '页面', 'switchTab', 'window:switchTab'],
    }));
}

function placeholderRow(section: PaletteSectionId, title: string, hint: string, icon: string): PaletteRow {
  return {
    id: `hint:${section}:${title}`,
    kind: 'hint',
    section,
    title,
    hint,
    icon,
    keywords: [],
    disabled: true,
  };
}

export function flattenSelectableRows(sections: PaletteSection[]): PaletteRow[] {
  return sections.flatMap((section) => section.rows).filter((row) => !row.disabled && row.kind !== 'hint');
}

/** Build the grouped palette model for the current query/mode. */
export function buildPaletteModel(input: BuildPaletteInput): PaletteModel {
  const query = normalizeQuery(input.query);
  const platform = input.platform || '';

  if (input.pagesMode) {
    const pageRows = buildPageRows(query);
    const sections: PaletteSection[] = pageRows.length > 0
      ? [{ id: 'actions', title: '切换页面', rows: pageRows }]
      : [];
    const selectable = flattenSelectableRows(sections);
    return {
      query,
      sections,
      selectable,
      isPagesMode: true,
      emptyMessage: query && pageRows.length === 0 ? NO_MATCH_MESSAGE : undefined,
      suggestions: pageRows.length === 0 ? buildPageRows('').slice(0, 6) : [],
    };
  }

  const actions = input.actions;
  const commonActionRows = actions
    .filter((a) => a.common)
    .map((a) => buildActionRow(a, input));

  // ── Empty query: recent + favorites + common actions ───────────────────
  if (!query) {
    const connById = new Map(input.connections.map((c) => [c.id, c]));
    const recentIds = input.recentConnectionIds || [];
    const favoriteIds = input.favoriteConnectionIds || [];

    const recentRows: PaletteRow[] = [];
    for (const id of recentIds) {
      const conn = connById.get(id);
      if (conn) recentRows.push(buildConnectionRow(conn, 'recent', ['最近']));
    }
    if (recentRows.length === 0) {
      recentRows.push(placeholderRow('recent', '暂无最近连接', '打开连接后会显示在这里', 'clock'));
    }

    const favoriteRows: PaletteRow[] = [];
    for (const id of favoriteIds) {
      const conn = connById.get(id);
      if (conn) favoriteRows.push(buildConnectionRow(conn, 'favorites', ['收藏']));
    }
    if (favoriteRows.length === 0) {
      favoriteRows.push(placeholderRow('favorites', '暂无收藏连接', 'N1 连接库将支持收藏', 'star'));
    }

    const sections: PaletteSection[] = [
      { id: 'recent', title: '最近连接', rows: recentRows },
      { id: 'favorites', title: '收藏', rows: favoriteRows },
      { id: 'actions', title: '常用动作', rows: commonActionRows },
    ];
    return {
      query,
      sections,
      selectable: flattenSelectableRows(sections),
      isPagesMode: false,
      suggestions: [],
    };
  }

  // ── Non-empty query: search across groups ─────────────────────────────
  const sections: PaletteSection[] = [];

  const connectionRows = input.connections
    .map((conn) => ({ conn, row: buildConnectionRow(conn, 'connections') }))
    .filter(({ row }) => matchesQuery(query, row.keywords))
    .map(({ row }) => row);
  if (connectionRows.length > 0) {
    sections.push({ id: 'connections', title: '连接', rows: connectionRows });
  }

  const sessionRows = input.sessions
    .map((sess) => buildSessionRow(sess, input.activeKey))
    .filter((row) => matchesQuery(query, row.keywords));
  if (sessionRows.length > 0) {
    sections.push({ id: 'sessions', title: '会话', rows: sessionRows });
  }

  const presetRows = (input.presets || [])
    .map((preset) => buildPresetRow(preset))
    .filter((row) => matchesQuery(query, row.keywords));
  if (presetRows.length > 0) {
    sections.push({ id: 'presets', title: '预设', rows: presetRows });
  }

  // v4.3: main search can also jump straight to pages/tools (IR 指令库, ADB Bridge, …).
  const pageRows = buildPageRows(query);
  if (pageRows.length > 0) {
    sections.push({ id: 'pages', title: '页面', rows: pageRows });
  }

  const actionRows = actions
    .filter((a) => a.section === 'actions')
    .map((a) => buildActionRow(a, input))
    .filter((row) => matchesQuery(query, row.keywords));
  if (actionRows.length > 0) {
    sections.push({ id: 'actions', title: '动作', rows: actionRows });
  }

  const settingRows = actions
    .filter((a) => a.section === 'settings')
    .map((a) => buildActionRow(a, input))
    .filter((row) => matchesQuery(query, row.keywords));
  if (settingRows.length > 0) {
    sections.push({ id: 'settings', title: '设置', rows: settingRows });
  }

  const selectable = flattenSelectableRows(sections);
  if (sections.length === 0) {
    return {
      query,
      sections: [],
      selectable: [],
      isPagesMode: false,
      emptyMessage: NO_MATCH_MESSAGE,
      suggestions: commonActionRows.filter((row) => !row.disabled),
    };
  }

  return {
    query,
    sections,
    selectable,
    isPagesMode: false,
    suggestions: [],
  };
}

// ── Keyboard selection helpers ───────────────────────────────────────────────

export function getInitialActiveIndex(rows: PaletteRow[]): number {
  return rows.length > 0 ? 0 : -1;
}

/** Move through selectable rows with wrap-around (↑ = -1, ↓ = +1). */
export function moveActiveIndex(rows: PaletteRow[], currentIndex: number, delta: number): number {
  if (rows.length === 0) return -1;
  if (currentIndex < 0) return delta >= 0 ? 0 : rows.length - 1;
  return (currentIndex + delta + rows.length) % rows.length;
}

/** Find the selectable row matching a DOM `data-palette-row` id. */
export function findRowIndexById(rows: PaletteRow[], id: string | null | undefined): number {
  if (!id) return -1;
  return rows.findIndex((row) => row.id === id);
}
