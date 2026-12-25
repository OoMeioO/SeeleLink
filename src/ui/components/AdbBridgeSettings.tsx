/**
 * AdbBridgeSettings — ADB Bridge 的 Settings 内嵌区块
 *
 * 原独立导航页迁入 Settings。默认折叠成一行(不占设置页空间),展开后是
 * 两栏:左侧已保存隧道列表(AdbBridgeSidebar 复用),右侧选中隧道详情
 * (AdbBridgePage 复用)。运行态轮询在 AdbBridgePage 内部。
 */
import React, { useState } from 'react';
import { useTheme } from '../themes';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import type { AdbBridgeTunnel, AdbBridgeTunnelStatus } from '../types';
import { AdbBridgeSidebar } from './AdbBridgeSidebar';
import { AdbBridgePage } from './AdbBridgePage';

interface AdbBridgeSettingsProps {
  tunnels: AdbBridgeTunnel[];
  selectedTunnelId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onDelete: (id: string) => void;
  onTunnelChange: (t: AdbBridgeTunnel) => void;
  onTunnelSave: (t: AdbBridgeTunnel) => Promise<void>;
}

export const AdbBridgeSettings: React.FC<AdbBridgeSettingsProps> = ({
  tunnels, selectedTunnelId, onSelect, onAdd, onDelete, onTunnelChange, onTunnelSave,
}) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const [expanded, setExpanded] = useState(false);
  const [running, setRunning] = useState<AdbBridgeTunnelStatus | null>(null);

  const selectedTunnel = tunnels.find(t => t.id === selectedTunnelId) || null;

  return (
    <div data-testid="adb-bridge-settings" style={{ minWidth: 0 }}>
      {/* 折叠头:平时一行,不占设置页空间 */}
      <div
        data-testid="adb-bridge-settings-toggle"
        data-expanded={expanded ? 'true' : 'false'}
        onClick={() => setExpanded(e => !e)}
        style={{
          display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none',
          padding: '6px 2px', borderRadius: 'var(--radius-sm, 6px)',
        }}
        title={expanded ? '收起' : '展开 ADB 隧道配置'}
      >
        {expanded ? <ChevronDown size={14} style={{ color: colors.textSecondary, flexShrink: 0 }} /> : <ChevronRight size={14} style={{ color: colors.textSecondary, flexShrink: 0 }} />}
        <span style={{ fontSize: 12, color: colors.text }}>已保存隧道 ({tunnels.length})</span>
        {running?.running && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: colors.success, color: '#fff', padding: '1px 8px', borderRadius: 9, fontSize: 10 }}>
            运行中 ({running.host})
          </span>
        )}
        <span style={{ fontSize: 11, color: colors.textTertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          SSH 反向隧道暴露本机 adb server 给远程 Linux
        </span>
        <div style={{ flex: 1 }} />
        <button
          data-testid="adb-bridge-settings-new"
          onClick={(e) => { e.stopPropagation(); onAdd(); setExpanded(true); }}
          title="新建隧道并展开配置"
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 4, height: 28, padding: '0 10px', fontSize: 11.5,
            boxSizing: 'border-box',
            background: 'var(--primary, #7FA8FF)', color: 'var(--on-primary, #0B1020)', border: 'none', borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer', flexShrink: 0,
          }}
        ><Plus size={12} /> 新建隧道</button>
      </div>

      {/* 展开后的两栏 */}
      {expanded && (
        <div style={{ display: 'flex', gap: 12, height: 320, minWidth: 720, alignItems: 'stretch', marginTop: 4 }}>
          <div style={{ width: 240, flexShrink: 0, border: `1px solid ${colors.border}`, borderRadius: 8, overflow: 'hidden', background: colors.bgSecondary }}>
            <AdbBridgeSidebar
              tunnels={tunnels}
              selectedId={selectedTunnelId}
              onSelect={onSelect}
              onAdd={onAdd}
              onDelete={onDelete}
              running={running}
            />
          </div>
          <div style={{ flex: 1, minWidth: 0, border: `1px solid ${colors.border}`, borderRadius: 8, overflow: 'hidden', background: colors.bg }}>
            <AdbBridgePage
              tunnel={selectedTunnel}
              onTunnelChange={onTunnelChange}
              onTunnelSave={onTunnelSave}
              onRunningChange={setRunning}
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default AdbBridgeSettings;
