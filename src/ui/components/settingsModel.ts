/**
 * settingsModel.ts — Settings two-column navigation & appearance helpers (N3)
 */
import type { DesignTheme } from '../themes/types';
import { ATELIER_THEME_ID, ATELIER_LIGHT_THEME_ID } from '../themes/tokens';

export type SettingsSectionId = 'general' | 'appearance' | 'integrations' | 'tools' | 'workspace' | 'about';

export interface SettingsSectionDef {
  id: SettingsSectionId;
  label: string;
  title: string;
  description: string;
  icon: string;
}

export const SETTINGS_SECTIONS: SettingsSectionDef[] = [
  {
    id: 'general',
    label: '通用',
    title: '通用',
    description: '会话日志、后台与启动、窗口截图、SSH 路径跟随与配置文件。',
    icon: 'sliders',
  },
  {
    id: 'appearance',
    label: '外观',
    title: '外观',
    description: '主题、界面缩放、语言、动效与布局（Omni / 经典）。',
    icon: 'palette',
  },
  {
    id: 'integrations',
    label: '集成',
    title: '集成',
    description: 'Control API、MCP Server、WebBridge 与 ADB Bridge 服务。',
    icon: 'plug',
  },
  {
    id: 'tools',
    label: '工具',
    title: '工具',
    description: '预设、日志会话与 IR 指令库；可从 ⌘K 直达。',
    icon: 'wrench',
  },
  {
    id: 'workspace',
    label: '工作区与路径',
    title: '工作区与路径',
    description: '统一工作区根目录与日志、FTP 下载、tmp、截图子项路径。',
    icon: 'folder',
  },
  {
    id: 'about',
    label: '关于与更新',
    title: '关于与更新',
    description: '版本信息与软件更新。',
    icon: 'info',
  },
];

/** Tool pages embedded in Settings → 工具 (v4.3). */
export type SettingsToolId = 'presets' | 'logs' | 'ir-library';

export const SETTINGS_TOOLS: Array<{ id: SettingsToolId; label: string; hint: string }> = [
  { id: 'presets', label: '预设', hint: '设备操作预设（内置 + 插件）' },
  { id: 'logs', label: '日志会话', hint: '按设备浏览托管日志、配额与清理' },
  { id: 'ir-library', label: 'IR 指令库', hint: 'IR 指令、序列与设备类型配置' },
];

export function getSettingsSection(id: SettingsSectionId): SettingsSectionDef {
  return SETTINGS_SECTIONS.find((s) => s.id === id) || SETTINGS_SECTIONS[0];
}

/** Appearance zoom segmented presets (§6.1; 150% included per brief). */
export const ZOOM_PRESETS = [90, 100, 125, 150] as const;

export const ZOOM_MIN = 50;
export const ZOOM_MAX = 200;
export const ZOOM_STEP = 10;

export interface ZoomControlItem {
  value: number;
  /** true for the four fixed presets; false for the custom current-value chip. */
  preset: boolean;
  active: boolean;
}

/**
 * Build the ordered items of the Settings → Appearance zoom bar.
 * Presets stay in ascending order; a non-preset current zoom is inserted at
 * its numeric position so the highlighted item always represents the value.
 */
export function buildZoomItems(
  zoom: number,
  presets: readonly number[] = ZOOM_PRESETS,
): ZoomControlItem[] {
  const values = presets.includes(zoom) ? [...presets] : [...presets, zoom];
  values.sort((a, b) => a - b);
  return values.map((value) => ({
    value,
    preset: presets.includes(value),
    active: value === zoom,
  }));
}

/** Clamp a zoom step to the supported 50–200% range. */
export function stepZoom(zoom: number, delta: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom + delta));
}

export interface LanguageOption {
  value: string;
  label: string;
  note?: string;
}

/** UI copy is Chinese-first (technical names stay English). */
export const LANGUAGE_OPTIONS: LanguageOption[] = [
  { value: 'zh-CN', label: '简体中文', note: '默认；界面文案以中文为主，技术专名保留英文' },
  { value: 'en-US', label: 'English（界面开发中）', note: 'English 界面正在开发中：当前仅记录偏好，界面文案仍为简体中文' },
];

export function isLightDesignTheme(theme: Pick<DesignTheme, 'id' | 'mode'> | null | undefined): boolean {
  if (!theme) return false;
  if (theme.mode) return theme.mode === 'light';
  return theme.id.includes('light');
}

export function isAtelierTheme(id: string | null | undefined): boolean {
  return id === ATELIER_THEME_ID || id === ATELIER_LIGHT_THEME_ID;
}

/** Atelier 曜石 / 月白 always first, then the remaining 16 legacy themes. */
export function sortThemesForSettings(themes: DesignTheme[]): DesignTheme[] {
  const list = Array.isArray(themes) ? themes : [];
  const atelier = list.filter((t) => isAtelierTheme(t.id));
  const rest = list.filter((t) => !isAtelierTheme(t.id));
  return [...atelier, ...rest];
}

export interface ThemeCardModel {
  id: string;
  name: string;
  description: string;
  swatches: [string, string, string];
  mode: 'dark' | 'light';
  active: boolean;
  atelier: boolean;
}

export function buildThemeCards(themes: DesignTheme[], currentId: string | null | undefined): ThemeCardModel[] {
  return sortThemesForSettings(themes).map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    swatches: t.swatches,
    mode: isLightDesignTheme(t) ? 'light' : 'dark',
    active: !!currentId && currentId === t.id,
    atelier: isAtelierTheme(t.id),
  }));
}

export interface MotionPreference {
  reducedMotion: boolean;
}

export function motionPreferenceFromStorage(storage?: Pick<Storage, 'getItem'> | null): MotionPreference {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return { reducedMotion: false };
    return { reducedMotion: store.getItem('seelelink-reduced-motion') === '1' };
  } catch {
    return { reducedMotion: false };
  }
}

export function languageFromStorage(storage?: Pick<Storage, 'getItem'> | null): string {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return 'zh-CN';
    const v = store.getItem('seelelink-ui-language');
    return v && LANGUAGE_OPTIONS.some((o) => o.value === v) ? v : 'zh-CN';
  } catch {
    return 'zh-CN';
  }
}
