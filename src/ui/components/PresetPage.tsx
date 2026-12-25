/**
 * PresetPage — browse & run device operation presets.
 *
 * A preset is a JSON "operation手法": e.g. install APK (adb install / serial
 * pm install / ftp + serial), power off, pull device log, dump device info
 * capability properties. One operation → several VARIANT recipes (adb /
 * serial / ssh transports). Builtin presets come from electron/presets/*.json,
 * users/teams add theirs under ~/.seelelink/plugins/<plugin>/presets/.
 *
 * Execution runs steps sequentially in-page, mapping each step to the existing
 * electronAPI bridge (execAdb / serialExecute / ftpUpload / logSession*) with
 * {placeholder} substitution from the input form.
 */
import React, { useState, useCallback, useEffect } from 'react';
import { useTheme, textColorForBg } from '../themes';
import {
  Play, Loader, Square, Package, Wrench, Power, Activity, FileText,
  Terminal as TerminalIcon, ChevronDown, ChevronRight, Check, X,
  AlertTriangle, RefreshCw, FileUp, Smartphone, Database, Box, Zap,
} from 'lucide-react';
import type { OperationPreset, PresetVariant, PresetStep } from '../types';

const white = (bg: string) => textColorForBg(bg);

/** Available presets in the registry (with builtin plugin source). */
async function loadPresets(): Promise<OperationPreset[]> {
  try {
    const r = await window.electronAPI.presetsList();
    return r.presets || [];
  } catch {
    return [];
  }
}

/** Substitute {key} placeholders in a string from the filled inputs. */
function subst(tpl: string, values: Record<string, string>): string {
  return String(tpl || '').replace(/\{(\w+)\}/g, (_m, key: string) => {
    const v = values[key];
    return v !== undefined && v !== null ? v : `{${key}}`;
  });
}

function iconFor(p: OperationPreset): React.ReactNode {
  const cat = (p.category || '').toLowerCase();
  const map: Record<string, React.ReactNode> = {
    power: <Power size={15} />,
    install: <Package size={15} />,
    log: <FileText size={15} />,
    inspect: <Zap size={15} />,
    process: <Activity size={15} />,
    tvlog: <Database size={15} />,
  };
  return map[cat] || <Wrench size={15} />;
}

interface LogLine {
  key: number;
  kind: 'cmd' | 'out' | 'ok' | 'err' | 'note';
  text: string;
}

function stepCmd(step: PresetStep, v: Record<string, string>): string {
  switch (step.action) {
    case 'adb': return 'adb ' + (step.args || []).map(a => subst(a, v)).join(' ');
    case 'adbKeyevent': return `adb keyevent ${step.code}`;
    case 'serial': return `serial → ` + JSON.stringify(subst(step.send, v));
    case 'ssh': return `ssh → ` + subst(step.cmd, v);
    case 'wait': return `wait ${step.ms}ms`;
    case 'ftpUpload': return `ftp upload → ${step.remoteDir || '/data/local/tmp'}`;
    case 'logSession.start': return `log session start (${step.name || ''})`;
    case 'logSession.stop': return `log session stop (${step.name || ''})`;
    case 'prop': return `property: ${step.key || ''}`;
    case 'note': return step.text || '';
    default: return (step as { action: string }).action;
  }
}

