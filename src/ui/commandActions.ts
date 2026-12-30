/**
 * commandActions.ts — Command palette action registry (N0)
 *
 * Action ids use colon notation and mirror the Control API / WebBridge names
 * wherever an equivalent command exists (verified against
 * docs/generated-api-inventory.md). UI-only actions use the `ui:` prefix and
 * are explicitly marked `contracts.uiOnly` so they are never mistaken for a
 * four-entry contract.
 */
import type { LayoutPreset } from './types';
import type { SessionKind } from './store/workspaceStore';
import type { GlobalShortcutAction, ShortcutPlatform } from './shortcuts';

/**
 * TabType values reachable via `window:switchTab` (kept in sync with App.tsx)
 * plus UI-only tool routes such as `ir-library` (Settings → 工具 → IR 指令库).
 */
export type PaletteTabType =
  | 'ssh' | 'serial' | 'netserial' | 'powershell' | 'cmd' | 'websocket'
  | 'android' | 'ftp' | 'device' | 'adb-bridge' | 'ir' | 'presets' | 'logs' | 'settings'
  | 'ir-library';

export type NewConnectionTarget =
  | 'ssh' | 'serial' | 'ftp' | 'websocket' | 'shell'
  | 'ir' | 'netserial' | 'android';

export type CommandActionId =
  | 'ui:openSettings'
  | 'ui:openIrLibrary'
  | 'ui:openAdbBridge'
  | 'ui:goHome'
  | 'ui:switchTheme'
  | 'ui:switchLayout'
  | 'ui:openShortcuts'
  | 'ui:toggleInspector'
  | 'ui:newConnection'
  | 'ui:newFtp'
  | 'ui:newIr'
  | 'ui:newWebsocket'
  | 'ui:newShell'
  | 'ui:disconnect'
  | 'ui:reconnect'
  | 'ui:copySshCommand'
  | 'ui:openInSplit'
  | 'ssh:connect'
  | 'serial:connect'
  | 'netSerial:pair'
  | 'android:scanNetwork'
  | 'log-session:list'
  | 'presets:list'
  | 'presets:get'
  | 'adb:getStatus'
  | 'window:switchTab';

export type CommandActionIcon =
  | 'settings' | 'palette' | 'layout' | 'keyboard' | 'panel' | 'plus'
  | 'terminal' | 'cable' | 'network' | 'smartphone' | 'file' | 'play'
  | 'folder' | 'tv' | 'globe' | 'power' | 'refresh' | 'copy' | 'split';

/** Execution context supplied by App (keeps the registry pure & testable). */
export interface CommandActionContext {
  platform?: ShortcutPlatform;
  hasActiveSession: boolean;
  activeSessionKind?: SessionKind | null;
  currentThemeId?: string | null;
  currentThemeName?: string;
  nextThemeName?: string;
  currentLayout: LayoutPreset;
  /** v4.3: return to the Home overview (same as clicking the global-bar view name). */
  goHome?: () => void;
  openSettings: () => void;
  /** v4.3: Settings → 工具 → IR 指令库 (command library / sequences / types). */
  openIrLibrary: () => void;
  /** v4.3: Settings → 集成 → ADB Bridge. */
  openAdbBridge: () => void;
  openShortcuts: () => void;
  switchTheme: (themeId?: string) => void;
  switchLayout: (preset?: LayoutPreset) => void;
  newConnection: (target?: NewConnectionTarget) => void;
  disconnectActive: () => void;
  reconnectActive: () => void;
  copySshCommand: () => void;
  openInSplit: () => void;
  switchTab: (tab: PaletteTabType) => void;
  openPresets: () => void;
  openLogs: () => void;
  pairNetSerial: () => void;
  scanAndroid: () => void;
  getAdbStatus: () => void;
  toggleInspector: () => void;
}

export interface CommandActionContracts {
  controlApi?: string;
  webBridge?: string;
  mcp?: string;
  /** True when the action exists only in the UI / internal IPC. */
  uiOnly?: boolean;
  note?: string;
}

export interface CommandActionDef {
  id: CommandActionId;
  label: string;
  hint: string;
  section: 'actions' | 'settings';
  /** Shown in the palette empty state's 常用动作 section. */
  common?: boolean;
  keywords: string[];
  icon: CommandActionIcon;
  shortcutAction?: GlobalShortcutAction | 'close-tab' | 'next-tab' | 'prev-tab' | 'focus-search';
  contracts: CommandActionContracts;
  when?: (ctx: CommandActionContext) => boolean;
  unavailableHint?: (ctx: CommandActionContext) => string;
  run: (ctx: CommandActionContext) => void | Promise<void>;
}

