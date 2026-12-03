/**
 * TerminalCore.tsx — Minimal xterm wrapper with theme awareness and full handle
 *
 * Exposes TerminalHandle via forwardRef + useImperativeHandle.
 * Uses CSS display (not visibility) for show/hide — visible=false → display:none.
 * Registers onReady once on mount (empty deps array), never on re-renders.
 */
import React, { useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import { Terminal as XTerminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { TerminalHandle } from './types.js';
import { useTerminalTheme } from './useTerminalTheme.js';
import { useTheme } from '../../themes';

interface TerminalCoreProps {
  tabId: string;
  visible?: boolean;
  /** Called once after xterm.open() — caller uses handle to write/receive data */
  onReady?: (tabId: string, handle: TerminalHandle) => void;
  /** Called after a size change (fit) — caller can sync the backend PTY size. */
  onResize?: (tabId: string, cols: number, rows: number) => void;
}

export const TerminalCore = forwardRef<TerminalHandle, TerminalCoreProps>(
  ({ tabId, visible = true, onReady, onResize }, _ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const termRef      = useRef<XTerminal | null>(null);
    const fitRef       = useRef<FitAddon | null>(null);
    const initedRef    = useRef(false);
    const xtermTheme   = useTerminalTheme();
    const { theme } = useTheme();
    const colors = theme?.colors || { surface: '#2d2d2f', border: '#4e4e4e', text: '#e5e5e5', bgHover: '#3d3d40' };
    // P3-8: per-menu cleanup handles to prevent timer/eventListener leaks
    const menuCleanupRef = useRef<{
      timeoutId: number; outsideListener: ((ev: MouseEvent) => void) | null; keyListener: ((ev: KeyboardEvent) => void) | null;
    }>({ timeoutId: 0, outsideListener: null, keyListener: null });

    // 卸载时从操作桥移除本 tab 的注册
    useEffect(() => () => {
      const map = (window as any).__seelelinkTerminals;
      if (map && map.delete) map.delete(tabId);
    }, [tabId]);

    // Initialize xterm — runs once per tabId (empty deps)
    useEffect(() => {
      if (!containerRef.current || initedRef.current) return;

      // Ensure xterm modules are loaded
      if (typeof XTerminal === 'undefined' || typeof FitAddon === 'undefined') {
        console.error('[Terminal] xterm modules not loaded, retrying...');
        initedRef.current = false;
        return;
      }

      initedRef.current = true;

      let term;
      try {
        term = new XTerminal({
          cursorBlink: true,
          fontSize: 14,
          fontFamily: '"SF Mono", Menlo, "Cascadia Code", "Fira Code", Consolas, "Microsoft YaHei", monospace',
          theme: xtermTheme,
          cursorStyle: 'block',
          // bellStyle was removed from ITerminalOptions in newer xterm; suppress
          // the beep via the options bag cast.
          ...({ bellStyle: 'none' } as Record<string, unknown>),
          scrollback: 10000,
        } as any);
      } catch (e) {
        console.error('[Terminal] Failed to create terminal:', e);
        initedRef.current = false;
        return;
      }

      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(containerRef.current);

      // Ctrl+C / Ctrl+V(终端默认 Ctrl+C=SIGINT、Ctrl+V=0x16, 都不是复制/粘贴):
      //  - 有选中文本: Ctrl+C 复制并清选区, 不发送 SIGINT
      //  - 无选中: Ctrl+C 保持原行为(SIGINT)
      //  - Ctrl+V: 读剪贴板后直接发后端(绕过 bracketed paste)
      //  - Ctrl+Shift+C / Ctrl+Shift+V: 强制复制/粘贴(传统终端习惯)
      // 注意: xterm 6 会对同一次按键调用两次 handler(keydown + keypress),
      //       用 150ms 时间去重, 否则 Ctrl+V 会粘贴两遍。
      let lastShortcutAt = 0;
      const isMac = window.electronAPI?.platform === 'darwin' || /Mac/i.test(navigator.platform || '');
      term.attachCustomKeyEventHandler((e: KeyboardEvent) => {
        const ctrl = e.ctrlKey || e.metaKey;
        if (!ctrl || e.altKey) return true;
        const key = (e.key || '').toLowerCase();
        if (key !== 'c' && key !== 'v') return true;

        const now = Date.now();
        if (now - lastShortcutAt < 150) return false;
        lastShortcutAt = now;

        if (e.shiftKey && key === 'c') {
          e.preventDefault();
          const sel = term.getSelection();
          if (sel) { navigator.clipboard.writeText(sel).catch(() => {}); term.clearSelection(); }
          return false;
        }
        if (e.shiftKey && key === 'v') {
          e.preventDefault();
          navigator.clipboard.readText().then(t => { if (t) sendPaste(t); }).catch(() => {})
            .finally(() => { try { term.focus(); } catch { /* ignore */ } });
          return false;
        }
        if (key === 'c') {
          if (term.hasSelection()) {
            e.preventDefault();
            const sel = term.getSelection();
            if (sel) navigator.clipboard.writeText(sel).catch(() => {});
            term.clearSelection();
            return false;
          }
          // macOS: Cmd+C without selection is a no-op (Ctrl+C remains SIGINT)
          if (isMac && e.metaKey) { e.preventDefault(); return false; }
          return true; // 无选中 → 让 xterm 发送 SIGINT
        }
        // key === 'v'
        // macOS: Ctrl+V is the terminal's literal-next, not paste
        if (isMac && e.ctrlKey && !e.metaKey) return true;
        e.preventDefault();
        navigator.clipboard.readText().then(t => { if (t) sendPaste(t); }).catch(() => {})
          .finally(() => { try { term.focus(); } catch { /* ignore */ } });
        return false;
      });

      // 粘贴直接发给后端, 绕过 xterm 的 bracketed paste 包装
      // (部分 shell 如 MINGW64 bash 会把 ESC[200~ / ESC[201~ 原样打印出来)
      const sendPaste = (text: string) => {
        if (!text) return;
        const sendInput = (window as any).__terminalPanelInput;
        if (typeof sendInput === 'function') {
          sendInput(tabId, text);
        } else {
          try { term.paste(text); } catch { /* ignore */ }
        }
        try { term.focus(); } catch { /* ignore */ }
      };

      // 注册"tab → 终端操作"桥,供应用菜单(Edit→Copy/Paste/SelectAll)与快捷键调用
      let lastMenuPasteAt = 0;
      const termActions = {
        copy: () => { const s = term.getSelection(); if (s) { navigator.clipboard.writeText(s); term.clearSelection(); } },
        paste: () => {
          // 同一次点击可能被菜单/右键触发两遍, 150ms 内只粘贴一次
          const now = Date.now();
          if (now - lastMenuPasteAt < 150) return;
          lastMenuPasteAt = now;
          navigator.clipboard.readText().then(t => {
            if (t) sendPaste(t);
          }).catch(() => {}).finally(() => {
            // 粘贴后把焦点还给 xterm:从 Edit 菜单/右键菜单粘贴时焦点在菜单上,
            // 不重新聚焦的话用户必须再点一下终端才能继续输入。
            try { term.focus(); term.scrollToBottom(); } catch { /* ignore */ }
          });
        },
        selectAll: () => term.selectAll(),
        pasteText: (text: string) => sendPaste(text),
        focus: () => term.focus(),
      };
      (window as any).__seelelinkTerminals = (window as any).__seelelinkTerminals || new Map<string, typeof termActions>();
      (window as any).__seelelinkTerminals.set(tabId, termActions);

      // 任何 paste(原生 Ctrl+V / 浏览器默认粘贴 / 菜单粘贴)结束后都把焦点留在终端。
      // 部分场景下粘贴事件会让焦点落回 body,导致用户必须再点一下交互区。
      const onPaste = () => {
        setTimeout(() => { try { term.focus(); } catch { /* ignore */ } }, 0);
      };
      // 用捕获阶段: xterm 自己的 paste handler 可能会 stopPropagation,
      // 冒泡阶段监听不到,捕获阶段才能保证粘贴结束后重新聚焦。
      containerRef.current.addEventListener('paste', onPaste, true);

      // Right-click context menu: copy / paste / select all
      containerRef.current.addEventListener('contextmenu', (e: MouseEvent) => {
        e.preventDefault();
        const selection = term.getSelection();
        const { clientX: x, clientY: y } = e;

        const menu = document.createElement('div');
        menu.style.cssText = [
          'position:fixed',
          `left:${x}px`,
          `top:${y}px`,
          `background:${colors.surface}`,
          `border:1px solid ${colors.border}`,
          'border-radius:6px',
          'padding:4px 0',
          'z-index:99999',
          'font-family:system-ui,sans-serif',
          'font-size:13px',
          `color:${colors.text}`,
          'min-width:140px',
          'box-shadow:0 4px 12px rgba(0,0,0,0.4)',
        ].join(';');

        const items = [
          {
            label: 'Copy',
            enabled: !!selection,
            action: () => { if (selection) { navigator.clipboard.writeText(selection); term.clearSelection(); } },
          },
          {
            label: 'Paste',
            enabled: true,
            action: () => {
              navigator.clipboard.readText().then(text => { if (text) sendPaste(text); }).catch(() => {}).finally(() => {
                // 菜单关闭后焦点回到终端,粘贴完可以直接继续输入
                requestAnimationFrame(() => { try { term.focus(); term.scrollToBottom(); } catch { /* ignore */ } });
              });
            },
          },
          { label: '', divider: true },
          {
            label: 'Select All',
            enabled: true,
            action: () => term.selectAll(),
          },
        ];

        items.forEach(item => {
          if (item.divider) {
            const sep = document.createElement('div');
            sep.style.cssText = `height:1px;background:${colors.border};margin:4px 8px`;
            menu.appendChild(sep);
            return;
          }
          const btn = document.createElement('div');
          btn.textContent = item.label;
          btn.style.cssText = [
            'padding:6px 16px',
            'cursor:pointer',
            'transition:background 0.1s',
            item.enabled ? '' : 'opacity:0.4;cursor:default',
          ].join(';');
          if (item.enabled) {
            btn.addEventListener('mouseenter', () => { btn.style.background = colors.bgHover; });
            btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
          }
          btn.addEventListener('click', () => {
            item.action();
            closeMenu();
          });
          menu.appendChild(btn);
        });

        const closeMenu = () => {
          if (!document.body.contains(menu)) return;
          menu.remove();
          if (menuCleanupRef.current.timeoutId) { clearTimeout(menuCleanupRef.current.timeoutId); menuCleanupRef.current.timeoutId = 0; }
          if (menuCleanupRef.current.outsideListener) { document.removeEventListener('mousedown', menuCleanupRef.current.outsideListener); menuCleanupRef.current.outsideListener = null; }
          if (menuCleanupRef.current.keyListener) { document.removeEventListener('keydown', menuCleanupRef.current.keyListener); menuCleanupRef.current.keyListener = null; }
        };

        // Close on outside click or Escape
        menuCleanupRef.current.outsideListener = (ev: MouseEvent) => {
          if (!menu.contains(ev.target as Node)) closeMenu();
        };
        menuCleanupRef.current.keyListener = (ev: KeyboardEvent) => { if (ev.key === 'Escape') closeMenu(); };
        document.addEventListener('mousedown', menuCleanupRef.current.outsideListener);
        document.addEventListener('keydown', menuCleanupRef.current.keyListener);

        // Auto-close after 10s
        menuCleanupRef.current.timeoutId = window.setTimeout(closeMenu, 10000);

        document.body.appendChild(menu);
      });

      // Fit after DOM paint, then notify caller so backend PTY/SSH size syncs.
      const fitAndNotify = () => {
        try {
          fit.fit();
          onResize?.(tabId, term.cols, term.rows);
        } catch { /* container may be hidden */ }
      };
      requestAnimationFrame(() => requestAnimationFrame(() => {
        fitAndNotify();
        try { term.focus(); } catch { /* ignore */ }
      }));

      termRef.current = term;
      fitRef.current  = fit;

      // Handle user keyboard input — route to panel
      term.onData((data: string) => {
        // xterm 在 bracketed paste 模式下会给 term.paste 的内容加 ESC[200~/ESC[201~;
        // 部分 shell(MINGW64 bash 等)不识别, 会原样打印, 这里统一剥掉。
        data = data.replace(/\x1b\[200~/g, '').replace(/\x1b\[201~/g, '');
        if (!data) return;
        // Strip ALL ConPTY/VT100 focus tracking sequences.
        // CSI sequences starting with ESC[ that end in I (focus-in) or O (focus-out)
        // must NOT be sent to the shell backend — they are terminal-local events.
        if (data.startsWith('\x1b[') && (data.endsWith('I') || data.endsWith('O'))) return;
        // VT100 two-byte focus sequences (ESC I = INDEX, ESC O = RI)
        if (data === '\x1bI' || data === '\x1bO') return;
        // Bracketed paste mode enable/disable (ConPTY enables this for PowerShell)
        if (data === '\x1b[?2026h' || data === '\x1b[?2026l') return;
        // Any lone ESC[ — partial CSI prefix that leaked through
        if (data === '\x1b[') return;
        // Route to panel
        const sendInput = (window as any).__terminalPanelInput;
        if (sendInput) sendInput(tabId, data);
      });

      // ResizeObserver for visible containers — fit + sync backend PTY size.
      let lastW = 0, lastH = 0;
      const ro = new ResizeObserver(() => {
        if (containerRef.current && containerRef.current.style.display !== 'none') {
          const w = containerRef.current.clientWidth, h = containerRef.current.clientHeight;
          // Only act on real changes (avoid infinite loop on tiny deltas)
          if (Math.abs(w - lastW) < 2 && Math.abs(h - lastH) < 2) return;
          lastW = w; lastH = h;
          try {
            fit.fit();
            onResize?.(tabId, term.cols, term.rows);
          } catch { /* ignore */ }
        }
      });
      ro.observe(containerRef.current);

      // Build the handle
      const handle: TerminalHandle = {
        write:         (data) => { try { term?.write(data); } catch (e) { console.error('[Terminal] write error:', e); } },
        clear:         ()    => { try { term?.clear(); } catch { /* ignore */ } },
        focus:         ()    => { try { term?.focus(); } catch { /* ignore */ } },
        resize:        ()    => { try { fit?.fit(); } catch { /* ignore */ } },
        getAllText:    ()    => { try { return term?.buffer?.active?.getLine(0)?.translateToString(true) ?? ''; } catch { return ''; } },
        getVisibleText: ()   => { try { return term?.buffer?.active?.viewportElement?.textContent ?? ''; } catch { return ''; } },
        hasSelection:   ()    => { try { return term?.hasSelection() ?? false; } catch { return false; } },
        getSelection:  ()    => { try { return term?.getSelection() ?? ''; } catch { return ''; } },
        copySelection: ()    => { try { term?.copySelection(); } catch { /* ignore */ } },
        paste:         (text) => { try { term?.paste(text); term?.focus(); } catch { /* ignore */ } },
        selectAll:     ()    => { try { term?.selectAll(); } catch { /* ignore */ } },
        clearSelection:()    => { try { term?.clearSelection(); } catch { /* ignore */ } },
        getSize:       ()    => ({ cols: term?.cols ?? 80, rows: term?.rows ?? 24 }),
        scrollToBottom:()    => { try { term?.scrollToBottom(); } catch { /* ignore */ } },
      };

      if (onReady) onReady(tabId, handle);

      return () => {
        ro.disconnect();
        containerRef.current?.removeEventListener('paste', onPaste, true);
        // P3-8: clean up any open context menu resources
        if (menuCleanupRef.current.timeoutId) clearTimeout(menuCleanupRef.current.timeoutId);
        if (menuCleanupRef.current.outsideListener) document.removeEventListener('mousedown', menuCleanupRef.current.outsideListener);
        if (menuCleanupRef.current.keyListener) document.removeEventListener('keydown', menuCleanupRef.current.keyListener);
        term.dispose();
        termRef.current = null;
        fitRef.current  = null;
        initedRef.current = false;
      };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tabId]);

    // Update xterm theme when theme changes
    useEffect(() => {
      if (termRef.current) {
        termRef.current.options.theme = xtermTheme;
      }
    }, [xtermTheme]);

    useImperativeHandle(_ref, () => {
      const term = termRef.current as (XTerminal & {
        copySelection?: () => void;
        buffer: { active: { viewportElement?: HTMLElement } };
      }) | null;
      const fit  = fitRef.current;
      return {
        write:         (data) => term?.write(data),
        clear:         ()    => term?.clear(),
        focus:         ()    => term?.focus(),
        resize:        ()    => { try { fit?.fit(); } catch { /* ignore */ } },
        getAllText:    ()    => term?.buffer.active.getLine(0)?.translateToString(true) ?? '',
        getVisibleText: ()   => term?.buffer.active.viewportElement?.textContent ?? '',
        hasSelection:  ()    => term?.hasSelection() ?? false,
        getSelection:  ()    => term?.getSelection() ?? '',
        copySelection: ()    => term?.copySelection?.(),
        paste:         (text) => { term?.paste(text); term?.focus(); },
        selectAll:     ()    => term?.selectAll(),
        clearSelection:()    => term?.clearSelection(),
        getSize:       ()    => ({ cols: term?.cols ?? 80, rows: term?.rows ?? 24 }),
        scrollToBottom:()    => term?.scrollToBottom(),
      };
    }, []);

    return (
      <div
        ref={containerRef}
        data-terminal-tab={tabId}
        style={{
          display: visible ? 'block' : 'none',
          width:   '100%',
          height:  '100%',
          background: 'transparent',
          position: 'absolute',
          top: 0,
          left: 0,
        }}
      />
    );
  }
);

TerminalCore.displayName = 'TerminalCore';
