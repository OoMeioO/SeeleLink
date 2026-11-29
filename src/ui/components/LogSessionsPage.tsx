/**
 * LogSessionsPage — the "log save scheme": managed log sessions on disk.
 *
 * Sessions live at ~/.seelelink/logs/<device>/<YYYYMMDD-HHMMSS>/ and each
 * session captures its own logcat output to seg-0001.log, rolling to a new
 * seg file when the current file passes the size cap. A global quota keeps
 * the whole logs dir bounded — when the total exceeds maxTotalMb, oldest
 * sessions are removed until under quota.
 *
 * This page: browse sessions by device, show per-session size, set the size
 * cap + quota, force cleanup, open a session folder, delete a session.
 */
import React, { useState, useCallback, useEffect } from 'react';
import { useTheme, textColorForBg } from '../themes';
import {
  FolderOpen, Trash2, RefreshCw, AlertTriangle, HardDrive, FileText,
  Save, Folder as FolderIcon, X,
} from 'lucide-react';
import type { LogSessionListResult, LogSessionEntry } from '../types';

const white = (bg: string) => textColorForBg(bg);
const MB = 1024 * 1024;

export const LogSessionsPage: React.FC = () => {
  const { theme } = useTheme();
  const colors = theme.colors;
  const fg = white(colors.bg);

  const [data, setData] = useState<LogSessionListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [maxFileMb, setMaxFileMb] = useState(50);
  const [maxTotalMb, setMaxTotalMb] = useState(500);
  const [logsRoot, setLogsRoot] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  const [deleting, setDeleting] = useState<LogSessionEntry | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await window.electronAPI.logSessionList();
      setData(r);
      if (r.config) {
        setMaxFileMb(r.config.maxFileMb);
        setMaxTotalMb(r.config.maxTotalMb);
        setLogsRoot(r.config.logsRoot);
      }
    } catch (e: any) {
      setNote('加载失败: ' + (e?.message || e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const saveConfig = async () => {
    setSaving(true);
    setNote('');
    try {
      const r = await window.electronAPI.logSessionConfig({
        logsRoot, maxFileMb, maxTotalMb,
      });
      if (r.ok) setNote('配置已保存');
      await load();
    } catch (e: any) {
      setNote('保存失败: ' + (e?.message || e));
    } finally {
      setSaving(false);
    }
  };

  const runCleanup = async () => {
    setNote('');
    try {
      const r = await window.electronAPI.logSessionCleanup();
      if (r.over && r.removed && r.removed.length) {
        setNote(`已清理 ${r.removed.length} 个会话,释放 ${r.removed.reduce((a, x) => a + x.sizeMb, 0).toFixed(1)}MB`);
      } else if (r.over) {
        setNote('配额仍超出(可能均为运行中会话),可手动删除');
      } else {
        setNote('当前未超配额,无需清理');
      }
      await load();
    } catch (e: any) {
      setNote('清理失败: ' + (e?.message || e));
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setNote('');
    try {
      const r = await window.electronAPI.logSessionDelete(deleting.device, deleting.session);
      setNote(r.ok ? `已删除 ${deleting.session}` : '删除失败: ' + (r.error || ''));
    } catch (e: any) {
      setNote('删除失败: ' + (e?.message || e));
    }
    setDeleting(null);
    await load();
  };

  const fmtSize = (mb: number) => (mb >= 1024 ? (mb / 1024).toFixed(2) + ' GB' : mb.toFixed(2) + ' MB');

  const total = data?.totalMb || 0;
  const quotaPct = maxTotalMb > 0 ? Math.min(100, (total / maxTotalMb) * 100) : 0;

  // Group sessions by device
  const byDev = new Map<string, LogSessionEntry[]>();
  for (const s of (data?.sessions || [])) {
    if (!byDev.has(s.device)) byDev.set(s.device, []);
    byDev.get(s.device)!.push(s);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0, boxSizing: 'border-box', padding: '14px 18px', color: fg, gap: 14, overflow: 'hidden' }}>
      {/* header: quota + config */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
        <HardDrive size={16} style={{ color: colors.primary }} />
        <span style={{ fontWeight: 600, fontSize: 14 }}>日志会话 ({data?.sessions.length || 0})</span>
        <span style={{ fontSize: 12, opacity: 0.6 }}>
          总计 <b style={{ color: quotaPct > 85 ? '#ff6b6b' : colors.primary }}>{fmtSize(total)}</b> / 配额 {fmtSize(maxTotalMb)}
        </span>
        <button onClick={runCleanup} style={{
          display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 8,
          background: 'transparent', border: `1px solid ${colors.border}`, color: colors.primary,
          cursor: 'pointer', fontSize: 12,
        }}>
          <AlertTriangle size={13} /> 清理超限…
        </button>
        <button onClick={load} style={{
          display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 8,
          background: 'transparent', border: `1px solid ${colors.border}`, color: fg,
          cursor: 'pointer', fontSize: 12, opacity: 0.8,
        }}>
          <RefreshCw size={13} className={loading ? 'spin' : ''} /> 刷新
        </button>
      </div>

      {/* config row */}
      <div style={{ display: 'flex', alignItems: 'end', gap: 12, flexWrap: 'wrap', flexShrink: 0 }}>
        <div>
          <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 3 }}>单文件滚动上限 (MB)</div>
          <input type="number" min={1} value={maxFileMb} onChange={(e) => setMaxFileMb(Math.max(1, Number(e.target.value) || 1))}
            style={{ width: 90, padding: '6px 8px', borderRadius: 8, background: colors.bg, color: fg, border: `1px solid ${colors.border}`, fontSize: 12 }} />
        </div>
        <div>
          <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 3 }}>总配额上限 (MB)</div>
          <input type="number" min={1} value={maxTotalMb} onChange={(e) => setMaxTotalMb(Math.max(1, Number(e.target.value) || 1))}
            style={{ width: 90, padding: '6px 8px', borderRadius: 8, background: colors.bg, color: fg, border: `1px solid ${colors.border}`, fontSize: 12 }} />
        </div>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 3 }}>日志根目录</div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input value={logsRoot} onChange={(e) => setLogsRoot(e.target.value)}
              style={{ flex: 1, padding: '6px 8px', borderRadius: 8, background: colors.bg, color: fg, border: `1px solid ${colors.border}`, fontSize: 12 }} />
            <button onClick={saveConfig} disabled={saving} style={{
              display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', borderRadius: 8,
              background: colors.primary, color: white(colors.primary), border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600,
              opacity: saving ? 0.6 : 1,
            }}>
              <Save size={13} /> {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      </div>

      {/* quota bar */}
      <div style={{ flexShrink: 0 }}>
        <div style={{ height: 6, borderRadius: 4, background: colors.border, overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${quotaPct}%`, background: quotaPct > 85 ? '#ff6b6b' : colors.primary, borderRadius: 4 }} />
        </div>
      </div>

      {/* sessions */}
      <div style={{ flex: 1, overflow: 'auto' }}>
        {!data || !data.sessions.length ? (
          <div style={{ opacity: 0.5, fontSize: 12, padding: '16px 4px' }}>
            还没有日志会话。连接 SSH / 串口 / Android 后会自动生成会话日志(见 Settings → Session Logs);
            也可用「操作预设 → 抓取日志」手动采集。
          </div>
        ) : (
          [...byDev.entries()].map(([dev, ses]) => (
            <div key={dev} style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4, opacity: 0.75 }}>
                {dev} <span style={{ opacity: 0.45, fontWeight: 400 }}>({ses.length} 会话)</span>
              </div>
              {ses.map((s) => (
                <div key={s.session} style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px',
                  border: `1px solid ${colors.border}`, borderRadius: 8, marginBottom: 4,
                  background: 'transparent',
                }}>
                  <FolderIcon size={14} style={{ opacity: 0.5 }} />
                  <span style={{ fontSize: 12, fontFamily: 'monospace', flex: 1 }}>{s.session}</span>
                  <span style={{ fontSize: 11, opacity: 0.6, fontFamily: 'monospace' }}>
                    {fmtSize(s.sizeMb)}
                  </span>
                  {s.sizeMb > 40 && (
                    <span style={{ fontSize: 10, color: '#ffb020' }}>大</span>
                  )}
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button onClick={async () => { await window.electronAPI.logSessionOpen(s.device, s.session); }} title="打开文件夹"
                      style={{ background: 'transparent', border: 'none', color: colors.primary, cursor: 'pointer', padding: 3 }}>
                      <FolderOpen size={14} />
                    </button>
                    <button onClick={() => setDeleting(s)} title="删除"
                      style={{ background: 'transparent', border: 'none', color: '#ff6b6b', cursor: 'pointer', padding: 3 }}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ))
        )}
      </div>

      {note && <div style={{ fontSize: 12, opacity: 0.8, padding: '6px 10px', border: `1px solid ${colors.border}`, borderRadius: 8 }}>{note}</div>}

      {/* delete confirmation */}
      {deleting && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50 }}>
          <div style={{ background: colors.bgSecondary || colors.bg, border: `1px solid ${colors.border}`, borderRadius: 12, padding: 20, width: 360, color: fg }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>删除日志会话</div>
            <div style={{ fontSize: 13, opacity: 0.8, marginBottom: 16 }}>
              确定删除 <b>{deleting.session}</b>（{fmtSize(deleting.sizeMb)}）吗？此操作不可恢复。
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setDeleting(null)} style={{
                padding: '6px 14px', borderRadius: 8, background: 'transparent', border: `1px solid ${colors.border}`, color: fg, cursor: 'pointer',
              }}>取消</button>
              <button onClick={confirmDelete} style={{
                padding: '6px 14px', borderRadius: 8, background: '#ff6b6b', border: 'none', color: '#fff', cursor: 'pointer', fontWeight: 600,
              }}>删除</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};