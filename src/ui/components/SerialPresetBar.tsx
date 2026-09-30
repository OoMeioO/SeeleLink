/**
 * SerialPresetBar — Serial 终端标签页顶部的「预设指令按钮条」
 *
 * 每个预设按钮 = 一组指令行(lines),点击后逐行发送,每行末尾补一个回车
 * ("\r",与手工按回车一致)。例如:
 *     按钮「logcat」 lines = ["su", "logcat | grep -iE \"begonia\""]
 *   点击后依次写入:su⏎ logcat | grep -iE "begonia"⏎
 * 按钮可增删/排序/改名,数量不限(≥10 无压力);配置按连接(connId)存
 * config.yaml 的 data.serialPresets,应用重启仍在。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useTheme } from '../themes';
import { Plus, Settings2, Trash2, ChevronUp, ChevronDown, X, Zap } from 'lucide-react';
import type { SerialPresetButton } from '../types';

interface SerialPresetBarProps {
  connId: string;
  /** 预设配置的稳定主键:用连接(SavedConn).id,重开会话也能找回同一组预设;
   *  没有稳定连接 id 时退回 connId(临时会话不跨会话保留) */
  connKey?: string;
  /** 仅在激活标签页渲染时 true(非激活标签页整条 display:none,由外层控制) */
  active?: boolean;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function newPreset(): SerialPresetButton {
  return { id: 'sp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), label: '新指令', lines: [''], sendEnter: true };
}

export const SerialPresetBar: React.FC<SerialPresetBarProps> = ({ connId, connKey, active = true }) => {
  const { theme, styles } = useTheme();
  const colors = theme.colors;
  const presetKey = connKey || connId;

  const [presets, setPresets] = useState<SerialPresetButton[]>([]);
  const [sending, setSending] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [draft, setDraft] = useState<SerialPresetButton[]>([]);

  const load = useCallback(async () => {
    const r = await window.electronAPI?.serialPresetsGet?.(presetKey);
    if (r && r.ok) setPresets(r.presets || []);
  }, [presetKey]);

  useEffect(() => { load(); }, [load]);

  // ── 按钮条:发送预设(逐行 + 回车) ──
  const sendPreset = async (p: SerialPresetButton) => {
    if (sending || !active) return;
    setSending(true);
    try {
      for (let i = 0; i < p.lines.length; i++) {
        const line = p.lines[i];
        if (!line) continue;
        const isLast = i === p.lines.length - 1;
        const enter = !(isLast && p.sendEnter === false);
        await window.electronAPI?.serialExecute?.(connId, line + (enter ? '\r' : ''));
        await sleep(80); // 行间小间隔,避免粘包;su → logcat 这类依赖设备逐个处理
      }
    } catch (e) {
      console.error('[SerialPresetBar] send error:', e);
    } finally {
      setSending(false);
    }
  };

  // ── 配置弹窗 ──
  const openConfig = () => {
    setDraft(presets.map(p => ({ ...p, lines: [...p.lines] })));
    setShowConfig(true);
  };

  const update = (id: string, patch: Partial<SerialPresetButton>) => {
    setDraft(prev => prev.map(p => (p.id === id ? { ...p, ...patch } : p)));
  };

  const move = (index: number, dir: -1 | 1) => {
    setDraft(prev => {
      const next = [...prev];
      const to = index + dir;
      if (to < 0 || to >= next.length) return prev;
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
  };

  const saveConfig = async () => {
    const r = await window.electronAPI?.serialPresetsSave?.(presetKey, draft);
    if (r && r.ok) setPresets(r.presets || []);
    setShowConfig(false);
  };

  const inputStyle: React.CSSProperties = {
    width: '100%', padding: '6px 8px', fontSize: 12, background: colors.bg, color: colors.text,
    border: `1px solid ${colors.border}`, borderRadius: 4, outline: 'none', boxSizing: 'border-box',
    fontFamily: 'inherit',
  };
  const btnBase: React.CSSProperties = {
    padding: '4px 10px', fontSize: 12, borderRadius: 4, cursor: 'pointer',
    background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}`,
  };

  return (
    <div style={{ display: active ? 'flex' : 'none', alignItems: 'center', gap: 6, padding: '4px 8px', background: colors.bgSecondary, borderBottom: `1px solid ${colors.border}`, flexShrink: 0, overflowX: 'auto' as const, overflowY: 'hidden' as const, minHeight: 34 }}>
      <span title="预设指令:点击按配置逐行发送(每行自动回车)" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: colors.textTertiary, fontSize: 11, flexShrink: 0 }}>
        <Zap size={11} style={{ verticalAlign: 'middle' }} /> 指令
      </span>
      {presets.length === 0 ? (
        <span style={{ fontSize: 11, color: colors.textTertiary, whiteSpace: 'nowrap', flexShrink: 0 }}>暂无预设 — 点 ⚙ 配置快速指令按钮</span>
      ) : (
        presets.map(p => (
          <button
            key={p.id}
            onClick={() => sendPreset(p)}
            disabled={sending || !active}
            title={p.lines.join(' ⏎ ')}
            style={{
              ...btnBase, flexShrink: 0, whiteSpace: 'nowrap' as const,
              opacity: sending ? 0.55 : 1, cursor: sending || !active ? 'not-allowed' : 'pointer',
            }}
          >
            {p.label || '(未命名)'}
          </button>
        ))
      )}
      <button onClick={openConfig} title="配置预设指令(增删/排序/指令内容)" style={{ ...btnBase, marginLeft: 'auto', flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Settings2 size={12} style={{ verticalAlign: 'middle' }} /> 配置
      </button>

      {/* ── 配置弹窗 ── */}
      {showConfig && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
          onClick={() => setShowConfig(false)}>
          <div style={{ background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 8, padding: 18, width: 620, maxHeight: '82vh', display: 'flex', flexDirection: 'column' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 600, fontSize: 15, color: colors.text, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Settings2 size={15} style={{ verticalAlign: 'middle' }} /> 预设指令按钮
            </div>
            <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 12 }}>
              每个按钮 = 一组指令行,点击后逐行发送并自动回车;如两行 "su"、"logcat | grep -iE "begonia"" 即实现 su ⏎ logcat ⏎。按钮数量不限。
            </div>
            <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {draft.length === 0 && (
                <div style={{ fontSize: 12, color: colors.textTertiary, textAlign: 'center', padding: 20 }}>还没有按钮,点下方「+ 添加按钮」</div>
              )}
              {draft.map((p, idx) => (
                <div key={p.id} style={{ border: `1px solid ${colors.border}`, borderRadius: 6, padding: 10, background: colors.surface }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 }}>
                    <span style={{ fontSize: 11, color: colors.textTertiary, flexShrink: 0, width: 22 }}>{idx + 1}.</span>
                    <input
                      value={p.label}
                      onChange={e => update(p.id, { label: e.target.value })}
                      placeholder="按钮显示文字(如: logcat)"
                      style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                    />
                    <button onClick={() => move(idx, -1)} title="上移" style={{ ...btnBase, padding: '4px 6px', flexShrink: 0 }}><ChevronUp size={13} /></button>
                    <button onClick={() => move(idx, 1)} title="下移" style={{ ...btnBase, padding: '4px 6px', flexShrink: 0 }}><ChevronDown size={13} /></button>
                    <button onClick={() => setDraft(prev => prev.filter(x => x.id !== p.id))} title="删除" style={{ ...btnBase, padding: '4px 6px', flexShrink: 0, color: colors.error }}><Trash2 size={13} /></button>
                  </div>
                  <textarea
                    value={p.lines.join('\n')}
                    onChange={e => update(p.id, { lines: e.target.value.split('\n') })}
                    rows={2}
                    placeholder={'每行一条指令,自动回车\n示例:\nsu\nlogcat | grep -iE "begonia"'}
                    style={{ ...inputStyle, resize: 'vertical' as const, fontFamily: 'monospace' }}
                  />
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: colors.textSecondary, marginTop: 6, cursor: 'pointer' }}>
                    <input type="checkbox" checked={p.sendEnter !== false} onChange={e => update(p.id, { sendEnter: e.target.checked })} style={{ margin: 0 }} />
                    最后一行发送后回车(关掉可用于纯文本粘贴)
                  </label>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 12, alignItems: 'center' }}>
              <button onClick={() => setDraft(prev => [...prev, newPreset()])} style={{ ...btnBase, background: colors.primary, color: '#fff', border: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Plus size={13} /> 添加按钮
              </button>
              <div style={{ flex: 1 }} />
              <button onClick={() => setShowConfig(false)} style={btnBase}>取消</button>
              <button onClick={saveConfig} style={{ ...btnBase, background: colors.success, color: '#fff', border: 'none' }}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SerialPresetBar;