const UI_ONLY: CommandActionContracts = { uiOnly: true };

export const COMMAND_ACTIONS: CommandActionDef[] = [
  // ── 设置 ──────────────────────────────────────────────────────────────
  {
    id: 'ui:openSettings',
    label: '打开设置',
    hint: '外观、集成、工作区与关于',
    section: 'settings',
    common: true,
    keywords: ['设置', 'settings', '偏好', '外观', '配置'],
    icon: 'settings',
    shortcutAction: 'open-settings',
    contracts: UI_ONLY,
    run: (ctx) => ctx.openSettings(),
  },
  {
    id: 'ui:openIrLibrary',
    label: '打开 IR 指令库',
    hint: '设置 → 工具 → IR 指令库（命令库 / 序列 / 类型配置）',
    section: 'settings',
    keywords: ['ir', '红外', '指令库', 'ir-library', 'ir library', 'library', '命令库', '序列', '类型配置', '工具', '设置'],
    icon: 'tv',
    contracts: UI_ONLY,
    run: (ctx) => ctx.openIrLibrary(),
  },
  {
    id: 'ui:openAdbBridge',
    label: '打开 ADB Bridge',
    hint: '设置 → 集成 → ADB Bridge（ADB 反向隧道）',
    section: 'settings',
    keywords: ['adb', 'bridge', 'adb bridge', 'adb-bridge', '反向隧道', '隧道', '端口转发', '集成', '设置', 'android'],
    icon: 'network',
    contracts: UI_ONLY,
    run: (ctx) => ctx.openAdbBridge(),
  },
  {
    id: 'ui:goHome',
    label: '返回首页',
    hint: '回到开始连接总览（最近会话 + 新建连接）',
    section: 'settings',
    common: true,
    keywords: ['首页', 'home', '连接库', '总览', '开始连接'],
    icon: 'layout',
    contracts: UI_ONLY,
    run: (ctx) => { ctx.goHome?.(); },
  },
  {
    id: 'ui:switchTheme',
    label: '切换主题',
    hint: '切换到下一个主题（Atelier 曜石 / 月白等）',
    section: 'settings',
    common: true,
    keywords: ['主题', 'theme', 'atelier', '曜石', '月白', '外观', '切换'],
    icon: 'palette',
    contracts: UI_ONLY,
    run: (ctx) => ctx.switchTheme(),
  },
  {
    id: 'ui:switchLayout',
    label: '切换布局预设',
    hint: 'Omni 统一连接库 / 经典协议标签布局',
    section: 'settings',
    common: true,
    keywords: ['布局', 'layout', 'omni', 'classic', '经典', '预设', '切换'],
    icon: 'layout',
    contracts: UI_ONLY,
    run: (ctx) => ctx.switchLayout(ctx.currentLayout === 'classic' ? 'omni' : 'classic'),
  },
  {
    id: 'ui:openShortcuts',
    label: '快捷键速查',
    hint: '查看所有键盘快捷键',
    section: 'settings',
    common: true,
    keywords: ['快捷键', 'shortcut', 'keyboard', '帮助', '热键'],
    icon: 'keyboard',
    shortcutAction: 'shortcut-sheet',
    contracts: UI_ONLY,
    run: (ctx) => ctx.openShortcuts(),
  },
  {
    id: 'ui:toggleInspector',
    label: '切换检查器',
    hint: '检查器面板（N1/N2 接入，当前为占位）',
    section: 'settings',
    keywords: ['检查器', 'inspector', '面板', '侧栏'],
    icon: 'panel',
    shortcutAction: 'toggle-inspector',
    contracts: UI_ONLY,
    run: (ctx) => ctx.toggleInspector(),
  },

  // ── 动作 ──────────────────────────────────────────────────────────────
  {
    id: 'ui:newConnection',
    label: '新建连接',
    hint: '选择协议并新建连接（简版）',
    section: 'actions',
    common: true,
    keywords: ['新建', '连接', 'new', 'connection', 'add', '添加'],
    icon: 'plus',
    shortcutAction: 'new-connection',
    contracts: UI_ONLY,
    run: (ctx) => ctx.newConnection(),
  },
  {
    id: 'ssh:connect',
    label: '新建 SSH 连接',
    hint: '主机、端口、用户名与认证',
    section: 'actions',
    common: true,
    keywords: ['ssh', '新建', '连接', '远程', '主机'],
    icon: 'terminal',
    contracts: { controlApi: 'ssh:connect', webBridge: 'ssh:connect', mcp: 'ssh_connect' },
    run: (ctx) => ctx.newConnection('ssh'),
  },
  {
    id: 'serial:connect',
    label: '新建串口连接',
    hint: '扫描本机串口并新建连接（8N1 / 显式波特率 + USB 物理口绑定）',
    section: 'actions',
    common: true,
    keywords: ['串口', 'serial', 'com', '波特率', '扫描', '新建'],
    icon: 'cable',
    contracts: { controlApi: 'serial:connect', webBridge: 'serial:connect', mcp: 'serial_connect' },
    run: (ctx) => ctx.newConnection('serial'),
  },
  {
    id: 'netSerial:pair',
    label: '配对 Tailnet 节点',
    hint: '打开 Tailnet 串口配对页（本地显式操作，不自动连接）',
    section: 'actions',
    keywords: ['tailnet', '配对', 'pair', '网络串口', 'netserial', '节点'],
    icon: 'network',
    contracts: {
      controlApi: 'netSerial:pair',
      webBridge: 'netSerial:pair',
      note: '本地专用；远程/WebBridge 拒绝；MCP 清单无同名工具',
    },
    run: (ctx) => ctx.pairNetSerial(),
  },
  {
    id: 'android:scanNetwork',
    label: '扫描 Android 设备',
    hint: '显式扫描局域网并连接 Android 设备',
    section: 'actions',
    keywords: ['android', '安卓', '扫描', 'scan', 'adb', '设备'],
    icon: 'smartphone',
    contracts: { controlApi: 'android:scanNetwork', webBridge: 'android:scanNetwork', mcp: 'android_scan_network' },
    run: (ctx) => ctx.scanAndroid(),
  },
  {
    id: 'log-session:list',
    label: '打开日志会话',
    hint: '设备 logcat 托管日志会话（工具；区别于会话日志）',
    section: 'actions',
    keywords: ['日志', 'log', 'logcat', '日志会话', 'logs', '工具'],
    icon: 'file',
    contracts: {
      webBridge: 'log-session:list',
      mcp: 'log_session_list',
      note: '仅 WebBridge/MCP，不在 Control API 133 条',
    },
    run: (ctx) => ctx.openLogs(),
  },
  {
    id: 'presets:list',
    label: '打开预设',
    hint: '浏览并运行操作预设（工具）',
    section: 'actions',
    keywords: ['预设', 'preset', '运行', 'runbook', '工具'],
    icon: 'play',
    contracts: {
      webBridge: 'presets:list',
      mcp: 'presets_list',
      note: '仅 WebBridge/MCP，不在 Control API 133 条',
    },
    run: (ctx) => ctx.openPresets(),
  },
  {
    id: 'presets:get',
    label: '查看预设详情',
    hint: '打开预设并查看参数与步骤',
    section: 'actions',
    keywords: ['预设', 'preset', '详情', 'get', '参数'],
    icon: 'play',
    contracts: {
      webBridge: 'presets:get',
      mcp: 'presets_get',
      note: '仅 WebBridge/MCP，不在 Control API 133 条',
    },
    run: (ctx) => ctx.openPresets(),
  },
  {
    id: 'adb:getStatus',
    label: '刷新 ADB 状态',
    hint: '查询当前 ADB 设备列表',
    section: 'actions',
    keywords: ['adb', '状态', 'status', '设备', 'android'],
    icon: 'smartphone',
    contracts: {
      webBridge: 'adb:getStatus',
      mcp: 'adb_get_status',
      note: 'main.cjs 已有 adb:getStatus；生成清单未列入 Control API 列表',
    },
    run: (ctx) => ctx.getAdbStatus(),
  },
  {
    id: 'window:switchTab',
    label: '切换页面…',
    hint: '打开任意页面（全部 TabType 可达）',
    section: 'actions',
    keywords: ['页面', '切换', 'tab', '导航', 'switch', '设置', '日志', '预设'],
    icon: 'layout',
    contracts: { controlApi: 'window:switchTab', webBridge: 'window:switchTab', mcp: 'window_switch_tab' },
    run: (ctx) => ctx.switchTab('settings'),
  },
  {
    id: 'ui:newFtp',
    label: '新建 FTP 连接',
    hint: '主机、端口、用户名与密码',
    section: 'actions',
    keywords: ['ftp', '文件', '新建', '连接'],
    icon: 'folder',
    contracts: UI_ONLY,
    run: (ctx) => ctx.newConnection('ftp'),
  },
  {
    id: 'ui:newIr',
    label: '新建 IR 设备',
    hint: '打开 IR 设备页（遥控器）',
    section: 'actions',
    keywords: ['ir', '红外', '遥控', '设备'],
    icon: 'tv',
    contracts: UI_ONLY,
    run: (ctx) => ctx.newConnection('ir'),
  },
  {
    id: 'ui:newWebsocket',
    label: '新建 WebSocket 连接',
    hint: '连接到 ws:// 或 wss:// 地址',
    section: 'actions',
    keywords: ['websocket', 'ws', '新建', '连接'],
    icon: 'globe',
    contracts: UI_ONLY,
    run: (ctx) => ctx.newConnection('websocket'),
  },
  {
    id: 'ui:newShell',
    label: '新建本地 Shell',
    hint: 'PowerShell / Zsh / CMD 本地终端',
    section: 'actions',
    keywords: ['shell', '终端', 'bash', 'zsh', 'powershell', 'cmd', '本地'],
    icon: 'terminal',
    contracts: UI_ONLY,
    run: (ctx) => ctx.newConnection('shell'),
  },
  {
    id: 'ui:disconnect',
    label: '断开当前会话',
    hint: '关闭并断开当前活动会话',
    section: 'actions',
    keywords: ['断开', 'disconnect', '关闭', '会话'],
    icon: 'power',
    contracts: UI_ONLY,
    when: (ctx) => ctx.hasActiveSession,
    unavailableHint: () => '没有活动的会话',
    run: (ctx) => ctx.disconnectActive(),
  },
  {
    id: 'ui:reconnect',
    label: '重连当前会话',
    hint: '重新连接当前活动会话',
    section: 'actions',
    keywords: ['重连', 'reconnect', '重新连接', '会话'],
    icon: 'refresh',
    contracts: UI_ONLY,
    when: (ctx) => ctx.hasActiveSession,
    unavailableHint: () => '没有活动的会话',
    run: (ctx) => ctx.reconnectActive(),
  },
  {
    id: 'ui:copySshCommand',
    label: '复制 SSH 命令',
    hint: '复制当前 SSH 会话的 ssh 命令行',
    section: 'actions',
    keywords: ['复制', 'ssh', '命令', 'copy'],
    icon: 'copy',
    contracts: UI_ONLY,
    when: (ctx) => ctx.hasActiveSession && ctx.activeSessionKind === 'ssh',
    unavailableHint: () => '当前没有活动的 SSH 会话',
    run: (ctx) => ctx.copySshCommand(),
  },
  {
    id: 'ui:openInSplit',
    label: '在分屏中打开',
    hint: '分屏将在后续版本提供（N2）',
    section: 'actions',
    keywords: ['分屏', 'split', '新窗格', '并排'],
    icon: 'split',
    contracts: UI_ONLY,
    run: (ctx) => ctx.openInSplit(),
  },
];

const ACTION_MAP = new Map<CommandActionId, CommandActionDef>(
  COMMAND_ACTIONS.map((a) => [a.id, a]),
);

export function getActionById(id: CommandActionId): CommandActionDef | undefined {
  return ACTION_MAP.get(id);
}

export function isActionAvailable(action: CommandActionDef, ctx: CommandActionContext): boolean {
  return action.when ? action.when(ctx) : true;
}

export function getActionUnavailableHint(
  action: CommandActionDef,
  ctx: CommandActionContext,
): string | undefined {
  if (isActionAvailable(action, ctx)) return undefined;
  return action.unavailableHint ? action.unavailableHint(ctx) : '当前不可用';
}

/** Actions shown in the palette empty state's 常用动作 section. */
export function getCommonActions(): CommandActionDef[] {
  return COMMAND_ACTIONS.filter((a) => a.common);
}
