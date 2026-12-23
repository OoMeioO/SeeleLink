/**
 * GlobalBar — Omni global bar (N1)
 *
 * [≡ 侧栏] [视图名] [Omnibar 520px] [布局切换] [服务胶囊 D14] [ADB 胶囊]
 * [+ 新建连接] [主题] [设置]
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  PanelLeft, Search, Plus, Settings, Palette, Wifi, Server,
} from 'lucide-react';
import { useTheme } from '../themes';
import { getUiMetrics } from '../platform';
import type { LayoutPreset, AdbDeviceStatus } from '../types';
import { useAndroidStore } from '../store/androidStore';
import {
  formatAdbCapsule,
  formatServiceCapsule,
  omnibarShortcutLabel,
  visibleServiceCapsules,
  type ServiceCapsuleItem,
} from './globalBarModel';

export interface GlobalBarProps {
  viewName: string;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenPalette: () => void;
  onNewConnection: () => void;
  onOpenSettings: () => void;
  layoutPreset: LayoutPreset;
  onSwitchLayout: (preset: LayoutPreset) => void;
  themeName?: string;
  onOpenThemeGallery?: () => void;
  platform?: string;
  /** D14 service capsule placeholder data (hidden when none enabled). */
  services?: ServiceCapsuleItem[];
  onOpenIntegrations?: () => void;
  onOpenAndroid?: () => void;
}

