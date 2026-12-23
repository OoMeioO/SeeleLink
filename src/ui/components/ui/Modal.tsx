/**
 * Modal — shared base for all modal dialogs.
 *
 * Responsibilities centralized here:
 *  - portal into OverlayRoot (inside the zoomed app container)
 *  - backdrop / Escape / X close policy (safe defaults: backdrop & Escape OFF)
 *  - dirty-input discard confirmation
 *  - z-index stack, body scroll lock
 *  - focus trap / initial focus / focus restore
 *  - ARIA dialog semantics
 *
 * Form dialogs should use FormDialog, confirmations ConfirmDialog, and
 * single-input prompts PromptDialog. Do not hand-write fixed overlays.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useTheme } from '../../themes/ThemeProvider';
import {
  FOCUSABLE_SELECTOR,
  isBackdropTarget,
  modalZIndex,
  nextFocusIndex,
  shouldConfirmDiscard,
  type ModalCloseReason,
} from './modalLogic';
import { isTopModal, lockBodyScroll, popModal, pushModal } from './modalStack';
import { getOverlayRoot } from './OverlayRoot';

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

export interface ModalProps {
  open: boolean;
  onClose: (reason: ModalCloseReason) => void;
  title?: React.ReactNode;
  children: React.ReactNode;

  size?: ModalSize;
  /** Default false: form dialogs must never close on an accidental backdrop click. */
  closeOnBackdrop?: boolean;
  /** Default false: consumers opt in; FormDialog/ConfirmDialog enable it. */
  closeOnEscape?: boolean;

  /** When true, every close path asks before discarding. */
  dirty?: boolean;
  confirmDiscard?: boolean;
  discardTitle?: string;
  discardMessage?: string;
  discardConfirmLabel?: string;
  discardCancelLabel?: string;

  initialFocusRef?: React.RefObject<HTMLElement>;
  restoreFocus?: boolean;
  lockScroll?: boolean;
  /** Blocks backdrop/Escape/X while an async action runs. */
  busy?: boolean;

  role?: 'dialog' | 'alertdialog';
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;

  hideHeader?: boolean;
  closeButton?: boolean;
  headerStyle?: React.CSSProperties;
  titleStyle?: React.CSSProperties;
  contentStyle?: React.CSSProperties;
  overlayStyle?: React.CSSProperties;
  zIndexBase?: number;
}

const SIZE_WIDTH: Record<ModalSize, number> = { sm: 360, md: 480, lg: 620, xl: 900 };

const ModalCloseContext = createContext<((reason: ModalCloseReason) => void) | null>(null);

/** Access the Modal's guarded close function from dialog content/footer. */
export function useModalClose(): (reason?: ModalCloseReason) => void {
  const ctx = useContext(ModalCloseContext);
  return ctx || (() => {});
}

function getFocusable(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled')) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    return el.offsetParent !== null || el.getClientRects().length > 0;
  });
}

