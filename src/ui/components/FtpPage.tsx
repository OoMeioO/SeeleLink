/**
 * FtpPage - FTP file transfer page
 *
 * Browse remote directories, upload local files (e.g. APK / firmware / logs
 * to a TV), download remote files, and manage transfers with progress.
 *
 * Backend: electron/ftp-ipc.cjs (zero-dependency FTP client).
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useTheme, textColorForBg } from '../themes';
import {
  RefreshCw, Upload, Download, Folder, FolderOpen, File, ArrowLeft, Home,
  Plus, Trash2, Loader, Globe, Lock, User, KeyRound, X, Check, HardDrive,
  ChevronRight, ChevronDown,
} from 'lucide-react';
import type { FtpFileEntry, FtpProgressEvent } from '../types';

interface FtpPageProps {
  // Optional: a saved FTP connection to prefill when opened from the sidebar.
  prefill?: { host?: string; port?: string; username?: string; password?: string } | null;
}

interface TransferItem {
  id: string;
  op: 'upload' | 'download';
  file: string;
  done: boolean;
  error?: string;
  sent: number;
  total: number;
}

const whiteTxt = (bg: string) => textColorForBg(bg);

export const FtpPage: React.FC<FtpPageProps> = ({ prefill }) => {
  const { theme } = useTheme();
  const colors = theme.colors;

  // ── Connection state ────────────────────────────────────────────────
  const [host, setHost] = useState(prefill?.host || '');
  const [port, setPort] = useState(prefill?.port || '21');
  const [username, setUsername] = useState(prefill?.username || '');
  const [password, setPassword] = useState(prefill?.password || '');
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connId] = useState(() => 'ftp-' + Date.now().toString(36));
  const [error, setError] = useState('');

  // ── Browse state ────────────────────────────────────────────────────
  const [cwd, setCwd] = useState('/');
  const [items, setItems] = useState<FtpFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<string[]>(['/']);

  // ── Transfer state ──────────────────────────────────────────────────
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [downloadDir, setDownloadDir] = useState('');
  const [showDownDir, setShowDownDir] = useState(false);
  const progressCbRef = useRef<(evt: FtpProgressEvent) => void | null>(null);

  // Prefill sync (when opened from a saved connection)
  useEffect(() => {
    if (prefill) {
      if (prefill.host) setHost(prefill.host);
      if (prefill.port) setPort(prefill.port);
      if (prefill.username) setUsername(prefill.username);
      if (prefill.password) setPassword(prefill.password);
    }
  }, [prefill]);

  // Subscribe to progress events for this session.
  useEffect(() => {
    if (!window.electronAPI?.onFtpProgress) return;
    progressCbRef.current = (evt: FtpProgressEvent) => {
      setTransfers(prev => prev.map(t =>
        t.file === evt.file && t.op === evt.op && !t.done
          ? { ...t, sent: evt.sent, total: evt.total }
          : t
      ));
    };
    window.electronAPI.onFtpProgress(connId, (evt) => progressCbRef.current?.(evt));
    return () => { if (window.electronAPI?.ftpDisconnect) window.electronAPI.ftpDisconnect(connId); };
  }, [connId]);

  // ── Connect ─────────────────────────────────────────────────────────
  const handleConnect = useCallback(async () => {
    if (!host.trim()) { setError('主机地址不能为空'); return; }
    setConnecting(true);
    setError('');
    try {
      const res = await window.electronAPI.ftpConnect({ connId, host: host.trim(), port: port || '21', username, password });
      if (res.ok) {
        setConnected(true);
        await refreshDir('/');
      } else {
        setError(res.error || '连接失败');
      }
    } catch (e: any) {
      setError(e.message || '连接失败');
    } finally {
      setConnecting(false);
    }
  }, [connId, host, port, username, password]);

  const handleDisconnect = useCallback(async () => {
    try { await window.electronAPI.ftpDisconnect(connId); } catch (e) { /* ignore */ }
    setConnected(false);
    setItems([]);
    setCwd('/');
    setHistory(['/']);
  }, [connId]);

  // ── Browse ──────────────────────────────────────────────────────────
  const refreshDir = useCallback(async (dir: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await window.electronAPI.ftpList(connId, dir);
      if (res.ok) {
        setItems(res.items || []);
        if (res.cwd) setCwd(res.cwd);
      } else {
        setError(res.error || '列出目录失败');
      }
    } catch (e: any) {
      setError(e.message || '列出目录失败');
    } finally {
      setLoading(false);
    }
  }, [connId]);

  const navigateTo = useCallback(async (dir: string) => {
    setHistory(prev => [...prev, dir]);
    await refreshDir(dir);
  }, [refreshDir]);

  const goBack = useCallback(async () => {
    if (history.length <= 1) return;
    const next = history.slice(0, -1);
    setHistory(next);
    await refreshDir(next[next.length - 1] || '/');
  }, [history, refreshDir]);

  const goUp = useCallback(async () => {
    if (!cwd || cwd === '/') return;
    const parent = cwd.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/';
    await navigateTo(parent);
  }, [cwd, navigateTo]);

  const makeDir = useCallback(async () => {
    const name = window.prompt('新建目录名称:');
    if (!name || !name.trim()) return;
    const target = (cwd === '/' ? '' : cwd) + '/' + name.trim();
    const res = await window.electronAPI.ftpMkdir(connId, target);
    if (!res.ok) setError(res.error || '创建目录失败');
    await refreshDir(cwd);
  }, [connId, cwd, refreshDir]);

  const deleteEntry = useCallback(async (entry: FtpFileEntry) => {
    const target = (cwd === '/' ? '' : cwd) + '/' + entry.name;
    if (!window.confirm('删除 ' + entry.name + ' ?')) return;
    const res = await window.electronAPI.ftpDelete(connId, target);
    if (!res.ok) setError(res.error || '删除失败');
    await refreshDir(cwd);
  }, [connId, cwd, refreshDir]);

  // ── Transfers ───────────────────────────────────────────────────────
  const onPickFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      const item: TransferItem = { id: 'up-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), op: 'upload', file: file.name, done: false, sent: 0, total: file.size };
      setTransfers(prev => [...prev, item]);
      if (window.electronAPI?.ftpUpload) {
        const filePath = (file as any).path || file.name;
        window.electronAPI.ftpUpload(connId, filePath, cwd)
          .then(res => {
            setTransfers(prev => prev.map(t => t.id === item.id ? { ...t, done: !res.ok, error: res.ok ? '' : (res.error || '上传失败') } : t));
            if (res.ok) refreshDir(cwd);
            else setError(res.error || '上传失败');
          })
          .catch((e) => {
            setTransfers(prev => prev.map(t => t.id === item.id ? { ...t, done: true, error: e.message || '上传失败' } : t));
          });
      } else {
        setTransfers(prev => prev.map(t => t.id === item.id ? { ...t, done: true, error: '上传不可用' } : t));
      }
    }
  }, [connId, cwd, refreshDir]);

  const downloadFile = useCallback(async (entry: FtpFileEntry) => {
    if (entry.type === 'dir') { await navigateTo((cwd === '/' ? '' : cwd) + '/' + entry.name); return; }
    setError('');
    let localDir = downloadDir;
    if (!localDir) {
      // Ask for a directory via dialog (renderer prompt fallback)
      const chosen = window.prompt('保存到本地目录 (绝对路径):', 'C:\\seelelink-downloads');
      if (!chosen || !chosen.trim()) return;
      localDir = chosen.trim();
      setDownloadDir(localDir);
    }
    const target = (cwd === '/' ? '' : cwd) + '/' + entry.name;
    const item: TransferItem = { id: 'dl-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), op: 'download', file: entry.name, done: false, sent: 0, total: entry.size };
    setTransfers(prev => [...prev, item]);
    try {
      const res = await window.electronAPI.ftpDownload(connId, target, localDir);
      setTransfers(prev => prev.map(t => t.id === item.id ? { ...t, done: !res.ok, sent: res.ok ? (entry.size || 1) : 0, error: res.ok ? '' : (res.error || '下载失败') } : t));
      if (!res.ok) setError(res.error || '下载失败');
    } catch (e: any) {
      setTransfers(prev => prev.map(t => t.id === item.id ? { ...t, done: true, error: e.message || '下载失败' } : t));
    }
  }, [connId, cwd, downloadDir, navigateTo]);

  const removeTransfer = useCallback((id: string) => {
    setTransfers(prev => prev.filter(t => t.id !== id));
  }, []);

  // Utility: format bytes
  const fmtSize = (n: number) => {
    if (!n) return '0 B';
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  };

  // ── Render ──────────────────────────────────────────────────────────
  const inputStyle: React.CSSProperties = {
    flex: 1, padding: '6px 8px', background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 4,
    color: colors.text, fontSize: 12, minWidth: 0,
  };
  const btnStyle: React.CSSProperties = {
    padding: '6px 12px', background: colors.bgTertiary, color: colors.text,
    border: `1px solid ${colors.border}`, borderRadius: 4, cursor: 'pointer', fontSize: 12,
  };
  const fieldLabel: React.CSSProperties = { fontSize: 11, color: colors.textSecondary, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 5 };

  return (
    <div style={{ display: 'flex', height: '100%', background: colors.bg, color: colors.text, flexDirection: 'column' }}>
      {/* ── Connection bar ── */}
      <div style={{ padding: '10px 16px', borderBottom: `1px solid ${colors.border}`, background: colors.bgSecondary, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Globe size={14} style={{ color: colors.primary, flexShrink: 0 }} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 120 }}>
          <span style={fieldLabel}><Globe size={10} /> 主机</span>
          <input type="text" value={host} onChange={e => setHost(e.target.value)} placeholder="192.168.1.100" style={inputStyle} disabled={connected} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 64 }}>
          <span style={fieldLabel}>端口</span>
          <input type="text" value={port} onChange={e => setPort(e.target.value.replace(/\D/g, ''))} placeholder="21" style={inputStyle} disabled={connected} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 120 }}>
          <span style={fieldLabel}><User size={10} /> 用户</span>
          <input type="text" value={username} onChange={e => setUsername(e.target.value)} placeholder="anonymous" style={inputStyle} disabled={connected} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 120 }}>
          <span style={fieldLabel}><Lock size={10} /> 密码</span>
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••" style={inputStyle} disabled={connected} />
        </div>
        {!connected ? (
          <button
            onClick={handleConnect}
            disabled={connecting || !host.trim()}
            style={{ padding: '6px 16px', background: colors.success, color: whiteTxt(colors.success), border: 'none', borderRadius: 4, cursor: connecting || !host.trim() ? 'not-allowed' : 'pointer', fontSize: 12, alignSelf: 'flex-end' }}
          >
            {connecting ? <><Loader size={12} style={{ animation: 'spin 1s linear infinite', verticalAlign: 'middle' }} /> 连接中...</> : '连接'}
          </button>
        ) : (
          <button
            onClick={handleDisconnect}
            style={{ padding: '6px 16px', background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.borderHover}`, borderRadius: 4, cursor: 'pointer', fontSize: 12, alignSelf: 'flex-end' }}
          >
            断开
          </button>
        )}
        {connected && (
          <span style={{ fontSize: 11, color: colors.success, display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 4 }}>
            <Check size={12} /> 已连接 {cwd}
          </span>
        )}
      </div>

      {/* ── Error bar ── */}
      {error && (
        <div style={{ padding: '6px 12px', background: colors.bgTertiary, borderBottom: `1px solid ${colors.error}`, fontSize: 11, color: colors.error, display: 'flex', alignItems: 'center', gap: 6 }}>
          <X size={12} style={{ cursor: 'pointer' }} onClick={() => setError('')} />{error}
        </div>
      )}

      {/* ── Main split ── */}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {/* ── Left: file browser ── */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, borderRight: `1px solid ${colors.border}` }}>
          {/* Toolbar */}
          <div style={{ padding: '8px 12px', background: colors.bgSecondary, borderBottom: `1px solid ${colors.border}`, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button onClick={goBack} disabled={history.length <= 1} style={btnStyle} title="后退"><ArrowLeft size={14} /></button>
            <button onClick={goUp} disabled={!cwd || cwd === '/'} style={btnStyle} title="上层"><HardDrive size={14} /></button>
            <button onClick={() => refreshDir(cwd)} disabled={loading} style={btnStyle} title="刷新">
              <RefreshCw size={13} style={loading ? { animation: 'spin 1s linear infinite', verticalAlign: 'middle' } : { verticalAlign: 'middle' }} />
            </button>
            <button onClick={makeDir} disabled={!connected} style={btnStyle} title="新建目录"><Plus size={14} /></button>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: colors.textSecondary }}>{cwd}</span>
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={!connected}
              style={{ padding: '6px 14px', background: colors.primary, color: whiteTxt(colors.primary), border: 'none', borderRadius: 4, cursor: connected ? 'pointer' : 'not-allowed', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <Upload size={13} /> 上传文件
            </button>
            <input ref={fileInputRef} type="file" multiple style={{ display: 'none' }} onChange={e => onPickFiles(e.target.files)} />
          </div>

          {/* File list */}
          <div style={{ flex: 1, overflow: 'auto', padding: 8 }}>
            {!connected ? (
              <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: colors.textTertiary }}>
                <Globe size={48} style={{ opacity: 0.3, marginBottom: 12 }} />
                <div style={{ fontSize: 13, color: colors.textSecondary }}>连接 FTP 服务器开始传输</div>
                <div style={{ fontSize: 11, marginTop: 4 }}>上传 APK / 固件 / 日志到设备</div>
              </div>
            ) : loading && items.length === 0 ? (
              <div style={{ textAlign: 'center', color: colors.textTertiary, padding: 32 }}><Loader size={18} style={{ animation: 'spin 1s linear infinite' }} /></div>
            ) : items.length === 0 ? (
              <div style={{ textAlign: 'center', color: colors.textTertiary, padding: 32, fontSize: 12 }}>目录为空</div>
            ) : (
              items.map(item => (
                <div
                  key={item.name}
                  onClick={() => item.type === 'dir' && navigateTo((cwd === '/' ? '' : cwd) + '/' + item.name)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 4, cursor: item.type === 'dir' ? 'pointer' : 'default',
                    borderBottom: `1px solid ${colors.border}`, background: 'transparent',
                  }}
                  onMouseEnter={e => { if (item.type === 'dir') e.currentTarget.style.backgroundColor = colors.bgHover; }}
                  onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; }}
                >
                  {item.type === 'dir'
                    ? <Folder size={16} style={{ color: colors.primary, flexShrink: 0 }} />
                    : (item.type === 'unknown' ? <File size={16} style={{ color: colors.textTertiary, flexShrink: 0 }} /> : <File size={16} style={{ color: colors.textSecondary, flexShrink: 0 }} />)}
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }} title={item.name}>{item.name}</span>
                  {item.type === 'file' && <span style={{ fontSize: 11, color: colors.textTertiary, flexShrink: 0 }}>{fmtSize(item.size)}</span>}
                  {item.type === 'file' && (
                    <button
                      title="下载"
                      onClick={(e) => { e.stopPropagation(); downloadFile(item); }}
                      disabled={!connected}
                      style={{ ...btnStyle, padding: '3px 8px', fontSize: 11 }}
                    ><Download size={12} /></button>
                  )}
                  <button
                    title="删除"
                    onClick={(e) => { e.stopPropagation(); deleteEntry(item); }}
                    disabled={!connected}
                    style={{ ...btnStyle, padding: '3px 8px', fontSize: 11 }}
                  ><Trash2 size={12} /></button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* ── Right: transfers ── */}
        <div style={{ width: 320, display: 'flex', flexDirection: 'column', background: colors.bgSecondary, minWidth: 0 }}>
          <div style={{ padding: '10px 12px', borderBottom: `1px solid ${colors.border}`, fontSize: 12, fontWeight: 600, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Upload size={13} style={{ verticalAlign: 'middle' }} /> 传输队列 ({transfers.length})
          </div>
          <div style={{ flex: 1, overflow: 'auto', padding: 10 }}>
            {transfers.length === 0 ? (
              <div style={{ textAlign: 'center', color: colors.textTertiary, padding: 24, fontSize: 12 }}>
                <HardDrive size={28} style={{ opacity: 0.3, marginBottom: 8 }} />
                <div>暂无传输任务</div>
              </div>
            ) : (
              transfers.map(t => (
                <div key={t.id} style={{ padding: '8px 10px', background: colors.surface, borderRadius: 4, marginBottom: 6, border: `1px solid ${colors.border}` }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {t.op === 'upload' ? <Upload size={12} style={{ color: colors.primary }} /> : <Download size={12} style={{ color: colors.success }} />}
                    <span style={{ flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={t.file}>{t.file}</span>
                    {t.done && (t.error ? <Trash2 size={12} style={{ color: colors.error, cursor: 'pointer' }} onClick={() => removeTransfer(t.id)} /> : <Check size={12} style={{ color: colors.success }} />)}
                    {!t.done && <Loader size={12} style={{ animation: 'spin 1s linear infinite', color: colors.textTertiary }} />}
                  </div>
                  {t.done && t.error && <div style={{ fontSize: 10, color: colors.error, marginTop: 3, wordBreak: 'break-all' }}>{t.error}</div>}
                  {!t.done && (
                    <div style={{ marginTop: 4 }}>
                      <div style={{ height: 3, background: colors.bgTertiary, borderRadius: 2, overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${t.total ? Math.min(100, Math.round((t.sent / t.total) * 100)) : 0}%`, background: t.op === 'upload' ? colors.primary : colors.success }} />
                      </div>
                      <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 3 }}>{fmtSize(t.sent)} / {t.total ? fmtSize(t.total) : '...'}</div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default FtpPage;