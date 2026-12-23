/**
 * FormDialog — form modal with safe defaults.
 *
 * Backdrop never closes; Escape/X/Cancel all go through the dirty guard.
 * The footer is pinned below a scrollable body, so long IR command forms
 * still keep their Save/Cancel visible.
 */

import React, { useCallback, useState } from 'react';
import { useTheme } from '../../themes/ThemeProvider';
import { Modal, useModalClose, type ModalProps } from './Modal';

export interface FormDialogProps extends Omit<ModalProps, 'children' | 'role' | 'onClose' | 'busy'> {
  title: React.ReactNode;
  children: React.ReactNode;
  onClose: ModalProps['onClose'];
  onSubmit: () => void | Promise<void>;
  submitLabel?: string;
  cancelLabel?: string;
  submitDisabled?: boolean;
  submitting?: boolean;
  error?: React.ReactNode;
  /** Rendered on the left side of the footer (e.g. "Add button"). */
  footerLeft?: React.ReactNode;
}

const FormDialogBody: React.FC<{
  children: React.ReactNode;
  onSubmit: (e: React.FormEvent) => void;
  submitLabel: string;
  cancelLabel: string;
  submitDisabled?: boolean;
  isBusy: boolean;
  error?: React.ReactNode;
  footerLeft?: React.ReactNode;
}> = ({ children, onSubmit, submitLabel, cancelLabel, submitDisabled, isBusy, error, footerLeft }) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const requestClose = useModalClose();

  return (
    <form
      data-testid="form-dialog"
      onSubmit={onSubmit}
      style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
    >
      <div style={{ overflow: 'auto', minHeight: 0, flex: 1, padding: 18 }}>{children}</div>
      {error && (
        <div style={{ padding: '0 18px 10px', fontSize: 11, color: colors.error, wordBreak: 'break-all' }}>
          {error}
        </div>
      )}
      <div
        style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '12px 18px', borderTop: `1px solid ${colors.border}`, flexShrink: 0,
        }}
      >
        {footerLeft}
        <div style={{ flex: 1 }} />
        <button
          type="button"
          data-testid="form-dialog-cancel"
          onClick={() => requestClose('cancel')}
          disabled={isBusy}
          style={{
            padding: '6px 14px', fontSize: 12, borderRadius: 4, cursor: isBusy ? 'not-allowed' : 'pointer',
            background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`,
          }}
        >
          {cancelLabel}
        </button>
        <button
          type="submit"
          data-testid="form-dialog-submit"
          disabled={!!submitDisabled || isBusy}
          style={{
            padding: '6px 16px', fontSize: 12, borderRadius: 4,
            cursor: submitDisabled || isBusy ? 'not-allowed' : 'pointer',
            background: colors.primary, color: '#fff', border: 'none', fontWeight: 600,
            opacity: submitDisabled ? 0.55 : 1,
          }}
        >
          {isBusy ? '处理中…' : submitLabel}
        </button>
      </div>
    </form>
  );
};

export const FormDialog: React.FC<FormDialogProps> = ({
  onClose,
  onSubmit,
  submitLabel = '保存',
  cancelLabel = '取消',
  submitDisabled,
  submitting,
  error,
  footerLeft,
  children,
  dirty,
  ...modalProps
}) => {
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const isBusy = busy || !!submitting;
  const shownError = error || submitError;

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitDisabled || isBusy) return;
    setBusy(true);
    setSubmitError('');
    try {
      await onSubmit();
    } catch (err: any) {
      setSubmitError(err?.message || String(err) || '操作失败');
    } finally {
      setBusy(false);
    }
  }, [onSubmit, submitDisabled, isBusy]);

  return (
    <Modal
      {...modalProps}
      dirty={dirty}
      busy={isBusy}
      closeOnBackdrop={false}
      closeOnEscape={modalProps.closeOnEscape ?? true}
      onClose={onClose}
    >
      <FormDialogBody
        onSubmit={handleSubmit}
        submitLabel={submitLabel}
        cancelLabel={cancelLabel}
        submitDisabled={submitDisabled}
        isBusy={isBusy}
        error={shownError}
        footerLeft={footerLeft}
      >
        {children}
      </FormDialogBody>
    </Modal>
  );
};

export default FormDialog;
