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
  ChevronRight, ChevronDown, Eye, EyeOff,
} from 'lucide-react';
import type { FtpFileEntry, FtpProgressEvent } from '../types';
import { useTransferStore } from '../store/transferStore';
import { useSessionStatusStore } from '../store/sessionStatusStore';
import { describeFtpError } from './connectionErrorModel';
import { ConfirmDialog, PromptDialog } from './ui';

interface FtpPageProps {
  // Optional: a saved FTP connection to prefill when opened from the sidebar.
  prefill?: { id?: string; name?: string; host?: string; port?: string; username?: string; password?: string; hasPassword?: boolean; passwordUnavailable?: boolean } | null;
  /** 由 App 传入的稳定会话 id(多标签);缺省时内部生成 */
  connId?: string;
  /** 打开时自动连接(类似 SSH 标签) */
  autoConnect?: boolean;
}

interface TransferItem {
  id: string;
  op: 'upload' | 'download';
  file: string;
  done: boolean;
  error?: string;
  sent: number;
  total: number;
  /** 下载完成后本地文件完整路径(用于"打开所在文件夹") */
  localPath?: string;
  /** 下载完成后的实际文件名(同名时可能是 "name (1).ext") */
  localName?: string;
  /** 用户主动取消 */
  cancelled?: boolean;
  /** 取消请求已发出,等待后端收尾 */
  cancelling?: boolean;
}

const whiteTxt = (bg: string) => textColorForBg(bg);

// 每个 FTP 会话最后浏览到的目录。存在模块级(不在组件 state 里),
// 页面组件因任何原因重挂载/重连后,仍能回到用户离开时的路径。
const lastDirByConn = new Map<string, string>();

