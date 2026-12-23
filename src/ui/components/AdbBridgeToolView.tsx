/**
 * AdbBridgeToolView — ADB Bridge library/tool view for the Omni shell (N1)
 *
 * Reuses the existing AdbBridgeSidebar / AdbBridgePage components and App's
 * tunnel state; `window:switchTab('adb-bridge')` routes here in Omni.
 */
import React, { useState } from 'react';
import { Network, Plus } from 'lucide-react';
import type { AdbBridgeTunnel, AdbBridgeTunnelStatus } from '../types';
import { AdbBridgeSidebar } from './AdbBridgeSidebar';
import { AdbBridgePage } from './AdbBridgePage';

export interface AdbBridgeToolViewProps {
  tunnels: AdbBridgeTunnel[];
  selectedTunnelId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onDelete: (id: string) => void;
  onTunnelChange: (t: AdbBridgeTunnel) => void;
  onTunnelSave: (t: AdbBridgeTunnel) => Promise<void>;
}

export function AdbBridgeToolView({
  tunnels,
  selectedTunnelId,
  onSelect,
  onAdd,
  onDelete,
  onTunnelChange,
  onTunnelSave,
}: AdbBridgeToolViewProps) {
  const [running, setRunning] = useState<AdbBridgeTunnelStatus | null>(null);
  const selectedTunnel = tunnels.find(t => t.id === selectedTunnelId) || null;

  return (
    <div
      data-testid="adb-bridge-tool-view"
      style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', backgroundColor: 'var(--bg, #0E0F12)' }}
    >
      <div style={{
        height: 44,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '0 16px',
        borderBottom: '1px solid var(--border, #262A33)',
        flexShrink: 0,
      }}>
        <Network size={16} style={{ color: 'var(--primary, #7FA8FF)' }} />
        <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text, #ECEDEF)' }}>ADB Bridge</span>
        <span style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>
          SSH 反向隧道暴露本机 adb server 给远程 Linux
        </span>
        <div style={{ flex: 1 }} />
        <button
          type="button"
          data-testid="adb-bridge-tool-new"
          onClick={onAdd}
          style={{
            height: 28, padding: '0 10px', display: 'inline-flex', alignItems: 'center', gap: 5,
            borderRadius: 6, border: 'none', backgroundColor: 'var(--primary, #7FA8FF)',
            color: 'var(--on-primary, #0B1020)', fontSize: 11, fontWeight: 500, cursor: 'pointer',
          }}
        >
          <Plus size={12} /> 新建隧道
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 12, padding: 12, boxSizing: 'border-box' }}>
        <div style={{
          width: 240,
          flexShrink: 0,
          border: '1px solid var(--border, #262A33)',
          borderRadius: 'var(--radius-lg, 12px)',
          overflow: 'hidden',
          backgroundColor: 'var(--bg-secondary, #131418)',
        }}>
          <AdbBridgeSidebar
            tunnels={tunnels}
            selectedId={selectedTunnelId}
            onSelect={onSelect}
            onAdd={onAdd}
            onDelete={onDelete}
            running={running}
          />
        </div>
        <div style={{
          flex: 1,
          minWidth: 0,
          border: '1px solid var(--border, #262A33)',
          borderRadius: 'var(--radius-lg, 12px)',
          overflow: 'auto',
          backgroundColor: 'var(--surface, #17191E)',
        }}>
          <AdbBridgePage
            tunnel={selectedTunnel}
            onTunnelChange={onTunnelChange}
            onTunnelSave={onTunnelSave}
            onRunningChange={setRunning}
          />
        </div>
      </div>
    </div>
  );
}

export default AdbBridgeToolView;
