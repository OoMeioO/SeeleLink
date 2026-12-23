/**
 * ConfirmDialog — destructive / yes-no confirmation.
 *
 * Backdrop and Escape mean CANCEL, never confirm. Focus defaults to Cancel.
 * While the async action runs, all dismissal paths are blocked.
 */

import React, { useCallback, useRef, useState } from 'react';
import { useTheme } from '../../themes/ThemeProvider';
import { Modal, type ModalProps } from './Modal';

export interface ConfirmDialogProps extends Omit<ModalProps, 'children' | 'onClose' | 'role' | 'busy'> {
  title: React.ReactNode;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  /** Optional extra details below the message. */
  children?: React.ReactNode;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  message,
  confirmLabel = '确定',
  cancelLabel = '取消',
  danger = false,
  onConfirm,
  onCancel,
  children,
  ...modalProps
}) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);

  const handleConfirm = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } catch (e) {
      // Parent surfaces its own error; keep the dialog open.
      console.error('[ConfirmDialog] confirm failed:', e);
    } finally {
      setBusy(false);
    }
  }, [busy, onConfirm]);

  return (
    <Modal
      {...modalProps}
      role="alertdialog"
      title={title}
      busy={busy}
      closeOnBackdrop
      closeOnEscape
      initialFocusRef={cancelRef}
      onClose={onCancel}
      size={modalProps.size ?? 'sm'}
    >
      <div style={{ padding: 18 }}>
        <div style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.6, marginBottom: 16 }}>
          {message}
        </div>
        {children}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            ref={cancelRef}
            type="button"
            data-testid="confirm-dialog-cancel"
            onClick={onCancel}
            disabled={busy}
            style={{
              padding: '6px 14px', fontSize: 12, borderRadius: 4, cursor: busy ? 'not-allowed' : 'pointer',
              background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`,
            }}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            data-testid="confirm-dialog-confirm"
            onClick={handleConfirm}
            disabled={busy}
            style={{
              padding: '6px 16px', fontSize: 12, borderRadius: 4, fontWeight: 600,
              cursor: busy ? 'not-allowed' : 'pointer', border: 'none',
              background: danger ? (colors.error || '#e53935') : colors.primary,
              color: '#fff',
            }}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
};

export default ConfirmDialog;