function focusFirst(root: HTMLElement | null, preferred?: React.RefObject<HTMLElement> | null): void {
  const target = preferred?.current
    || root?.querySelector<HTMLElement>('[data-autofocus], input:not([type="hidden"]), select, textarea')
    || getFocusable(root)[0];
  try { target?.focus(); } catch (e) { /* ignore */ }
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  children,
  size = 'md',
  closeOnBackdrop = false,
  closeOnEscape = false,
  dirty = false,
  confirmDiscard = true,
  discardTitle,
  discardMessage,
  discardConfirmLabel = '放弃修改',
  discardCancelLabel = '继续编辑',
  initialFocusRef,
  restoreFocus = true,
  lockScroll = true,
  busy = false,
  role = 'dialog',
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  hideHeader = false,
  closeButton = true,
  headerStyle,
  titleStyle,
  contentStyle,
  overlayStyle,
  zIndexBase = 1000,
}) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const modalId = useId();
  const titleId = useId();
  const confirmTitleId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const [zIndex, setZIndex] = useState(zIndexBase);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    if (!open) setConfirmOpen(false);
  }, [open]);

  // Stack, scroll lock, initial focus, and focus restore.
  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement as HTMLElement | null;
    const index = pushModal(modalId);
    setZIndex(Math.max(zIndexBase, modalZIndex(index)));
    const unlock = lockScroll ? lockBodyScroll() : () => {};
    const timer = window.setTimeout(() => focusFirst(contentRef.current, initialFocusRef), 0);
    return () => {
      window.clearTimeout(timer);
      unlock();
      popModal(modalId);
      if (restoreFocus) {
        const opener = openerRef.current;
        if (opener && document.contains(opener)) {
          try { opener.focus(); } catch (e) { /* ignore */ }
        }
      }
    };
  }, [open, modalId, lockScroll, restoreFocus, initialFocusRef, zIndexBase]);

  // Move focus into the discard confirmation when it opens.
  useEffect(() => {
    if (!open || !confirmOpen) return;
    lastFocusRef.current = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => {
      try { confirmCancelRef.current?.focus(); } catch (e) { /* ignore */ }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, confirmOpen]);

  const requestClose = useCallback((reason: ModalCloseReason) => {
    if (busy) return;
    if (shouldConfirmDiscard({ dirty, confirmDiscard, reason })) {
      setConfirmOpen(true);
      return;
    }
    onClose(reason);
  }, [busy, dirty, confirmDiscard, onClose]);

  const closeConfirm = useCallback(() => {
    setConfirmOpen(false);
    const target = lastFocusRef.current;
    window.setTimeout(() => { try { target?.focus(); } catch (e) { /* ignore */ } }, 0);
  }, []);

  // Escape + Tab are handled only by the topmost modal.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTopModal(modalId)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (confirmOpen) { closeConfirm(); return; }
        if (closeOnEscape) requestClose('escape');
        return;
      }
      if (e.key === 'Tab') {
        const scope = confirmOpen ? confirmRef.current : contentRef.current;
        const items = getFocusable(scope);
        if (items.length === 0) { e.preventDefault(); return; }
        const current = items.indexOf(document.activeElement as HTMLElement);
        const next = nextFocusIndex(items.length, current, e.shiftKey);
        if (next >= 0) {
          e.preventDefault();
          items[next].focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, modalId, confirmOpen, closeOnEscape, requestClose, closeConfirm]);

  if (!open) return null;

  const width = SIZE_WIDTH[size] || SIZE_WIDTH.md;
  const backdropStyle: React.CSSProperties = {
    position: 'fixed',
    inset: 0,
    zIndex,
    backgroundColor: colors.overlay || 'rgba(0,0,0,0.5)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    ...overlayStyle,
  };
  const contentStyles: React.CSSProperties = {
    width: `min(${width}px, calc(100vw - 32px))`,
    maxHeight: '85vh',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    overflow: 'hidden',
    backgroundColor: colors.surface || colors.bgSecondary,
    color: colors.text,
    border: `1px solid ${colors.border}`,
    borderRadius: theme.radius?.lg ?? 8,
    boxShadow: 'var(--shadow-lg)',
    ...contentStyle,
  };

  return createPortal(
    <div
      data-modal-backdrop="1"
      style={backdropStyle}
      onMouseDown={(e) => {
        if (closeOnBackdrop && isBackdropTarget(e.target, e.currentTarget)) requestClose('backdrop');
      }}
    >
      <div
        ref={contentRef}
        role={role}
        aria-modal="true"
        aria-labelledby={!hideHeader && title ? titleId : ariaLabelledBy}
        aria-label={!title ? ariaLabel : undefined}
        aria-describedby={ariaDescribedBy}
        style={contentStyles}
      >
        {!hideHeader && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '14px 18px',
              borderBottom: `1px solid ${colors.border}`,
              flexShrink: 0,
              ...headerStyle,
            }}
          >
            <div
              id={titleId}
              style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, color: colors.text, ...titleStyle }}
            >
              {title}
            </div>
            {closeButton && (
              <button
                type="button"
                data-testid="modal-close"
                aria-label="关闭"
                title="关闭"
                onClick={() => requestClose('close-button')}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  width: 28, height: 28, padding: 0, border: 'none', borderRadius: 4,
                  background: 'transparent', color: colors.textTertiary, cursor: 'pointer', flexShrink: 0,
                }}
              >
                <X size={16} />
              </button>
            )}
          </div>
        )}
        <ModalCloseContext.Provider value={requestClose}>
          {children}
        </ModalCloseContext.Provider>
      </div>

      {confirmOpen && (
        <div
          data-modal-confirm="1"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: zIndex + 1,
            backgroundColor: 'rgba(0,0,0,0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div
            ref={confirmRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={confirmTitleId}
            style={{
              width: 'min(380px, calc(100vw - 32px))',
              backgroundColor: colors.surface || colors.bgSecondary,
              color: colors.text,
              border: `1px solid ${colors.border}`,
              borderRadius: theme.radius?.lg ?? 8,
              padding: 18,
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <div id={confirmTitleId} style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>
              {discardTitle || '放弃未保存的修改？'}
            </div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 16 }}>
              {discardMessage || '当前输入不会保存。'}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                ref={confirmCancelRef}
                type="button"
                data-testid="modal-discard-cancel"
                onClick={closeConfirm}
                style={{
                  padding: '6px 14px', fontSize: 12, borderRadius: 4, cursor: 'pointer',
                  background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`,
                }}
              >
                {discardCancelLabel}
              </button>
              <button
                type="button"
                data-testid="modal-discard-confirm"
                onClick={() => { setConfirmOpen(false); onClose('discard'); }}
                style={{
                  padding: '6px 14px', fontSize: 12, borderRadius: 4, cursor: 'pointer',
                  background: colors.error || '#e53935', color: '#fff', border: 'none', fontWeight: 600,
                }}
              >
                {discardConfirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    getOverlayRoot(),
  );
};

export default Modal;
