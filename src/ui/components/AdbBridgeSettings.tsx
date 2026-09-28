/**
 * AdbBridgeSettings — ADB Bridge 的 Settings 内嵌区块
 *
 * 原独立导航页迁入 Settings(占一个单独页面不划算)。左侧是已保存隧道列表
 * (AdbBridgeSidebar 复用),右侧是选中隧道的详情/控制(AdbBridgePage 复用)。
 * 运行态轮询在 AdbBridgePage 内部,这里只在本地保存 running 供左栏绿点。
 */
import React, { useState } from 'react';
import { useTheme } from '../themes';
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
  const [running, setRunning] = useState<AdbBridgeTunnelStatus | null>(null);

  const selectedTunnel = tunnels.find(t => t.id === selectedTunnelId) || null;

  return (
    <div style={{ display: 'flex', gap: 12, height: 460, minWidth: 720, alignItems: 'stretch' }}>
      {/* 已保存隧道列表 */}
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
      {/* 选中隧道详情 */}
      <div style={{ flex: 1, minWidth: 0, border: `1px solid ${colors.border}`, borderRadius: 8, overflow: 'hidden', background: colors.bg }}>
        <AdbBridgePage
          tunnel={selectedTunnel}
          onTunnelChange={onTunnelChange}
          onTunnelSave={onTunnelSave}
          onRunningChange={setRunning}
        />
      </div>
    </div>
  );
};

export default AdbBridgeSettings;