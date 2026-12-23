/**
 * AdbBridgeSidebar — ADB Bridge 页的全局左栏(已保存隧道列表)
 *
 * 每条隧道是一个配置对象(data.adbTunnels 持久化);右侧 AdbBridgePage
 * 显示选中隧道的详情与控制。运行中的隧道在列表显示绿点。
 */
import React from 'react';
import { useTheme, textColorForBg } from '../themes';
import { Network, Plus, X } from 'lucide-react';
import type { AdbBridgeTunnel, AdbBridgeTunnelStatus } from '../types';

interface AdbBridgeSidebarProps {
  tunnels: AdbBridgeTunnel[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onDelete: (id: string) => void;
  running: AdbBridgeTunnelStatus | null;
}

export const AdbBridgeSidebar: React.FC<AdbBridgeSidebarProps> = ({ tunnels, selectedId, onSelect, onAdd, onDelete, running }) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const whiteTxt = (bg: string) => textColorForBg(bg);

  const isRunningTunnel = (t: AdbBridgeTunnel) =>
    !!running?.running && running.host === t.host && String(running.bindPort ?? '') === String(t.bindPort ?? '');

  return (
    <div data-testid="adb-bridge-sidebar" style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg-secondary, #131418)', color: 'var(--text, #ECEDEF)' }}>
      <div style={{ padding: '12px 16px', borderBottom: `1px solid ${colors.border}` }}>
        <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10, color: colors.text, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Network size={14} style={{ verticalAlign: 'middle' }} /> ADB Bridge
        </div>
        <button
          data-testid="adb-bridge-sidebar-new"
          onClick={onAdd}
          style={{
            width: '100%', padding: '7px 12px', background: colors.primary, color: whiteTxt(colors.primary),
            border: 'none', borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer', fontSize: 12,
          }}
        >
          <Plus size={14} style={{ verticalAlign: 'middle' }} /> 新建隧道
        </button>
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: '8px 6px' }}>
        {tunnels.length === 0 ? (
          <div style={{ color: colors.textTertiary, fontSize: 12, textAlign: 'center', padding: 24 }}>
            暂无已保存隧道
            <div style={{ marginTop: 6, fontSize: 11 }}>点上方「新建隧道」创建</div>
          </div>
        ) : (
          tunnels.map(t => {
            const isActive = t.id === selectedId;
            const isRunning = isRunningTunnel(t);
            return (
              <div
                key={t.id}
                data-testid={`adb-bridge-item-${t.id}`}
                data-selected={isActive ? 'true' : 'false'}
                onClick={() => onSelect(t.id)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, margin: '2px 4px',
                  padding: '8px 10px', cursor: 'pointer', borderRadius: 'var(--radius-md, 8px)',
                  backgroundColor: isActive ? colors.bgSelected : 'transparent',
                  border: `1px solid ${isActive ? colors.primary + '40' : 'transparent'}`,
                }}
                onMouseEnter={e => { if (!isActive) e.currentTarget.style.backgroundColor = colors.bgHover; }}
                onMouseLeave={e => { if (!isActive) e.currentTarget.style.backgroundColor = 'transparent'; }}
              >
                <div style={{
                  width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
                  backgroundColor: isRunning ? colors.success : (isActive ? colors.primary : colors.textTertiary),
                  boxShadow: isRunning ? `0 0 6px ${colors.success}aa` : 'none',
                }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name || '未命名隧道'}</div>
                  <div style={{ fontSize: 11, color: colors.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t.user ? `${t.user}@` : ''}{t.host || '(未配置)'}{t.bindPort ? ` :${t.bindPort}` : ''}
                  </div>
                </div>
                <button
                  data-testid={`adb-bridge-delete-${t.id}`}
                  aria-label="Delete tunnel"
                  onClick={e => { e.stopPropagation(); onDelete(t.id); }}
                  style={{
                    width: 20, height: 20, border: 'none', borderRadius: 4, flexShrink: 0,
                    backgroundColor: 'transparent', color: colors.textTertiary, cursor: 'pointer',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: 0.45,
                  }}
                  onMouseEnter={e => e.currentTarget.style.opacity = '1'}
                  onMouseLeave={e => e.currentTarget.style.opacity = '0.45'}
                ><X size={12} /></button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default AdbBridgeSidebar;
