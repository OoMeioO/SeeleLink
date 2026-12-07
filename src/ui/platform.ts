/**
 * 渲染层平台能力工具
 *
 * 组件不应该判断 process.platform；统一从后端返回的 AppCapabilities 读取。
 * 这里的函数保持纯函数，便于单测。
 */

import type { AppCapabilities } from './types';

/** 终端标签是否在当前平台可用（powershell 只有 Windows 有） */
export function isShellTabSupported(tabId: string, caps: AppCapabilities | null | undefined): boolean {
  if (!caps) return true; // 能力未加载时先全显示，避免闪动
  if (tabId === 'powershell') return caps.features?.powershell === true;
  return true;
}

/** 终端标签显示名（mac 的 cmd 标签显示 Zsh） */
export function shellTabLabel(tabId: string, caps: AppCapabilities | null | undefined, fallback: string): string {
  const profile = caps?.shells?.find((s) => s.id === tabId);
  return profile?.label || fallback;
}

/** 窗口 chrome 模式：mac 原生红绿灯 / Windows 自绘 / 浏览器无 chrome */
export function windowChromeMode(caps: AppCapabilities | null | undefined, fallbackIsMac: boolean): 'native-traffic-lights' | 'custom' | 'web' {
  if (caps?.window?.chrome) return caps.window.chrome;
  return fallbackIsMac ? 'native-traffic-lights' : 'custom';
}

/** 是否显示窗口内自绘菜单（mac 原生菜单 / 浏览器不显示） */
export function showInWindowMenu(caps: AppCapabilities | null | undefined, fallbackIsMac: boolean): boolean {
  if (caps?.window?.menu) return caps.window.menu === 'in-window';
  return !fallbackIsMac;
}

/** 是否显示窗口控制按钮（只有自绘 chrome 才需要） */
export function showWindowControls(caps: AppCapabilities | null | undefined, fallbackIsMac: boolean): boolean {
  return windowChromeMode(caps, fallbackIsMac) === 'custom';
}

/** 是否支持 GDI 截图后端（仅 Windows） */
export function supportsGdiCapture(caps: AppCapabilities | null | undefined, fallbackIsMac: boolean): boolean {
  if (caps?.features) return caps.features.gdiCapture === true;
  return !fallbackIsMac;
}

/** macOS 全屏时隐藏自绘标题栏（红绿灯与原生标题栏由系统接管） */
export function shouldShowTitleBar(caps: AppCapabilities | null | undefined, isFullScreen: boolean, fallbackIsMac: boolean): boolean {
  if (windowChromeMode(caps, fallbackIsMac) === 'native-traffic-lights' && isFullScreen) return false;
  return true;
}

/**
 * UI 度量：Windows 保持现有密度；macOS 按 HIG 调整
 * （正文 13pt、圆角 6/8/10、状态栏 24/11、侧栏 260、设置页 900）。
 */
export interface UiMetrics {
  baseFontSize: number;
  titleBarHeight: number;
  titleBarPaddingLeft: number;
  tabBarPadding: string;
  tabPillHeight: number;
  tabPillPadding: string;
  tabPillGap: number;
  statusBarHeight: number;
  statusBarFontSize: number;
  radiusSm: number;
  radiusMd: number;
  radiusLg: number;
  sidebarWidth: number;
  sidebarItemInset: number;
  settingsMaxWidth: number;
  settingsPadding: string;
  settingsCardPadding: string;
  settingsTitleSize: number;
}

const WINDOWS_METRICS: UiMetrics = {
  baseFontSize: 12,
  titleBarHeight: 34,
  titleBarPaddingLeft: 16,
  tabBarPadding: '6px 16px',
  tabPillHeight: 32,
  tabPillPadding: '6px 14px',
  tabPillGap: 4,
  statusBarHeight: 22,
  statusBarFontSize: 10,
  radiusSm: 3,
  radiusMd: 4,
  radiusLg: 6,
  sidebarWidth: 250,
  sidebarItemInset: 0,
  settingsMaxWidth: 1040,
  settingsPadding: '20px 28px',
  settingsCardPadding: '14px 16px',
  settingsTitleSize: 16,
};

const MAC_METRICS: UiMetrics = {
  baseFontSize: 13,
  titleBarHeight: 28,
  titleBarPaddingLeft: 84,
  tabBarPadding: '8px 16px',
  tabPillHeight: 28,
  tabPillPadding: '4px 12px',
  tabPillGap: 6,
  statusBarHeight: 24,
  statusBarFontSize: 11,
  radiusSm: 6,
  radiusMd: 8,
  radiusLg: 10,
  sidebarWidth: 260,
  sidebarItemInset: 6,
  settingsMaxWidth: 900,
  settingsPadding: '24px 24px',
  settingsCardPadding: '16px 18px',
  settingsTitleSize: 17,
};

export function getUiMetrics(platform: string | null | undefined): UiMetrics {
  return platform === 'darwin' ? MAC_METRICS : WINDOWS_METRICS;
}

/** 读取当前文档的平台标记（App 加载能力后会同步 data-platform） */
export function currentUiMetrics(): UiMetrics {
  if (typeof document === 'undefined') return WINDOWS_METRICS;
  return getUiMetrics(document.documentElement.dataset.platform);
}
