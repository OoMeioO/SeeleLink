/**
 * ShortcutsSheet — ⌘/ keyboard shortcut cheat sheet (N0)
 *
 * Platform-aware list driven by `shortcutReference()` in shortcuts.ts so the
 * sheet and the shortcut router never drift apart.
 */
import React from 'react';
import { Keyboard } from 'lucide-react';
import { Modal } from './ui';
import { useTheme } from '../themes';
import { shortcutReference, type ShortcutPlatform } from '../shortcuts';

export interface ShortcutsSheetProps {
  open: boolean;
  onClose: () => void;
  platform?: ShortcutPlatform;
}

export function ShortcutsSheet({ open, onClose, platform = '' }: ShortcutsSheetProps) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const items = shortcutReference(platform);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Keyboard size={16} /> 快捷键速查
        </span>
      }
      size="md"
      closeOnBackdrop
      closeOnEscape
      overlayStyle={{ backgroundColor: colors.overlay || 'rgba(6, 7, 9, 0.6)' }}
      contentStyle={{
        backgroundColor: 'var(--surface, #17191E)',
        borderColor: 'var(--border, #262A33)',
        borderRadius: 'var(--radius-lg, 12px)',
      }}
    >
      <div data-testid="shortcuts-sheet" style={{ padding: '4px 2px 8px', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {items.map((item) => (
          <div
            key={item.action}
            data-shortcut-row={item.action}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              minHeight: 36,
              padding: '6px 4px',
              borderBottom: '1px solid var(--border-hairline, #1C1F26)',
            }}
          >
            <span style={{
              flex: 1,
              minWidth: 0,
              fontSize: 12.5,
              color: 'var(--text, #ECEDEF)',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}>
              <span>{item.label}</span>
              {item.note && (
                <span style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)' }}>{item.note}</span>
              )}
            </span>
            <kbd style={{
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              minHeight: 22,
              padding: '2px 8px',
              borderRadius: 6,
              border: '1px solid var(--border, #262A33)',
              backgroundColor: 'var(--bg, #0E0F12)',
              color: 'var(--text-secondary, #A6AAB3)',
              fontFamily: 'var(--font-mono, monospace)',
              fontSize: 11,
              whiteSpace: 'nowrap',
            }}>
              {item.keys}
            </kbd>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export default ShortcutsSheet;