export const FtpPage: React.FC<FtpPageProps> = ({ prefill, connId: connIdProp, autoConnect }) => {
  const { theme } = useTheme();
  const colors = theme.colors;

  // ── Connection state ────────────────────────────────────────────────
  const [host, setHost] = useState(prefill?.host || '');
  const [port, setPort] = useState(prefill?.port || '21');
  const [username, setUsername] = useState(prefill?.username || '');
  const [password, setPassword] = useState(prefill?.password || '');
  const [passwordDirty, setPasswordDirty] = useState(false);
  const [savedConnId, setSavedConnId] = useState(prefill?.id || '');
  const [updatePasswordPrompt, setUpdatePasswordPrompt] = useState(false);
  const [updatePasswordError, setUpdatePasswordError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connId] = useState(() => connIdProp || 'ftp-' + Date.now().toString(36));
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');

  // ── Browse state ────────────────────────────────────────────────────
  const [cwd, setCwd] = useState('/');
  const [items, setItems] = useState<FtpFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<string[]>(['/']);
  // 当前路径输入框:可手动粘贴完整路径回车/跳转;点文件夹时跟随变化
  const [pathInput, setPathInput] = useState('/');
  const pathInputRef = useRef<HTMLInputElement>(null);
  const pathFocusedRef = useRef(false);

  // ── Transfer state ──────────────────────────────────────────────────
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [downloadDir, setDownloadDir] = useState('');
  const [showDownDir, setShowDownDir] = useState(false);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  // 远端同名文件冲突:弹窗提示,不发起覆盖上传
  const [uploadConflict, setUploadConflict] = useState<string | null>(null);
  // 连接名(保存到左侧连接列表)
  const [profileName, setProfileName] = useState(prefill?.name || '');
  const progressCbRef = useRef<(evt: FtpProgressEvent) => void | null>(null);

  // 默认下载目录 = workspace/ftp(未单独填写时)
  useEffect(() => {
    window.electronAPI?.workspaceGetConfig?.().then(r => {
      if (r && r.paths && r.paths.ftp && !downloadDir) setDownloadDir(r.paths.ftp);
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 保存/更新连接。未输入新密码时省略 password 字段，由主进程保留原密文，
  // 避免“保存其他字段却把已保存密码清空”。
  const persistConnection = async (passwordOverride?: string) => {
    if (!host.trim()) throw new Error('请先填写主机');
    const name = profileName.trim() || host.trim();
    const savedId = savedConnId || prefill?.id || ('ftp-' + Date.now().toString(36));
    const pw = passwordOverride !== undefined ? passwordOverride : password;
    const payload: Record<string, unknown> = {
      id: savedId, name, type: 'ftp',
      host: host.trim(), port: String(port || '21'), username,
    };
    if (pw) payload.password = pw;
    await window.electronAPI?.saveConnection(payload as any);
    setSavedConnId(savedId);
  };

  const saveAsConnection = async () => {
    if (!host.trim()) { setError('请先填写主机再保存'); return; }
    try {
      await persistConnection();
      setPasswordDirty(false);
      setSavedMsg('已保存到左侧连接列表,可点击打开多个 FTP');
      setTimeout(() => setSavedMsg(''), 3500);
      setError('');
    } catch (e: any) {
      setError('保存失败: ' + (e?.message || ''));
    }
  };

  // Prefill sync (when opened from a saved connection)
  useEffect(() => {
    if (prefill) {
      if (prefill.name) setProfileName(prev => prev || prefill.name || '');
      if (prefill.host) setHost(prefill.host);
      if (prefill.port) setPort(prefill.port);
      if (prefill.username) setUsername(prefill.username);
      if (prefill.password) { setPassword(prefill.password); setPasswordDirty(false); }
    }
  }, [prefill]);

  // Subscribe to progress events for this session.
  useEffect(() => {
    if (!window.electronAPI?.onFtpProgress) return;
    progressCbRef.current = (evt: FtpProgressEvent) => {
      setTransfers(prev => prev.map(t => {
        // 优先按任务 id 匹配:同一个文件可以同时下载多次,各自独立进度
        const match = evt.id ? t.id === evt.id : (t.file === evt.file && t.op === evt.op);
        return match && !t.done ? { ...t, sent: evt.sent, total: evt.total } : t;
      }));
    };
    window.electronAPI.onFtpProgress(connId, (evt) => progressCbRef.current?.(evt));
    return () => {
      // 组件卸载 = 该 FTP 标签被关闭(切页走 keep-alive,不会卸载),此时才断开
      if (window.electronAPI?.ftpDisconnect) window.electronAPI.ftpDisconnect(connId);
      useTransferStore.getState().clear(connId);
      useSessionStatusStore.getState().clearStatus(connId);
    };
  }, [connId]);

  // 进行中的传输同步到全局状态栏(页面被切走/隐藏时也能看到进度)
  const syncTransfers = useTransferStore(s => s.sync);
  useEffect(() => {
    syncTransfers(connId, transfers.filter(t => !t.done).map(t => ({
      connId, id: t.id, file: t.file, op: t.op, sent: t.sent, total: t.total,
    })));
  }, [connId, transfers, syncTransfers]);

  // ── Connect ─────────────────────────────────────────────────────────
  const handleConnect = useCallback(async () => {
    if (!host.trim()) { setError('主机地址不能为空'); return; }
    setConnecting(true);
    setError('');
    const enteredPassword = password;
    const shouldAskUpdate = !!enteredPassword && passwordDirty && !!(savedConnId || prefill?.id);
    useSessionStatusStore.getState().setStatus(connId, { state: 'connecting' });
    try {
      const res = await window.electronAPI.ftpConnect({ connId, host: host.trim(), port: port || '21', username, password, connectionId: savedConnId || prefill?.id });
      if (res.ok) {
        setConnected(true);
        useSessionStatusStore.getState().setStatus(connId, { state: 'connected' });
        if (shouldAskUpdate) {
          setUpdatePasswordError('');
          setUpdatePasswordPrompt(true);
        }
        // 重连/重挂载后回到该会话最后浏览的目录(登录目录 → 历史路径)
        const loginDir = res.cwd || '/';
        const last = lastDirByConn.get(connId);
        const startDir = last && last !== loginDir ? last : loginDir;
        setHistory(startDir === loginDir ? [loginDir] : [loginDir, startDir]);
        await refreshDir(startDir);
      } else {
        const rawError = res.error || '连接失败';
        const display = describeFtpError(rawError, host.trim(), port || '21');
        setError(rawError);
        useSessionStatusStore.getState().setStatus(connId, {
          state: 'error', error: display.message, detail: display.detail,
        });
      }
    } catch (e: any) {
      const rawError = e?.message || e || '连接失败';
      const display = describeFtpError(rawError, host.trim(), port || '21');
      setError(String(rawError));
      useSessionStatusStore.getState().setStatus(connId, {
        state: 'error', error: display.message, detail: display.detail,
      });
    } finally {
      setConnecting(false);
    }
  }, [connId, host, port, username, password, passwordDirty, savedConnId, prefill?.id]);

  // 从侧栏打开时自动连接(类似 SSH 标签)
  useEffect(() => {
    if (autoConnect && prefill?.host && !connected) {
      handleConnect();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // 仅挂载时一次

  const handleDisconnect = useCallback(async () => {
    try { await window.electronAPI.ftpDisconnect(connId); } catch (e) { /* ignore */ }
    useSessionStatusStore.getState().setStatus(connId, { state: 'closed' });
    setConnected(false);
    setItems([]);
    setCwd('/');
    setPathInput('/');
    setHistory(['/']);
  }, [connId]);

  // ── Browse ──────────────────────────────────────────────────────────
  // 列出目录:成功时用服务器返回的 PWD 回填 cwd 与地址栏(服务器可能规范化
  // 相对路径/重复斜杠/大小写);失败时地址栏回到真实当前目录,不显示假路径。
  const refreshDir = useCallback(async (dir: string): Promise<string | null> => {
    setLoading(true);
    setError('');
    try {
      const res = await window.electronAPI.ftpList(connId, dir);
      if (res.ok) {
        setItems(res.items || []);
        const actual = res.cwd || dir || '/';
        setCwd(actual);
        setPathInput(actual);
        lastDirByConn.set(connId, actual);
        return actual;
      }
      setError(res.error || '列出目录失败');
      setPathInput(cwd);
      return null;
    } catch (e: any) {
      setError(e.message || '列出目录失败');
      setPathInput(cwd);
      return null;
    } finally {
      setLoading(false);
    }
  }, [connId, cwd]);

  const navigateTo = useCallback(async (dir: string) => {
    const actual = await refreshDir(dir);
    // 只在成功后记录历史,并记录服务器确认的绝对路径(而不是输入的原串)
    if (actual) setHistory(prev => (prev[prev.length - 1] === actual ? prev : [...prev, actual]));
    return actual;
  }, [refreshDir]);

  // 当前所在路径与输入框同步(输入框未聚焦时跟随;点击文件夹后跟着变)
  useEffect(() => {
    if (!pathFocusedRef.current) setPathInput(cwd);
  }, [cwd]);

  // 规范化粘贴进来的远程路径:去首尾引号、反斜杠转 /、去 ftp://host 前缀、
  // 合并重复斜杠、去掉末尾斜杠(根目录除外)。
  const normalizeRemotePath = (raw: string) => {
    let t = (raw || '').trim().replace(/^["'`]+|["'`]+$/g, '');
    if (!t) return '';
    t = t.replace(/\\/g, '/');
    const url = t.match(/^ftp:\/\/[^/]+(\/.*)?$/i);
    if (url) t = url[1] || '/';
    t = t.replace(/\/{2,}/g, '/');
    if (t.length > 1) t = t.replace(/\/+$/, '');
    return t;
  };

  // 跳转到输入/粘贴的完整路径。
  // 注意从 ref 读当前值:点"跳转"按钮会先让输入框 blur,若读 state 会被
  // blur 里的回填覆盖,表现为"粘贴路径后点跳转没反应"。
  const jumpToPath = useCallback(async () => {
    if (!connected) return;
    const raw = pathInputRef.current ? pathInputRef.current.value : pathInput;
    const t = normalizeRemotePath(raw);
    if (!t) { setPathInput(cwd); return; }
    setPathInput(t);
    const actual = await navigateTo(t);
    if (actual) setPathInput(actual);
  }, [pathInput, connected, navigateTo, cwd]);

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

  const createDir = useCallback(async (name: string) => {
    const target = (cwd === '/' ? '' : cwd) + '/' + name;
    const res = await window.electronAPI.ftpMkdir(connId, target);
    if (!res.ok) setError(res.error || '创建目录失败');
    await refreshDir(cwd);
  }, [connId, cwd, refreshDir]);

  const makeDir = useCallback(() => setMkdirOpen(true), []);

  // ── Transfers ───────────────────────────────────────────────────────
  const onPickFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      // 当前目录已有同名文件:直接弹窗,不再发起上传(避免 STOR 覆盖/挂起)
      if (items.some(i => i.type === 'file' && i.name === file.name)) {
        setUploadConflict(file.name);
        continue;
      }
      const item: TransferItem = { id: 'up-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), op: 'upload', file: file.name, done: false, sent: 0, total: file.size };
      setTransfers(prev => [...prev, item]);
      if (window.electronAPI?.ftpUpload) {
        const filePath = (file as any).path || file.name;
        window.electronAPI.ftpUpload(connId, filePath, cwd)
          .then(res => {
            // 后端兜底:列表可能过期,服务器侧仍可能已有同名文件
            if (!res.ok && (res.code === 'EEXIST' || /同名文件/.test(res.error || ''))) {
              setTransfers(prev => prev.filter(t => t.id !== item.id));
              setUploadConflict(file.name);
              return;
            }
            setTransfers(prev => prev.map(t => t.id === item.id ? { ...t, done: true, error: res.ok ? '' : (res.error || '上传失败') } : t));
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
  }, [connId, cwd, refreshDir, items]);

  const downloadFile = useCallback(async (entry: FtpFileEntry) => {
    if (entry.type === 'dir') { await navigateTo((cwd === '/' ? '' : cwd) + '/' + entry.name); return; }
    setError('');
    let localDir = downloadDir;
    if (!localDir) {
      // 原生目录选择器(跨平台);不再用带 Windows 路径的 prompt
      const chosen = await window.electronAPI?.dialogOpenDirectory?.();
      if (!chosen) return;
      localDir = chosen;
      setDownloadDir(localDir);
    }
    const target = (cwd === '/' ? '' : cwd) + '/' + entry.name;
    const item: TransferItem = { id: 'dl-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), op: 'download', file: entry.name, done: false, sent: 0, total: entry.size };
    setTransfers(prev => [...prev, item]);
    try {
      // 传 transferId:同名文件可重复下载,进度/取消都按任务 id 精确匹配
      const res = await window.electronAPI.ftpDownload(connId, target, localDir, entry.size, item.id);
      setTransfers(prev => prev.map(t => t.id === item.id ? {
        ...t,
        done: true,
        cancelled: !!res.cancelled,
        cancelling: false,
        sent: res.ok ? (res.received || entry.size || 1) : 0,
        localPath: res.ok ? res.localPath : undefined,
        localName: res.ok ? res.file : undefined,
        error: res.ok || res.cancelled ? '' : (res.error || '下载失败'),
      } : t));
      if (!res.ok && !res.cancelled) setError(res.error || '下载失败');
    } catch (e: any) {
      setTransfers(prev => prev.map(t => t.id === item.id ? { ...t, done: true, cancelling: false, error: e.message || '下载失败' } : t));
    }
  }, [connId, cwd, downloadDir, navigateTo]);

  // 取消一个正在下载的任务(后端会关闭该下载自己的连接并清理 .part)
  const cancelTransfer = useCallback(async (id: string) => {
    setTransfers(prev => prev.map(t => (t.id === id ? { ...t, cancelling: true } : t)));
    try { await window.electronAPI.ftpCancel?.(id, connId); } catch (e) { /* ignore */ }
  }, [connId]);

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
    flex: 1, padding: '6px 8px', background: 'var(--input, #121418)', border: '1px solid var(--input-border, #2A2F39)', borderRadius: 'var(--radius-sm, 6px)',
    color: 'var(--text, #ECEDEF)', fontSize: 12, minWidth: 0,
  };
  const btnStyle: React.CSSProperties = {
    padding: '6px 12px', background: 'var(--surface, #17191E)', color: 'var(--text, #ECEDEF)',
    border: '1px solid var(--border, #262A33)', borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer', fontSize: 12,
  };
  const fieldLabel: React.CSSProperties = { fontSize: 11, color: colors.textSecondary, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 5 };
  const errorDisplay = error ? describeFtpError(error, host.trim(), port || '21') : null;
  const showErrorDetail = !!errorDisplay && !!errorDisplay.detail && errorDisplay.detail !== errorDisplay.message;

  return (
    <div data-testid="ftp-page" className="page-shell" style={{ display: 'flex', height: '100%', width: '100%', minWidth: 0, background: 'var(--bg, #0E0F12)', color: 'var(--text, #ECEDEF)', flexDirection: 'column' }}>
      {/* ── Connection bar ── */}
      <div className="page-toolbar" style={{ padding: '10px 16px', borderBottom: '1px solid var(--border, #262A33)', background: 'var(--bg-secondary, #131418)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Globe size={14} style={{ color: colors.primary, flexShrink: 0 }} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 120 }}>
          <span style={fieldLabel}><Globe size={10} /> 主机</span>
          <input type="text" data-testid="ftp-host" value={host} onChange={e => setHost(e.target.value)} placeholder="192.0.2.100" style={inputStyle} disabled={connected} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 64 }}>
          <span style={fieldLabel}>端口</span>
          <input type="text" data-testid="ftp-port" value={port} onChange={e => setPort(e.target.value.replace(/\D/g, ''))} placeholder="21" style={inputStyle} disabled={connected} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 120 }}>
          <span style={fieldLabel}><User size={10} /> 用户</span>
          <input type="text" data-testid="ftp-user" value={username} onChange={e => setUsername(e.target.value)} placeholder="anonymous" style={inputStyle} disabled={connected} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 140 }}>
          <span style={fieldLabel}><Lock size={10} /> 密码</span>
          <div style={{ position: 'relative', display: 'flex' }}>
            <input
              data-testid="ftp-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={e => { setPassword(e.target.value); setPasswordDirty(true); setUpdatePasswordError(''); }}
              placeholder={prefill?.passwordUnavailable ? '密码已失效，请输入新密码' : '••••••'}
              style={{ ...inputStyle, paddingRight: 26 }}
              disabled={connected}
            />
            <button
              type="button"
              data-testid="ftp-toggle-password"
              onClick={() => setShowPassword(v => !v)}
              title={showPassword ? '隐藏密码' : '显示密码'}
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
              style={{
                position: 'absolute', right: 3, top: '50%', transform: 'translateY(-50%)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                width: 20, height: 20, padding: 0, border: 'none', borderRadius: 3,
                background: 'transparent', color: colors.textTertiary, cursor: 'pointer',
              }}
            >
              {showPassword ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 110 }}>
          <span style={fieldLabel}><KeyRound size={10} /> 配置名(可选)</span>
          <div style={{ display: 'flex', gap: 4 }}>
            <input type="text" data-testid="ftp-profile-name" value={profileName} onChange={e => setProfileName(e.target.value)} placeholder="如:电视板" style={{ ...inputStyle, flex: 1 }} disabled={connected} />
            <button data-testid="ftp-save-connection" onClick={saveAsConnection} title="保存到左侧连接列表(同 SSH 一样可多开)" style={{ ...btnStyle, padding: '4px 8px' }}><Plus size={12} /></button>
          </div>
          {savedMsg && <div style={{ fontSize: 10, color: colors.success }}>{savedMsg}</div>}
        </div>
        {!connected ? (
          <button
            data-testid="ftp-connect"
            onClick={handleConnect}
            disabled={connecting || !host.trim()}
            style={{ padding: '6px 16px', background: colors.success, color: whiteTxt(colors.success), border: 'none', borderRadius: 4, cursor: connecting || !host.trim() ? 'not-allowed' : 'pointer', fontSize: 12, alignSelf: 'flex-end' }}
          >
            {connecting ? <><Loader size={12} style={{ animation: 'spin 1s linear infinite', verticalAlign: 'middle' }} /> 连接中...</> : '连接'}
          </button>
        ) : (
          <button
            data-testid="ftp-disconnect"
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
      {errorDisplay && (
        <div data-testid="ftp-error" role="alert" style={{ padding: '6px 12px', background: colors.bgTertiary, borderBottom: `1px solid ${colors.error}`, fontSize: 11, color: colors.error, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <X size={12} style={{ cursor: 'pointer', flexShrink: 0 }} onClick={() => setError('')} />
          <span data-testid="ftp-error-message" style={{ flex: '1 1 auto', minWidth: 0 }}>{errorDisplay.message}</span>
          {showErrorDetail && (
            <details data-testid="ftp-error-detail" style={{ flexShrink: 0 }}>
              <summary style={{ cursor: 'pointer', fontSize: 10.5, color: colors.textSecondary }}>详情</summary>
              <code style={{ display: 'block', marginTop: 4, fontSize: 10, color: colors.textTertiary, wordBreak: 'break-all' }}>{errorDisplay.detail}</code>
            </details>
          )}
        </div>
      )}

      {/* ── Main split ── */}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {/* ── Left: file browser ── */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, borderRight: `1px solid ${colors.border}` }}>
          {/* Toolbar */}
          <div style={{ padding: '8px 12px', background: colors.bgSecondary, borderBottom: `1px solid ${colors.border}`, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button data-testid="ftp-back" onClick={goBack} disabled={history.length <= 1} style={btnStyle} title="后退"><ArrowLeft size={14} /></button>
            <button data-testid="ftp-up" onClick={goUp} disabled={!cwd || cwd === '/'} style={btnStyle} title="上层"><HardDrive size={14} /></button>
            <button data-testid="ftp-refresh" onClick={() => refreshDir(cwd)} disabled={loading} style={btnStyle} title="刷新">
              <RefreshCw size={13} style={loading ? { animation: 'spin 1s linear infinite', verticalAlign: 'middle' } : { verticalAlign: 'middle' }} />
            </button>
            <button data-testid="ftp-mkdir" onClick={makeDir} disabled={!connected} style={btnStyle} title="新建目录"><Plus size={14} /></button>
            <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                ref={pathInputRef}
                data-no-file-drop="1"
                data-testid="ftp-path-input"
                value={pathInput}
                onChange={e => setPathInput(e.target.value)}
                onFocus={() => { pathFocusedRef.current = true; }}
                onBlur={() => { pathFocusedRef.current = false; setPathInput(cwd); }}
                onKeyDown={e => {
                  if (e.key === 'Enter') { e.preventDefault(); jumpToPath(); }
                  else if (e.key === 'Escape') { setPathInput(cwd); pathInputRef.current?.blur(); }
                }}
                placeholder="当前路径,可粘贴完整路径后回车跳转"
                title="当前目录;输入或粘贴路径后回车直接跳转"
                style={{ flex: 1, minWidth: 0, padding: '4px 8px', fontSize: 12, background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 4, color: colors.text }}
              />
              {/* mousedown preventDefault:避免点按钮时输入框先 blur 把粘贴的路径回填掉 */}
              <button data-testid="ftp-jump" onMouseDown={e => e.preventDefault()} onClick={jumpToPath} disabled={!connected} style={{ ...btnStyle, padding: '4px 10px', fontSize: 11, whiteSpace: 'nowrap', flexShrink: 0, minWidth: 44 }} title="跳转到输入的路径">跳转</button>
            </span>
            <button
              data-testid="ftp-upload"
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
                  data-testid={`ftp-item-${item.name}`}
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
          {/* 下载目录(可用"选择目录"拾取,或直接输入绝对路径;留空则下载时弹出输入) */}
          <div style={{ padding: '8px 12px', borderBottom: `1px solid ${colors.border}`, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 11, color: colors.textSecondary, flexShrink: 0 }}>下载到:</span>
            <input
              data-testid="ftp-download-dir"
              value={downloadDir}
              onChange={e => setDownloadDir(e.target.value)}
              placeholder="C:\seelelink-downloads"
              style={{ ...inputStyle, fontSize: 11, padding: '4px 6px' }}
            />
            <button data-testid="ftp-download-dir-choose" title="选择目录" onClick={async () => { const dir = await window.electronAPI?.dialogOpenDirectory?.(); if (dir) setDownloadDir(dir); }} style={{ ...btnStyle, padding: '3px 8px' }}><Folder size={12} /></button>
            {downloadDir && <button data-testid="ftp-download-dir-clear" title="清除" onClick={() => setDownloadDir('')} style={{ ...btnStyle, padding: '3px 8px' }}><X size={12} /></button>}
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
                    {t.op === 'upload' ? <Upload size={12} style={{ color: colors.primary }} /> : <Download size={12} style={{ color: t.cancelled ? colors.textTertiary : colors.success }} />}
                    <span
                      style={{ flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: t.cancelled ? colors.textTertiary : colors.text }}
                      title={t.localPath || t.file}
                    >{t.localName || t.file}</span>
                    {t.done && !t.error && !t.cancelled && t.op === 'download' && t.localPath && (
                      <FolderOpen size={12} style={{ color: colors.primary, cursor: 'pointer' }} aria-label="在文件管理器中显示所在文件夹"
                        onClick={() => { window.electronAPI?.showItemInFolder?.(t.localPath || ''); }} />
                    )}
                    {/* 下载中可随时取消:关闭该下载连接并清理 .part 半截文件 */}
                    {!t.done && t.op === 'download' && (
                      <button
                        type="button"
                        data-testid={`ftp-cancel-${t.id}`}
                        title={t.cancelling ? '正在取消…' : '取消下载'}
                        aria-label="取消下载"
                        disabled={!!t.cancelling}
                        onClick={() => cancelTransfer(t.id)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          width: 20, height: 20, padding: 0, border: 'none', borderRadius: 3,
                          background: 'transparent', color: t.cancelling ? colors.textTertiary : colors.error,
                          cursor: t.cancelling ? 'wait' : 'pointer', flexShrink: 0,
                        }}
                      ><X size={13} /></button>
                    )}
                    {t.done && t.cancelled && (
                      <>
                        <span style={{ fontSize: 10, color: colors.textTertiary, flexShrink: 0 }}>已取消</span>
                        <Trash2 data-testid={`ftp-remove-${t.id}`} size={12} style={{ color: colors.textTertiary, cursor: 'pointer' }} onClick={() => removeTransfer(t.id)} />
                      </>
                    )}
                    {t.done && !t.cancelled && t.error && (
                      <Trash2 data-testid={`ftp-remove-${t.id}`} size={12} style={{ color: colors.error, cursor: 'pointer' }} onClick={() => removeTransfer(t.id)} />
                    )}
                    {t.done && !t.cancelled && !t.error && (
                      <>
                        <Check size={12} style={{ color: colors.success }} />
                        <X data-testid={`ftp-remove-${t.id}`} size={12} style={{ color: colors.textTertiary, cursor: 'pointer' }} aria-label="从列表移除" onClick={() => removeTransfer(t.id)} />
                      </>
                    )}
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

      {mkdirOpen && (
        <PromptDialog
          open
          title="新建目录"
          label="目录名称"
          placeholder="目录名"
          submitLabel="创建"
          cancelLabel="取消"
          onCancel={() => setMkdirOpen(false)}
          onSubmit={(name) => {
            setMkdirOpen(false);
            createDir(name);
          }}
        />
      )}
      {uploadConflict && (
        <ConfirmDialog
          open
          title="无法上传"
          message={`远端当前目录已存在同名文件「${uploadConflict}」。为避免覆盖，本次上传已取消。`}
          confirmLabel="知道了"
          cancelLabel="关闭"
          onConfirm={() => setUploadConflict(null)}
          onCancel={() => setUploadConflict(null)}
        />
      )}
      {updatePasswordPrompt && (
        <ConfirmDialog
          open
          title="是否更新保存的密码？"
          message={`连接成功。是否将本次输入的新密码更新保存到连接「${profileName.trim() || prefill?.name || host.trim()}」？`}
          confirmLabel="更新保存的密码"
          cancelLabel="暂不更新"
          onCancel={() => { setUpdatePasswordPrompt(false); setUpdatePasswordError(''); }}
          onConfirm={async () => {
            try {
              await persistConnection(password);
              setPasswordDirty(false);
              setSavedMsg('已更新保存的密码');
              setTimeout(() => setSavedMsg(''), 3500);
              setUpdatePasswordPrompt(false);
              setUpdatePasswordError('');
            } catch (e: any) {
              setUpdatePasswordError('更新保存的密码失败: ' + (e?.message || ''));
              throw e;
            }
          }}
        >
          <div data-testid="ftp-update-password-prompt" style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.6, marginBottom: 12 }}>
            确认后才会更新已保存的密码；选择「暂不更新」将保留原保存密码，本次连接不受影响。
            {updatePasswordError && (
              <div data-testid="ftp-update-password-error" style={{ color: colors.error, marginTop: 6 }}>{updatePasswordError}</div>
            )}
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
};

export default FtpPage;
