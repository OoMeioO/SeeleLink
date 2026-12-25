/**
 * connectionErrorModel.ts — localized, actionable connection errors for
 * SSH / WebSocket / Serial / FTP (M-1 / M-5).
 *
 * Raw backend / Node error text is preserved as `detail` so the UI can keep it
 * behind a 「详情」 disclosure while showing a human-readable Chinese summary.
 */

export type ConnectionErrorKind = 'ssh' | 'websocket' | 'serial' | 'ftp' | 'netserial' | string;

export interface ConnectionErrorDisplay {
  /** Chinese, actionable summary shown to the user. */
  message: string;
  /** Original raw error text (kept for the 详情 disclosure). */
  detail: string;
}

function rawText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw.trim();
  if (raw instanceof Error) return (raw.message || '').trim();
  const maybe = raw as { message?: unknown };
  if (maybe && typeof maybe.message === 'string') return maybe.message.trim();
  try { return String(raw).trim(); } catch { return ''; }
}

function hasChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

function endpointLabel(kind: ConnectionErrorKind, endpoint?: string): string {
  const ep = (endpoint || '').trim();
  if (ep) return ep;
  return kind === 'ftp' ? 'FTP 服务器' : kind === 'ssh' ? 'SSH 服务器' : kind === 'serial' ? '串口' : kind === 'websocket' ? 'WebSocket 服务' : '目标';
}

/** Map a raw connection error into a Chinese summary + raw detail. */
export function describeConnectionError(
  kind: ConnectionErrorKind,
  raw: unknown,
  endpoint?: string,
): ConnectionErrorDisplay {
  const detail = rawText(raw);
  const target = endpointLabel(kind, endpoint);
  const lower = detail.toLowerCase();

  if (!detail) {
    return { message: `无法连接 ${target}：未知错误，请重试。`, detail };
  }

  // Already localized (e.g. Chinese validation messages) — keep as-is.
  if (hasChinese(detail)) {
    return { message: detail, detail };
  }

  if (/econnrefused|connection refused|connect econnrefused/.test(lower)) {
    const service = kind === 'ftp' ? 'FTP 服务' : kind === 'ssh' ? 'SSH 服务' : kind === 'websocket' ? 'WebSocket 服务' : '目标服务';
    return {
      message: `无法连接 ${target}：连接被拒绝，请确认 ${service}已启动且端口正确。`,
      detail,
    };
  }
  if (/enotfound|getaddrinfo|eai_again|name or service not known|unknown host/.test(lower)) {
    return {
      message: `无法连接 ${target}：主机地址无法解析，请检查主机名或网络连接。`,
      detail,
    };
  }
  if (/etimedout|timed out|timeout/.test(lower)) {
    return {
      message: `无法连接 ${target}：连接超时，请检查网络、防火墙或目标服务状态。`,
      detail,
    };
  }
  if (/econnreset|socket hang up|connection reset/.test(lower)) {
    return {
      message: `无法连接 ${target}：连接被对方重置，请稍后重试。`,
      detail,
    };
  }
  if (/os keychain migration failed|password unavailable|cannot be decrypted on this machine|os keychain decryption failed|not stored in the os keychain/.test(lower)) {
    return {
      message: '无法读取已保存的密码：密码绑定原机器/用户或应用签名已变化，本机无法解密，请编辑该连接并重新输入密码，或直接在下方输入新密码重试。',
      detail,
    };
  }
  if (kind === 'ssh' && /authentication|auth failed|permission denied|all configured authentication methods failed/.test(lower)) {
    return {
      message: `SSH 登录失败（${target}）：用户名、密码或密钥认证未通过。`,
      detail,
    };
  }
  if (kind === 'websocket' && /invalid websocket url|protocol/.test(lower)) {
    return {
      message: 'WebSocket 地址无效：请使用以 ws:// 或 wss:// 开头的地址。',
      detail,
    };
  }
  if (/serial connection already exists|already connected|already in use|resource busy|ebusy/.test(lower)) {
    return {
      message: `无法打开 ${target}：该端口已被占用或已连接，请先断开其他会话。`,
      detail,
    };
  }
  if (/enoent|no such file|cannot open|not found|no port/.test(lower) && (kind === 'serial' || kind === 'ftp')) {
    return {
      message: kind === 'serial'
        ? `无法打开 ${target}：设备不存在或已断开，请检查串口连接与驱动。`
        : `无法连接 ${target}：目标地址或路径不存在。`,
      detail,
    };
  }
  if (kind === 'ftp' && /\b530\b/.test(detail)) {
    return { message: `FTP 登录失败（${target}）：用户名或密码不正确。`, detail };
  }
  if (kind === 'ftp' && /\b421\b/.test(detail)) {
    return { message: `FTP 服务 ${target} 暂时不可用或连接数已满，请稍后重试。`, detail };
  }
  if (kind === 'ftp' && /\b550\b/.test(detail)) {
    return { message: `FTP 操作失败（${target}）：路径不存在或没有权限。`, detail };
  }
  if (/max .*connections reached/.test(lower)) {
    return { message: '连接数已达上限，请先关闭其他会话后重试。', detail };
  }
  if (/connection ownership lost/.test(lower)) {
    return { message: '连接已失效，请重新连接。', detail };
  }

  return {
    message: `无法连接 ${target}：${detail}`,
    detail,
  };
}

/** Convenience wrapper used by FTP UI. */
export function describeFtpError(raw: unknown, host?: string, port?: string | number): ConnectionErrorDisplay {
  const hostPart = (host || '').trim();
  const portPart = port === undefined || port === null || port === '' ? '' : String(port);
  const endpoint = hostPart ? `${hostPart}${portPart ? ':' + portPart : ''}` : '';
  return describeConnectionError('ftp', raw, endpoint);
}
