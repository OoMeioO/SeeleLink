/**
 * ProtocolPicker — first step of "+ 新建连接" in the Omni shell (N1)
 *
 * Card grid: SSH / 本地 Shell / WebSocket / 本地串口 / Tailnet 串口 /
 * Android 设备 / 设备 Agent / IR / FTP; recently used protocols sorted first.
 * Selecting a connection protocol opens the existing NewConnectionModal form.
 */
import React, { useMemo } from 'react';
import {
  Monitor, Cable, Network, Smartphone, Folder, Tv, Globe, HardDrive,
  type LucideIcon,
} from 'lucide-react';
import { Modal } from './ui';
import { useTheme } from '../themes';
import {
  PROTOCOL_OPTIONS,
  sortProtocolOptions,
  type ProtocolOptionId,
} from './protocolPickerModel';

const ICONS: Record<string, LucideIcon> = {
  terminal: Monitor,
  cable: Cable,
  network: Network,
  smartphone: Smartphone,
  folder: Folder,
  tv: Tv,
  globe: Globe,
  monitor: HardDrive,
};

export interface ProtocolPickerProps {
  open: boolean;
  onClose: () => void;
  onSelect: (id: ProtocolOptionId) => void;
  recentProtocols?: ProtocolOptionId[] | string[];
}

export function ProtocolPicker({ open, onClose, onSelect, recentProtocols }: ProtocolPickerProps) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const options = useMemo(() => sortProtocolOptions(recentProtocols, PROTOCOL_OPTIONS), [recentProtocols]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新建连接"
      size="lg"
      closeOnBackdrop
      closeOnEscape
      overlayStyle={{ backgroundColor: colors.overlay || 'rgba(6, 7, 9, 0.6)' }}
      contentStyle={{
        width: 'min(720px, calc(100vw - 32px))',
        maxWidth: 720,
        backgroundColor: 'var(--surface, #17191E)',
        borderColor: 'var(--border-strong, #333843)',
        borderRadius: 'var(--radius-lg, 12px)',
        boxShadow: 'var(--shadow-lg)',
      }}
    >
      <div data-testid="protocol-picker" style={{ padding: '4px 2px 6px' }}>
        <div style={{ fontSize: 12, color: 'var(--text-secondary, #A6AAB3)', marginBottom: 12 }}>
          选择连接协议；协议只是连接的属性，保存后会出现在统一连接库中。
        </div>
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
          gap: 10,
        }}>
          {options.map(opt => {
            const Icon = ICONS[opt.icon] || Monitor;
            return (
              <button
                key={opt.id}
                type="button"
                data-protocol-option={opt.id}
                onClick={() => onSelect(opt.id)}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  padding: '12px 12px',
                  borderRadius: 'var(--radius-lg, 12px)',
                  border: '1px solid var(--border, #262A33)',
                  backgroundColor: 'var(--bg, #0E0F12)',
                  color: 'var(--text, #ECEDEF)',
                  cursor: 'pointer',
                  textAlign: 'left',
                  minHeight: 76,
                  boxSizing: 'border-box',
                }}
              >
                <span
                  className={`pbadge pbadge--${opt.badge}`}
                  style={{ width: 28, height: 28, borderRadius: 'var(--radius-sm, 6px)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
                >
                  <Icon size={15} />
                </span>
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 500 }}>{opt.label}</span>
                  <span style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.45 }}>{opt.description}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}

export default ProtocolPicker;
