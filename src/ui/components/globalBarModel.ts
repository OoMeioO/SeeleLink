/**
 * globalBarModel.ts — pure helpers for GlobalBar capsules / Omnibar (N1)
 */
import type { AdbDeviceStatus } from '../types';
import type { ShortcutPlatform } from '../shortcuts';

export interface ServiceCapsuleItem {
  id: string;
  name: string;
  enabled: boolean;
  running?: boolean;
}

/** D14: service capsule is shown only when at least one service is enabled. */
export function visibleServiceCapsules(services?: ServiceCapsuleItem[] | null): ServiceCapsuleItem[] {
  return (services || []).filter((s) => s && s.enabled);
}

export function formatServiceCapsule(services?: ServiceCapsuleItem[] | null): string {
  const visible = visibleServiceCapsules(services);
  if (visible.length === 0) return '';
  const running = visible.filter((s) => s.running !== false).length;
  return running === visible.length ? `服务 ${visible.length}` : `服务 ${running}/${visible.length}`;
}

export interface AdbCapsuleSummary {
  total: number;
  connected: number;
  unauthorized: number;
  offline: number;
  label: string;
  tone: 'idle' | 'ok' | 'warn';
}

export function formatAdbCapsule(devices?: AdbDeviceStatus[] | null): AdbCapsuleSummary {
  const list = Array.isArray(devices) ? devices : [];
  const connected = list.filter((d) => d.state === 'device').length;
  const unauthorized = list.filter((d) => d.state === 'unauthorized').length;
  const offline = list.filter((d) => d.state === 'offline').length;
  if (list.length === 0) {
    return { total: 0, connected: 0, unauthorized: 0, offline: 0, label: 'ADB 未连接', tone: 'idle' };
  }
  const label = connected > 0
    ? `ADB ${connected}${list.length > connected ? `/${list.length}` : ''}`
    : `ADB ${list.length}（未授权/离线）`;
  return {
    total: list.length,
    connected,
    unauthorized,
    offline,
    label,
    tone: connected > 0 ? 'ok' : 'warn',
  };
}

export function omnibarShortcutLabel(platform?: ShortcutPlatform): string {
  return platform === 'darwin' ? '⌘K' : 'Ctrl+K';
}

export function globalBarHeightFor(platform?: string): number {
  return platform === 'darwin' ? 48 : 44;
}