function AdbCapsule({ onOpenAndroid }: { onOpenAndroid?: () => void }) {
  const [devices, setDevices] = useState<AdbDeviceStatus[]>([]);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let mounted = true;
    const apply = (d: AdbDeviceStatus[]) => {
      if (!mounted) return;
      setDevices(Array.isArray(d) ? d : []);
      try { useAndroidStore.getState().syncAdbDevices(d || []); } catch { /* ignore */ }
    };
    (window.electronAPI as any)?.adbGetStatus?.().then(apply).catch(() => {});
    const unsub = (window.electronAPI as any)?.onAdbStatusChanged?.(apply);
    return () => {
      mounted = false;
      if (typeof unsub === 'function') unsub();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const summary = formatAdbCapsule(devices);
  const dotClass = summary.tone === 'ok' ? 'status-dot status-dot--ok' : summary.tone === 'warn' ? 'status-dot status-dot--warn' : 'status-dot status-dot--idle';

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button
        type="button"
        data-testid="adb-capsule"
        aria-haspopup="true"
        aria-expanded={open ? 'true' : 'false'}
        onClick={() => setOpen((v) => !v)}
        title="ADB 设备状态"
        style={{
          height: 28,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: '0 10px',
          borderRadius: 999,
          border: '1px solid var(--border, #262A33)',
          backgroundColor: 'var(--surface, #17191E)',
          color: summary.tone === 'ok' ? 'var(--success, #5BC98B)' : 'var(--text-secondary, #A6AAB3)',
          fontSize: 11,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        <Wifi size={12} />
        <span className={dotClass} />
        <span>{summary.label}</span>
      </button>
      {open && (
        <div
          data-testid="adb-popover"
          role="dialog"
          aria-label="ADB 设备列表"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            minWidth: 240,
            maxHeight: 280,
            overflowY: 'auto',
            padding: 8,
            borderRadius: 'var(--radius-md, 8px)',
            border: '1px solid var(--border-strong, #333843)',
            backgroundColor: 'var(--bg-elevated, #1D2026)',
            boxShadow: 'var(--shadow-md)',
            zIndex: 50,
          }}
        >
          <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-tertiary, #7C818C)', padding: '2px 6px 6px' }}>
            ADB 设备（{summary.total}）
          </div>
          {devices.length === 0 ? (
            <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)', padding: '4px 6px' }}>未发现 ADB 设备</div>
          ) : devices.map((d) => (
            <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 6px', fontSize: 11, color: 'var(--text, #ECEDEF)' }}>
              <span className={d.state === 'device' ? 'status-dot status-dot--ok' : 'status-dot status-dot--warn'} />
              <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.id}</span>
              <span style={{ color: 'var(--text-tertiary, #7C818C)' }}>{d.state === 'device' ? '在线' : d.state}</span>
            </div>
          ))}
          {onOpenAndroid && (
            <button
              type="button"
              onClick={() => { setOpen(false); onOpenAndroid(); }}
              style={{
                marginTop: 6,
                width: '100%',
                height: 28,
                borderRadius: 6,
                border: '1px solid var(--border, #262A33)',
                backgroundColor: 'var(--surface, #17191E)',
                color: 'var(--text, #ECEDEF)',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              打开 Android 设备页
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function GlobalBar({
  viewName,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenPalette,
  onNewConnection,
  onOpenSettings,
  layoutPreset,
  onSwitchLayout,
  themeName,
  onOpenThemeGallery,
  platform,
  services,
  onOpenIntegrations,
  onOpenAndroid,
}: GlobalBarProps) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const ui = getUiMetrics(platform);
  const servicesText = formatServiceCapsule(services);
  const showServices = visibleServiceCapsules(services).length > 0;

  const layoutBtn = (preset: LayoutPreset, label: string) => {
    const active = layoutPreset === preset;
    return (
      <button
        type="button"
        key={preset}
        data-testid={`layout-switch-${preset}`}
        aria-pressed={active ? 'true' : 'false'}
        onClick={() => onSwitchLayout(preset)}
        style={{
          height: 24,
          padding: '0 8px',
          borderRadius: 6,
          border: '1px solid ' + (active ? 'var(--primary-border, #7FA8FF55)' : 'transparent'),
          backgroundColor: active ? 'var(--primary-subtle, #7FA8FF1F)' : 'transparent',
          color: active ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)',
          fontSize: 11,
          fontWeight: active ? 600 : 400,
          cursor: 'pointer',
        }}
      >
        {label}
      </button>
    );
  };

  return (
    <div
      data-testid="global-bar"
      data-omni-global-bar="1"
      style={{
        height: ui.globalBarHeight,
        minHeight: ui.globalBarHeight,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '0 12px',
        backgroundColor: 'var(--bg-secondary, #131418)',
        borderBottom: '1px solid var(--border, #262A33)',
        boxSizing: 'border-box',
        flexShrink: 0,
      }}
    >
      <button
        type="button"
        data-testid="global-sidebar-toggle"
        aria-label={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
        title={sidebarCollapsed ? '展开侧栏（⌘B）' : '折叠侧栏（⌘B）'}
        onClick={onToggleSidebar}
        style={{
          width: 28,
          height: 28,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 6,
          border: 'none',
          background: 'transparent',
          color: sidebarCollapsed ? 'var(--text, #ECEDEF)' : 'var(--text-secondary, #A6AAB3)',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <PanelLeft size={16} />
      </button>

      <span style={{
        fontSize: 12.5,
        fontWeight: 600,
        color: 'var(--text, #ECEDEF)',
        maxWidth: 140,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}>
        {viewName}
      </span>

      <div style={{
        flex: '1 1 520px',
        maxWidth: 520,
        minWidth: 160,
        height: ui.controlHeight,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '0 10px',
        borderRadius: 'var(--radius-md, 8px)',
        border: '1px solid var(--input-border, #2A2F39)',
        backgroundColor: 'var(--input, #121418)',
      }}>
        <Search size={14} style={{ color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }} />
        <button
          type="button"
          data-testid="omnibar"
          onClick={onOpenPalette}
          aria-label="搜索连接、主机、串口或输入命令"
          style={{
            flex: 1,
            minWidth: 0,
            height: '100%',
            border: 'none',
            outline: 'none',
            background: 'transparent',
            color: 'var(--text-tertiary, #7C818C)',
            fontSize: 12,
            cursor: 'text',
            boxShadow: 'none',
            textAlign: 'left',
            padding: 0,
            fontFamily: 'inherit',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          搜索连接、主机、串口，或输入命令…
        </button>
        <kbd style={{
          flexShrink: 0,
          fontSize: 10.5,
          color: 'var(--text-tertiary, #7C818C)',
          border: '1px solid var(--border, #262A33)',
          borderRadius: 5,
          padding: '1px 6px',
          fontFamily: 'var(--font-mono, monospace)',
        }}>
          {omnibarShortcutLabel(platform)}
        </kbd>
      </div>

      <div style={{ flex: 1 }} />

      <div
        role="group"
        aria-label="布局预设"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 2,
          padding: 2,
          borderRadius: 8,
          border: '1px solid var(--border, #262A33)',
          backgroundColor: 'var(--bg, #0E0F12)',
          flexShrink: 0,
        }}
      >
        {layoutBtn('omni', 'Omni')}
        {layoutBtn('classic', '经典')}
      </div>

      {showServices && (
        <button
          type="button"
          data-testid="service-capsule"
          onClick={onOpenIntegrations || onOpenSettings}
          title="集成服务（Control API / MCP / WebBridge）"
          style={{
            height: 28,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 10px',
            borderRadius: 999,
            border: '1px solid var(--border, #262A33)',
            backgroundColor: 'var(--surface, #17191E)',
            color: 'var(--text-secondary, #A6AAB3)',
            fontSize: 11,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Server size={12} />
          {servicesText}
        </button>
      )}

      <AdbCapsule onOpenAndroid={onOpenAndroid} />

      <button
        type="button"
        data-testid="global-new-connection"
        onClick={onNewConnection}
        style={{
          height: ui.controlHeight,
          padding: '0 12px',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          borderRadius: 'var(--radius-sm, 6px)',
          border: '1px solid transparent',
          backgroundColor: 'var(--primary, #7FA8FF)',
          color: 'var(--on-primary, #0B1020)',
          fontSize: 12,
          fontWeight: 500,
          cursor: 'pointer',
          flexShrink: 0,
          whiteSpace: 'nowrap',
        }}
      >
        <Plus size={14} /> 新建连接
      </button>

      {onOpenThemeGallery && (
        <button
          type="button"
          data-testid="global-theme-button"
          onClick={onOpenThemeGallery}
          title={`主题：${themeName || '默认'}`}
          style={{
            height: ui.controlHeight,
            maxWidth: 140,
            padding: '0 10px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            borderRadius: 'var(--radius-sm, 6px)',
            border: '1px solid var(--border, #262A33)',
            backgroundColor: 'var(--surface, #17191E)',
            color: 'var(--text-secondary, #A6AAB3)',
            fontSize: 11,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Palette size={13} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {themeName || '默认'}
          </span>
        </button>
      )}

      <button
        type="button"
        data-testid="global-settings-button"
        aria-label="打开设置"
        title="设置（⌘,）"
        onClick={onOpenSettings}
        style={{
          width: 28,
          height: 28,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 6,
          border: 'none',
          background: 'transparent',
          color: colors.textSecondary || 'var(--text-secondary, #A6AAB3)',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <Settings size={16} />
      </button>
    </div>
  );
}

export default GlobalBar;