export const PresetPage: React.FC<{ onOpenLogs?: () => void }> = ({ onOpenLogs }) => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const fg = white(colors.bg);

  const [presets, setPresets] = useState<OperationPreset[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<OperationPreset | null>(null);
  const [variant, setVariant] = useState<PresetVariant | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [running, setRunning] = useState(false);
  const [usedAdbDevice, setUsedAdbDevice] = useState('');

  // refresh
  const load = useCallback(async () => {
    const pr = await loadPresets();
    setPresets(pr);
    if (selected) {
      const next = pr.find((p) => p.id === selected.id);
      setSelected(next || null);
      if (next) setVariant(next.variants[0] || null);
    }
  }, [selected]);

  useEffect(() => { load(); }, [load]);

  const pushLog = (kind: LogLine['kind'], text: string) => {
    setLogs((prev) => [...prev, { key: Date.now() + Math.random(), kind, text }]);
  };

  /** Run the selected preset variant, one step at a time. */
  const run = async () => {
    if (!selected || !variant || running) return;
    setRunning(true);
    setLogs([]);
    const values: Record<string, string> = { ...inputs };
    // Derive derived placeholders (e.g. apkName from apkPath).
    if (values['apkPath']) {
      values['apkName'] = values['apkPath'].split(/[\\/]/).pop() || '';
    }

    try {
      for (let i = 0; i < variant.steps.length; i++) {
        const step = variant.steps[i];
        if (step.action === 'note') {
          pushLog('note', step.text || '');
          continue;
        }

        const label = step.name || stepCmd(step, values);
        pushLog('cmd', `[${i + 1}/${variant.steps.length}] ${label}`);
        if (!('optional' in step) || step.optional !== true) {
          // all steps run; optional means "don't fail if error"
        }

        try {
          switch (step.action) {
            case 'adb': {
              const args = (step.args || []).map((a) => subst(a, values) as string);
              if (args[0] === '-s') setUsedAdbDevice(args[1] || '');
              const r = await window.electronAPI.execAdb(args);
              if (r) {
                const cl = r as { ok?: boolean; stdout?: string; stderr?: string; code?: number; error?: string };
                if (cl.stdout) pushLog('out', cl.stdout.trim());
                if (cl.stderr) pushLog('err', '[stderr] ' + cl.stderr.trim());
                if (cl.error) pushLog('err', '[error] ' + cl.error);
                if (cl.ok === false && !cl.error) pushLog('err', `exit ${cl.code ?? '?'}`);
              } else {
                pushLog('err', 'execAdb 返回空');
              }
              break;
            }
            case 'adbKeyevent':
              await window.electronAPI.execAdb(['-s', usedAdbDevice || '', 'shell', 'input', 'keyevent', String(step.code)]);
              break;
            case 'serial': {
              const send = subst(step.send, values);
              const connId = values['connId'] || '';
              await window.electronAPI.serialExecute(connId, send + (send.endsWith('\r') ? '' : '\r'));
              if (step.expect) pushLog('out', `expect: ${step.expect}`);
              else pushLog('out', 'sent ✓');
              break;
            }
            case 'ftpUpload': {
              const connId = values['connId'] || '';
              const localPath = subst(step.localPath, values);
              const remoteDir = subst(step.remoteDir || '/data/local/tmp', values);
              const r = await window.electronAPI.ftpUpload(connId, localPath, remoteDir);
              const cl = r as { ok?: boolean; error?: string; file?: string; remotePath?: string };
              if (cl.ok === false || cl.error) pushLog('err', 'FTP 上传失败: ' + (cl.error || ''));
              else pushLog('out', `已上传 → ${cl.remotePath || remoteDir}`);
              break;
            }
            case 'wait':
              await new Promise((res) => setTimeout(res, step.ms || 0));
              break;
            case 'logSession.start': {
              const connId = values['connId'] || `preset-${selected.id}`;
              const params = (step.params || {}) as Record<string, unknown>;
              const r = await window.electronAPI.logSessionStart({
                connId,
                device: values['device'] || usedAdbDevice || 'device',
                tags: Array.isArray(params.tags) ? (params.tags as string[]) : undefined,
                excludeTags: Array.isArray(params.excludeTags) ? (params.excludeTags as string[]) : undefined,
                suffix: selected.id,
              });
              if (r && (r as { ok?: boolean }).ok === false) pushLog('err', 'log session start 失败');
              else pushLog('out', `log session ${(r as { sessionId?: string }).sessionId || ''} @ ${(r as { sessionDir?: string }).sessionDir || ''}`);
              break;
            }
            case 'logSession.stop': {
              const connId = (step as { connIdKey?: string }).connIdKey && values[(step as { connIdKey?: string }).connIdKey!]
                ? values[(step as { connIdKey?: string }).connIdKey!]
                : (values['connId'] || `preset-${selected.id}`);
              const r = await window.electronAPI.logSessionStop(connId);
              if (r && (r as { ok?: boolean }).ok === false) pushLog('err', 'log session stop 失败');
              else pushLog('out', `log session stopped, size ${((r as { sizeMb?: number }).sizeMb ?? 0).toFixed(2)}MB`);
              break;
            }
            case 'prop': {
              if (step.key) {
                const r = await window.electronAPI.execAdb(['-s', usedAdbDevice || '', 'shell', 'getprop', subst(step.key, values)]);
                const cl = r as { ok?: boolean; stdout?: string };
                pushLog('out', `${step.key}: ${(cl.stdout || '').trim() || '(empty)'}`);
              }
              break;
            }
            default:
              pushLog('err', `unknown action: ${(step as { action: string }).action}`);
          }
        } catch (e: any) {
          pushLog('err', '执行异常: ' + (e?.message || String(e)));
        }
      }
      pushLog('ok', '完成');
    } finally {
      setRunning(false);
      if (onOpenLogs) { /* leave cursor on this page */ }
    }
  };

  const catGroups: Record<string, string> = {
    power: '电源', install: '安装', log: '日志', inspect: '排查', process: '进程', tvlog: '电视日志',
  };
  const grouped: { cat: string; items: OperationPreset[] }[] = [];
  const q = query.trim().toLowerCase();
  const filtered = q
    ? presets.filter((p) => `${p.name || ''} ${p.description || ''} ${p.category || ''} ${p.id || ''}`.toLowerCase().includes(q))
    : presets;
  const cOrder = ['power', 'install', 'log', 'inspect', 'process', 'tvlog'];
  for (const c of cOrder) {
    const items = filtered.filter((p) => (p.category || '').toLowerCase() === c);
    if (items.length) grouped.push({ cat: catGroups[c] || c, items });
  }
  const other = filtered.filter((p) => !cOrder.includes((p.category || '').toLowerCase()));
  if (other.length) grouped.push({ cat: '其他', items: other });

  return (
    <div data-testid="preset-page" className="page-shell" style={{ display: 'flex', flex: 1, minWidth: 0, minHeight: 0, boxSizing: 'border-box', padding: '16px 20px', color: 'var(--text, #ECEDEF)', gap: 16, overflow: 'hidden' }}>
      {/* left: preset list */}
      <div style={{ width: 280, overflow: 'auto', paddingRight: 4, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <span style={{ fontWeight: 600, fontSize: 13, opacity: 0.9 }}>操作预设</span>
          <button data-testid="preset-refresh" onClick={load} style={{
            height: 28, padding: '0 8px', boxSizing: 'border-box',
            background: 'var(--surface, #17191E)', border: '1px solid var(--border, #262A33)', borderRadius: 6,
            color: colors.primary, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
            display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5,
          }}>
            <RefreshCw size={13} /> 刷新
          </button>
        </div>
        <input
          type="search"
          data-testid="preset-search"
          aria-label="搜索预设"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索预设名称 / 分类 / 说明…"
          style={{
            width: '100%', boxSizing: 'border-box', marginBottom: 10, padding: '6px 10px', fontSize: 12,
            borderRadius: 8, background: colors.bg, color: fg, border: `1px solid ${colors.border}`, outline: 'none',
          }}
        />
        {grouped.map((g) => (
          <div key={g.cat} style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 11, opacity: 0.55, marginBottom: 4, letterSpacing: 1 }}>
              {g.cat.toUpperCase()}
            </div>
            {g.items.map((p) => {
              const active = selected?.id === p.id;
              return (
                <button key={p.id} data-testid={`preset-item-${p.id}`} onClick={() => { setSelected(p); setVariant(p.variants[0] || null); setInputs({}); setLogs([]); }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                    padding: '8px 10px', marginBottom: 4, borderRadius: 8, cursor: 'pointer',
                    background: active ? colors.primary + '22' : 'transparent',
                    border: `1px solid ${active ? colors.primary : colors.border}`,
                    color: fg, fontSize: 13,
                  }}>
                  {iconFor(p)}
                  <span style={{ flex: 1 }}>{p.name}</span>
                  <span style={{ fontSize: 10, opacity: 0.5 }}>{p.variants.length}</span>
                </button>
              );
            })}
          </div>
        ))}
        {presets.length === 0 ? (
          <div style={{ opacity: 0.5, fontSize: 12, padding: 12 }}>
            暂无预设。
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ opacity: 0.5, fontSize: 12, padding: 12 }}>
            无匹配预设。
          </div>
        ) : null}
      </div>

      {/* right: detail + run */}
      <div style={{ flex: 1, overflow: 'auto', borderLeft: `1px solid ${colors.border}`, paddingLeft: 20 }}>
        {!selected ? (
          <div style={{ opacity: 0.45, fontSize: 13, marginTop: 40, textAlign: 'center' }}>
            选择左侧一个预设开始。<br />
            <span style={{ fontSize: 11 }}>预设即“操作手法”:同一操作可有多通道变体 (adb / 串口 / ssh)。</span>
          </div>
        ) : (
          <>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>
              {selected.name}
            </div>
            {selected.description && (
              <div style={{ fontSize: 12, opacity: 0.65, marginBottom: 12 }}>{selected.description}</div>
            )}

            {/* variant selector */}
            {selected.variants.length > 1 && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                {selected.variants.map((v) => {
                  const vActive = variant?.id === v.id;
                  return (
                    <button key={v.id} data-testid={`preset-variant-${v.id}`} onClick={() => setVariant(v)} style={{
                      padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 12,
                      background: vActive ? colors.primary + '22' : 'transparent',
                      border: `1px solid ${vActive ? colors.primary : colors.border}`, color: fg,
                    }}>
                      {v.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* inputs */}
            {selected.inputs && selected.inputs.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                {selected.inputs.map((inp) => (
                  <div key={inp.key} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                    <label style={{ width: 150, fontSize: 12, opacity: 0.8 }}>{inp.label}</label>
                    {inp.type === 'file' ? (
                      <input type="text" data-testid={`preset-input-${inp.key}`} value={inputs[inp.key] || ''} onChange={(e) => setInputs({ ...inputs, [inp.key]: e.target.value })}
                        placeholder="本地文件绝对路径…" style={{ flex: 1, padding: '6px 10px', borderRadius: 8, background: colors.bg, color: fg, border: `1px solid ${colors.border}`, fontSize: 12 }} />
                    ) : (
                      <input data-testid={`preset-input-${inp.key}`} value={inputs[inp.key] || ''} onChange={(e) => setInputs({ ...inputs, [inp.key]: e.target.value })}
                        placeholder={inp.default || ''} style={{ flex: 1, padding: '6px 10px', borderRadius: 8, background: colors.bg, color: fg, border: `1px solid ${colors.border}`, fontSize: 12 }} />
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* run bar */}
            <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center' }}>
              <button data-testid="preset-run" onClick={run} disabled={running || !variant} style={{
                display: 'flex', alignItems: 'center', gap: 6, padding: '7px 16px', borderRadius: 8,
                background: colors.primary, color: white(colors.primary), border: 'none', cursor: 'pointer', fontWeight: 600, fontSize: 13,
                opacity: running || !variant ? 0.5 : 1,
              }}>
                {running ? <Loader size={14} className="spin" /> : <Play size={14} />}
                {running ? '运行中…' : '运行'}
              </button>
              {selected._source === 'plugin' && selected._plugin && (
                <span style={{ fontSize: 11, opacity: 0.6 }}>来源:插件 {selected._plugin}</span>
              )}
            </div>

            {/* steps preview */}
            <div style={{ fontSize: 11, opacity: 0.55, marginBottom: 6 }}>步骤预览 ({variant?.steps.length || 0})</div>
            {variant && (
              <div style={{ fontSize: 12, marginBottom: 12 }}>
                {variant.steps.map((s, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 2 }}>
                    <ChevronRight size={11} style={{ opacity: 0.4 }} />
                    <span style={{ opacity: 0.85 }}>{stepCmd(s, inputs)}</span>
                  </div>
                ))}
              </div>
            )}

            {/* output */}
            {logs.length > 0 && (
              <div style={{ borderTop: `1px solid ${colors.border}`, paddingTop: 12 }}>
                <div style={{ fontSize: 11, opacity: 0.55, marginBottom: 6 }}>执行输出</div>
                <div style={{ background: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 8, padding: 10, fontFamily: 'monospace', fontSize: 11.5, maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                  {logs.map((l) => (
                    <div key={l.key} style={{
                      color: l.kind === 'err' ? '#ff6b6b' : l.kind === 'ok' ? '#4ade80' : l.kind === 'cmd' ? colors.primary : l.kind === 'note' ? 'rgba(255,255,255,0.7)' : 'inherit',
                      marginBottom: 2,
                    }}>
                      {l.kind === 'cmd' ? '▸ ' : l.kind === 'err' ? '✗ ' : l.kind === 'ok' ? '✓ ' : l.kind === 'note' ? '· ' : '  '}{l.text}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {onOpenLogs && (
              <div style={{ marginTop: 8 }}>
                <button data-testid="preset-open-logs" onClick={onOpenLogs} style={{
                  background: 'transparent', border: `1px solid ${colors.border}`, color: colors.primary,
                  borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 12,
                  display: 'flex', alignItems: 'center', gap: 6,
                }}>
                  <FileText size={13} /> 打开日志管理…
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
