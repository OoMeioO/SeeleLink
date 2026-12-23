/**
 * PromptDialog — single-input dialog replacing window.prompt.
 *
 * Backdrop never closes; typed text is protected by the dirty guard.
 */

import React, { useEffect, useState } from 'react';
import { useTheme } from '../../themes/ThemeProvider';
import { FormDialog } from './FormDialog';

export interface PromptDialogProps {
  open: boolean;
  title: string;
  label?: string;
  initialValue?: string;
  placeholder?: string;
  submitLabel?: string;
  cancelLabel?: string;
  onSubmit: (value: string) => void | Promise<void>;
  onCancel: () => void;
}

export const PromptDialog: React.FC<PromptDialogProps> = ({
  open,
  title,
  label,
  initialValue = '',
  placeholder,
  submitLabel = '确定',
  cancelLabel = '取消',
  onSubmit,
  onCancel,
}) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    if (open) setValue(initialValue);
  }, [open, initialValue]);

  return (
    <FormDialog
      open={open}
      title={title}
      size="sm"
      dirty={value !== initialValue}
      onClose={onCancel}
      onSubmit={() => onSubmit(value.trim())}
      submitLabel={submitLabel}
      cancelLabel={cancelLabel}
      submitDisabled={!value.trim()}
    >
      <div>
        {label && (
          <div style={{ fontSize: 11, fontWeight: 500, color: colors.textSecondary, marginBottom: 6 }}>
            {label}
          </div>
        )}
        <input
          data-autofocus
          data-testid="prompt-dialog-input"
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={placeholder}
          style={{
            width: '100%', padding: '7px 9px', fontSize: 13, boxSizing: 'border-box',
            background: colors.bg, color: colors.text,
            border: `1px solid ${colors.border}`, borderRadius: 4, outline: 'none',
          }}
        />
      </div>
    </FormDialog>
  );
};

export default PromptDialog;
