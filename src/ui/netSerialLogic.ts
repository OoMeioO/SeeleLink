/**
 * netSerialLogic.ts — Pure helpers for the Tailnet serial UI.
 *
 * Mirrors the backend tailnet target policy (electron/tailnet-policy.cjs) for
 * immediate, actionable form validation, and turns structured transport
 * errors into user-facing Chinese hints. No React, no Electron, no network:
 * everything here is unit-testable in the node vitest environment.
 *
 * Secrets: tokens are only ever passed through the `token` field of
 * serialConnect; error formatting strips Bearer/token patterns and explicit
 * secret values so a token can never reach the UI text or logs.
 */
import type {
  NetSerialConfig,
  NetSerialPeer,
  SerialConnectConfig,
  SerialConnectionState,
  SerialConnectionStatus,
  SerialTransportKind,
  TailnetDiscoverResult,
  TailnetPeerCandidate,
} from './types';

export type NetSerialTransport = 'tcp' | 'agent';

export const NET_SERIAL_BAUD_PRESETS = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600] as const;
export const DEFAULT_NET_SERIAL_BAUD = '115200';
export const NET_SERIAL_TRANSPORT_DEFAULT_PORTS: Record<NetSerialTransport, number> = {
  agent: 9400,
  tcp: 23,
};
export const NET_SERIAL_TRANSPORT_LABELS: Record<NetSerialTransport, string> = {
  agent: 'Device Agent',
  tcp: '原始 TCP',
};
export const NET_SERIAL_RECONNECT_NOTE = '指数退避 + 抖动，最多 10 次；手动断开不会触发重连';

export interface NetSerialConnLike {
  serialTransport?: string;
  serialHost?: string;
  host?: string;
  serialTcpPort?: number;
  port?: string;
  serialDevice?: string;
  serialTls?: boolean;
  serialReconnect?: boolean;
  baudRate?: string;
}

export interface NetSerialValidationResult {
  ok: boolean;
  host?: string;
  port?: number;
  name?: string;
  field?: 'host' | 'port' | 'name';
  error?: string;
}

function cleanHost(host: string): string {
  const raw = String(host ?? '').trim();
  if (raw.startsWith('[') && raw.endsWith(']')) return raw.slice(1, -1);
  return raw;
}

export function canonicalNetSerialHost(host: string): string {
  return cleanHost(host).toLowerCase();
}

function parseIPv4(host: string): number[] | null {
  if (!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host)) return null;
  const parts = host.split('.').map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function isTailnetIPv6(host: string): boolean {
  const lower = host.toLowerCase();
  return /^fd7a:115c:a1e0:[0-9a-f:]+$/.test(lower);
}

function isValidHostname(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (host.startsWith('[') || host.endsWith(']')) return false;
  if (/^[0-9.]+$/.test(host)) return false;
  return host.split('.').every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}

function validateHostField(hostInput: string): { ok: boolean; host?: string; error?: string } {
  const raw = String(hostInput ?? '');
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: '请输入目标主机：MagicDNS 名称（如 host.tailnet.ts.net）或 tailnet IP（100.64.0.0/10）' };
  }
  if (raw !== trimmed) {
    return { ok: false, error: '主机名不能包含首尾空白或换行，请去除后重试' };
  }
  if (trimmed.length > 253) {
    return { ok: false, error: '主机名过长（最多 253 个字符）' };
  }
  if (trimmed.includes('://') || /[/\\?#@\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: '只填写主机名或 IP，不要包含协议前缀（http://）、路径、端口、用户信息或空格' };
  }
  const bare = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;

  // Catch common "host:port" mistakes (IPv4/hostname with a single colon, or
  // bracketed IPv6 + port) before the generic IPv6 branch so the user is told
  // to move the port into the dedicated port field instead of getting an
  // unrelated "only tailnet IPv6 ..." message.
  const hostPortMatch = /^([^:]+):([^:]+)$/.exec(bare);
  if (hostPortMatch) {
    const hostPart = hostPortMatch[1];
    if (parseIPv4(hostPart) || (isValidHostname(hostPart) && hostPart.includes('.'))) {
      return {
        ok: false,
        error: '主机栏不要包含端口（host:port）：请把端口填到端口字段，主机只填 MagicDNS 名称（*.ts.net）或 100.x tailnet IP',
      };
    }
  }
  if (/^\[[0-9a-fA-F:]+\]:[^:]*$/.test(bare)) {
    return {
      ok: false,
      error: '主机栏不要包含端口（host:port）：请把端口填到端口字段，主机只填 MagicDNS 名称（*.ts.net）或 100.x tailnet IP',
    };
  }

  const v4 = parseIPv4(bare);
  if (v4) {
    const [a, b] = v4;
    if (a === 127) return { ok: false, error: '不能使用本机回环地址（127.0.0.0/8）；请填写 tailnet 节点地址' };
    if (a === 0) return { ok: false, error: '不能使用未指定地址（0.0.0.0）；请填写 tailnet 节点地址' };
    if (bare === '169.254.169.254' || bare === '169.254.170.2') {
      return { ok: false, error: '该地址属于云元数据地址，已拒绝' };
    }
    if (a === 169 && b === 254) return { ok: false, error: '不能使用链路本地地址（169.254.0.0/16）' };
    if (a >= 224 && a <= 239) return { ok: false, error: '不能使用组播地址' };
    if (a === 255 || a >= 240) return { ok: false, error: '不能使用广播/保留地址' };
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return { ok: false, error: '仅支持 tailnet 地址：100.64.0.0/10 或 *.ts.net（局域网地址已拒绝）' };
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return { ok: true, host: bare };
    }
    return { ok: false, error: '仅支持 tailnet 地址：100.64.0.0/10 或 *.ts.net（公网地址已拒绝）' };
  }

  if (bare.includes(':')) {
    const lower = bare.toLowerCase();
    if (lower === '::1' || lower === '0:0:0:0:0:0:0:1') {
      return { ok: false, error: '不能使用本机回环地址（::1）' };
    }
    if (lower === '::' || /^fe[89ab][0-9a-f]:/.test(lower)) {
      return { ok: false, error: '不能使用未指定/链路本地 IPv6 地址' };
    }
    if (/^fd00:ec2::254$/.test(lower)) return { ok: false, error: '该地址属于云元数据地址，已拒绝' };
    if (isTailnetIPv6(lower)) return { ok: true, host: lower };
    return { ok: false, error: '仅支持 tailnet IPv6（fd7a:115c:a1e0::/48）、100.64.0.0/10 或 *.ts.net' };
  }

  if (/^[0-9.]+$/.test(bare)) {
    return { ok: false, error: 'IPv4 地址格式无效' };
  }
  if (!isValidHostname(bare)) {
    return { ok: false, error: '主机名格式无效：请填写 MagicDNS 名称（如 host.tailnet.ts.net）或 100.x tailnet IP' };
  }
  const lower = bare.toLowerCase();
  const labels = lower.split('.');
  if (!lower.endsWith('.ts.net') || labels.length < 3) {
    return { ok: false, error: '仅支持 MagicDNS 名称（*.ts.net）或 tailnet IP；其他主机名已拒绝' };
  }
  return { ok: true, host: lower };
}

export function parseNetSerialPort(value: string | number): { ok: boolean; port?: number; error?: string } {
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) return { ok: false, error: '端口必须是 1–65535 的整数' };
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: '端口必须是 1–65535 的整数' };
  }
  return { ok: true, port };
}

export function parseNetSerialBaud(value: string | number): { ok: boolean; baudRate?: number; error?: string } {
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) {
    return { ok: false, error: '波特率必须是正整数（常用 9600 / 115200 / 921600）' };
  }
  const baud = Number(raw);
  if (!Number.isInteger(baud) || baud < 1 || baud > 10000000) {
    return { ok: false, error: '波特率超出范围（需为 1–10000000 的整数）' };
  }
  return { ok: true, baudRate: baud };
}

export function validateRemoteDevicePath(value: string): { ok: boolean; device?: string; error?: string } {
  const device = String(value ?? '').trim();
  if (!device) return { ok: true, device: undefined };
  if (device.length > 255) return { ok: false, error: '远端串口设备路径过长（最多 255 个字符）' };
  if (/[\s\u0000-\u001f\u007f]/.test(device)) return { ok: false, error: '远端串口设备路径不能包含空白或控制字符' };
  if (!device.startsWith('/dev/')) return { ok: false, error: '远端串口设备路径必须是 /dev/ 下的绝对路径（如 /dev/ttyUSB0）' };
  if (device.includes('//') || device.split('/').some((seg) => seg === '..' || seg === '.')) {
    return { ok: false, error: '远端串口设备路径不能包含 . 或 .. 片段' };
  }
  if (!/^\/dev\/[A-Za-z0-9._/-]+$/.test(device)) {
    return { ok: false, error: '远端串口设备路径包含非法字符' };
  }
  return { ok: true, device };
}

export function validateNetSerialToken(value: string): { ok: boolean; token?: string; error?: string } {
  const token = value === undefined || value === null ? '' : String(value);
  if (!token) return { ok: true, token: undefined };
  if (token.length > 4096) return { ok: false, error: 'Token 过长（最多 4096 个字符）' };
  if (/[\r\n\u0000]/.test(token)) return { ok: false, error: 'Token 不能包含换行或 NUL 字符' };
  return { ok: true, token };
}

/**
 * Validate manual add / pair input (host + port + optional name).
 * Rejects scheme/path/userinfo/whitespace, non-tailnet addresses, bad ports.
 */
export function validateNetSerialTarget(input: { host: string; port: string | number; name?: string }): NetSerialValidationResult {
  const hostRes = validateHostField(input.host);
  if (!hostRes.ok) return { ok: false, field: 'host', error: hostRes.error };
  const portRes = parseNetSerialPort(input.port);
  if (!portRes.ok) return { ok: false, field: 'port', error: portRes.error };
  let name: string | undefined;
  if (input.name !== undefined && input.name !== null) {
    const cleaned = String(input.name).trim();
    if (/[\u0000-\u001f\u007f]/.test(cleaned)) {
      return { ok: false, field: 'name', error: '名称不能包含控制字符' };
    }
    if (cleaned.length > 128) {
      return { ok: false, field: 'name', error: '名称过长（最多 128 个字符）' };
    }
    if (cleaned) name = cleaned;
  }
  return { ok: true, host: hostRes.host, port: portRes.port, ...(name ? { name } : {}) };
}

export interface NetSerialConnectionInput {
  host: string;
  port: string | number;
  transport: NetSerialTransport;
  baudRate?: string | number;
  device?: string;
  tls?: boolean;
  reconnect?: boolean;
  token?: string;
}

export interface NetSerialConnectionInputResult {
  ok: boolean;
  host?: string;
  port?: number;
  transport?: NetSerialTransport;
  baudRate?: number;
  device?: string;
  tls?: boolean;
  reconnect?: boolean;
  token?: string;
  error?: string;
}

export function validateNetSerialConnectionInput(input: NetSerialConnectionInput): NetSerialConnectionInputResult {
  const target = validateNetSerialTarget({ host: input.host, port: input.port });
  if (!target.ok) return { ok: false, error: target.error };
  const transport: NetSerialTransport = input.transport === 'tcp' ? 'tcp' : 'agent';
  const baudRes = parseNetSerialBaud(input.baudRate === undefined || input.baudRate === '' ? DEFAULT_NET_SERIAL_BAUD : input.baudRate);
  if (!baudRes.ok) return { ok: false, error: baudRes.error };
  let device: string | undefined;
  let token: string | undefined;
  if (transport === 'agent') {
    const devRes = validateRemoteDevicePath(input.device || '');
    if (!devRes.ok) return { ok: false, error: devRes.error };
    device = devRes.device;
    const tokRes = validateNetSerialToken(input.token || '');
    if (!tokRes.ok) return { ok: false, error: tokRes.error };
    token = tokRes.token;
  }
  return {
    ok: true,
    host: target.host,
    port: target.port,
    transport,
    baudRate: baudRes.baudRate,
    ...(device ? { device } : {}),
    tls: transport === 'agent' && input.tls === true,
    reconnect: input.reconnect !== false,
    ...(token ? { token } : {}),
  };
}

/**
 * Build the serialConnect payload for a net-serial session. The token (when
 * present) only goes into the dedicated `token` field — never into host,
 * device, endpoint, URL or any other field.
 */
export function buildSerialConnectConfig(
  connId: string,
  conn: NetSerialConnLike,
  token?: string,
): { ok: boolean; config?: SerialConnectConfig; error?: string } {
  const transport: NetSerialTransport = conn.serialTransport === 'tcp' ? 'tcp' : 'agent';
  const host = conn.serialHost || conn.host || '';
  const portRaw = conn.serialTcpPort !== undefined && conn.serialTcpPort !== null
    ? String(conn.serialTcpPort)
    : (conn.port || String(NET_SERIAL_TRANSPORT_DEFAULT_PORTS[transport]));
  const checked = validateNetSerialConnectionInput({
    host,
    port: portRaw,
    transport,
    baudRate: conn.baudRate || DEFAULT_NET_SERIAL_BAUD,
    device: conn.serialDevice,
    tls: conn.serialTls,
    reconnect: conn.serialReconnect,
    token,
  });
  if (!checked.ok) return { ok: false, error: checked.error || '连接参数无效' };
  const config: SerialConnectConfig = {
    connId,
    transport: checked.transport,
    host: checked.host,
    tcpPort: checked.port,
    baudRate: checked.baudRate,
    reconnect: checked.reconnect,
  };
  if (checked.transport === 'agent') {
    if (checked.device) config.device = checked.device;
    if (checked.tls) config.tls = true;
    if (checked.token) config.token = checked.token;
  }
  return { ok: true, config };
}

export function formatNetSerialEndpoint(host: string, port: number | string | null | undefined): string {
  const h = cleanHost(host);
  if (!h) return '';
  if (!port && port !== 0) return h;
  return h.includes(':') ? `[${h}]:${port}` : `${h}:${port}`;
}

// ── Peer / candidate helpers ─────────────────────────────────────────────

export function peerPrimaryHost(peer: NetSerialPeer | null | undefined): string {
  if (!peer || typeof peer !== 'object') return '';
  const candidates = [
    peer.dnsName,
    peer.ip,
    ...(Array.isArray(peer.addresses) ? peer.addresses : []),
    peer.hostname,
    peer.name,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

/** Persisted per-peer service port, falling back to the current settings port. */
export function peerPort(peer: NetSerialPeer | null | undefined, fallback: number): number {
  const p = peer && typeof peer === 'object' ? Number(peer.port) : NaN;
  if (Number.isInteger(p) && p >= 1 && p <= 65535) return p;
  return fallback;
}

export function peerDisplayName(peer: NetSerialPeer | null | undefined): string {
  if (!peer || typeof peer !== 'object') return '';
  for (const c of [peer.name, peer.hostname, peer.dnsName, peer.ip]) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return peerPrimaryHost(peer) || '未命名节点';
}

export function peerMatchesHost(peer: NetSerialPeer | null | undefined, host: string): boolean {
  if (!peer || typeof peer !== 'object') return false;
  const target = canonicalNetSerialHost(host);
  if (!target) return false;
  const fields: Array<string | undefined> = [
    peer.ip,
    peer.dnsName,
    peer.hostname,
    peer.name,
    ...(Array.isArray(peer.addresses) ? peer.addresses : []),
  ];
  return fields.some((f) => typeof f === 'string' && f.trim() && canonicalNetSerialHost(f) === target);
}

export function isPeerPaired(peers: NetSerialPeer[] | null | undefined, host: string): boolean {
  if (!Array.isArray(peers)) return false;
  return peers.some((p) => peerMatchesHost(p, host));
}

export function candidatePrimaryHost(candidate: TailnetPeerCandidate | null | undefined): string {
  if (!candidate || typeof candidate !== 'object') return '';
  const candidates = [
    candidate.dnsName,
    ...(Array.isArray(candidate.ips) ? candidate.ips : []),
    ...(Array.isArray(candidate.hosts) ? candidate.hosts : []),
    candidate.hostname,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

export function candidateDisplayName(candidate: TailnetPeerCandidate | null | undefined): string {
  if (!candidate || typeof candidate !== 'object') return '';
  for (const c of [candidate.hostname, candidate.dnsName, ...(Array.isArray(candidate.ips) ? candidate.ips : [])]) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return candidatePrimaryHost(candidate) || '未命名节点';
}

export function isCandidatePaired(peers: NetSerialPeer[] | null | undefined, candidate: TailnetPeerCandidate): boolean {
  if (!Array.isArray(peers)) return false;
  const hosts = [
    candidate.dnsName,
    ...(Array.isArray(candidate.ips) ? candidate.ips : []),
    ...(Array.isArray(candidate.hosts) ? candidate.hosts : []),
  ].filter((h): h is string => typeof h === 'string' && !!h.trim());
  return hosts.some((h) => peers.some((p) => peerMatchesHost(p, h)));
}

export function isNetSerialTransport(value: unknown): value is NetSerialTransport {
  return value === 'tcp' || value === 'agent';
}

export function sameNetSerialEndpoint(
  conn: NetSerialConnLike,
  host: string,
  port: number,
  transport: NetSerialTransport,
): boolean {
  const connHost = conn.serialHost || conn.host || '';
  const connPort = conn.serialTcpPort !== undefined && conn.serialTcpPort !== null
    ? Number(conn.serialTcpPort)
    : (conn.port ? Number(conn.port) : undefined);
  const connTransport: NetSerialTransport = conn.serialTransport === 'tcp' ? 'tcp' : 'agent';
  return canonicalNetSerialHost(connHost) === canonicalNetSerialHost(host)
    && connPort === port
    && connTransport === transport;
}

export function findSessionForPeer<
  T extends { key: string; connId: string; conn: (NetSerialConnLike & { name?: string }) | null },
>(sessions: T[], peer: NetSerialPeer, port: number, transport: NetSerialTransport): T | undefined {
  const primary = peerPrimaryHost(peer);
  return sessions.find((s) => {
    if (!s.conn) return false;
    const connHost = s.conn.serialHost || s.conn.host || '';
    if (!connHost) return false;
    const hostMatches = peerMatchesHost(peer, connHost)
      || (primary && canonicalNetSerialHost(connHost) === canonicalNetSerialHost(primary));
    if (!hostMatches) return false;
    const connPort = s.conn.serialTcpPort !== undefined && s.conn.serialTcpPort !== null
      ? Number(s.conn.serialTcpPort)
      : (s.conn.port ? Number(s.conn.port) : undefined);
    if (connPort !== port) return false;
    const connTransport: NetSerialTransport = s.conn.serialTransport === 'tcp' ? 'tcp' : 'agent';
    return connTransport === transport;
  });
}

// ── Error / status formatting ────────────────────────────────────────────

/** Strip explicit secrets and common token patterns from any UI-bound text. */
export function sanitizeNetSerialMessage(message: unknown, secrets: string[] = []): string {
  let msg = String(message === undefined || message === null ? '' : message).replace(/[\r\n]+/g, ' ').trim();
  for (const secret of Array.isArray(secrets) ? secrets : []) {
    if (typeof secret === 'string' && secret.length >= 4) {
      msg = msg.split(secret).join('***');
    }
  }
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer ***');
  msg = msg.replace(/([?&]token=)[^&\s]+/gi, '$1***');
  msg = msg.replace(/((?:token|authorization)["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1***');
  if (msg.length > 400) msg = msg.slice(0, 397) + '...';
  return msg;
}

const ERROR_HINTS: Record<string, string> = {
  AUTH_FAILED: '认证失败：设备 Agent 拒绝了 Token。请检查 Token 是否正确（Token 仅通过安全字段发送，不会写入 URL 或日志）。',
  TARGET_REJECTED: '目标被拒绝：仅允许已配对的 tailnet 节点（100.64.0.0/10 或 MagicDNS *.ts.net）。请先在设备列表中配对后再连接。',
  TAILNET_TARGET_REJECTED: '目标被拒绝：仅允许已配对的 tailnet 节点（100.64.0.0/10 或 MagicDNS *.ts.net）。请先在设备列表中配对后再连接。',
  DNS_ERROR: 'DNS 解析失败：请确认本机 Tailscale 正在运行且 MagicDNS 可用，或改用 100.x tailnet IP。',
  CONNECT_TIMEOUT: '连接超时：请确认目标主机在线、端口已监听，且 tailnet ACL 允许访问该端口。',
  CONNECT_REFUSED: '目标拒绝连接：请确认桥接服务（Device Agent 默认 9400 / 原始 TCP 端口）已启动并监听该端口。',
  CAPABILITY_UNAVAILABLE: '目标 Agent 未启用串口桥接能力：请确认运行的是带 serial 后端的 SeeleLink Device Agent。',
  NO_SERIAL_PORT: '目标 Agent 未报告可用串口：请在“连接参数”中填写远端串口设备路径（如 /dev/ttyUSB0）。',
  SERIAL_OPEN_FAILED: '远端串口打开失败：可能被占用或设备路径无效，请检查设备路径与占用情况后重试。',
  INVALID_DEVICE: '远端串口设备路径无效：需为 /dev/ 下的绝对路径（如 /dev/ttyUSB0），不能包含 .. 或空白字符。',
  INVALID_TOKEN: 'Token 格式无效：不能包含换行或 NUL 字符，且长度不超过 4096。',
  MAX_RETRIES: '重连次数已用尽：请检查网络与目标服务后手动重新连接。',
  HEARTBEAT_TIMEOUT: '心跳超时（连接可能已半开）：将尝试自动重连；若持续失败请检查目标主机与 tailnet 连通性。',
  HEARTBEAT_FAILED: '心跳发送失败：连接可能已中断，将尝试自动重连。',
  SERIAL_CLOSED: '远端串口会话已关闭：可能是 Agent 空闲回收、设备热拔或读取错误；开启自动重连时会自动恢复，若反复出现请检查设备连接与占用情况后重试。',
  PROTOCOL_ERROR: '协议错误：目标返回了非预期响应，请确认端口对应的是 Device Agent 或原始 TCP 串口服务。',
  INVALID_RESPONSE: '响应无效：目标返回了非预期内容，请确认端口与服务类型匹配。',
  HTTP_ERROR: 'HTTP 错误：目标服务返回异常状态码，请确认端口与服务类型匹配。',
  PAYLOAD_TOO_LARGE: '发送数据超过单次上限，请减小单次发送内容后重试。',
  BACKPRESSURE: '链路背压：发送过快或目标读取较慢，请稍后重试。',
  NOT_CONNECTED: '连接尚未就绪，请等待状态变为“已连接”后再发送。',
  NETWORK_ERROR: '网络错误：连接中断或目标不可达，请检查 tailnet 连通性与目标主机状态。',
  CLOSED: '连接已关闭。',
  DISCONNECTED: '连接已断开。',
  CONNECT_FAILED: '连接失败：请检查目标地址、端口与桥接服务后重试。',
};

export function describeNetSerialError(
  err: { code?: string; message?: string; retryable?: boolean } | null | undefined,
  secrets: string[] = [],
): string {
  if (!err) return '';
  const code = String(err.code || 'ERROR').toUpperCase();
  const raw = sanitizeNetSerialMessage(err.message, secrets);
  const hint = ERROR_HINTS[code];
  if (hint) return hint;
  if (/unpaired-peer|not a paired|paired\/verified/i.test(raw)) {
    return ERROR_HINTS.TARGET_REJECTED;
  }
  if (/not in the allowlist/i.test(raw)) {
    return '目标不在允许列表中：请检查已配对节点配置后重试。';
  }
  if (raw) return `连接出错：${raw}`;
  return `连接出错（${code}）`;
}

/**
 * Map an `error: ...` string returned by serial:connect / pair IPC (pre-state
 * validation errors) to an actionable Chinese message.
 */
export function describeNetSerialConnectError(message: unknown, secrets: string[] = []): string {
  const cleaned = sanitizeNetSerialMessage(message, secrets).replace(/^error:\s*/i, '');
  const lower = cleaned.toLowerCase();
  if (!cleaned) return '操作失败：请检查输入后重试。';
  if (/command denied over webbridge|denied over webbridge|local-only|local only/.test(lower)) {
    return '该操作仅支持在本机桌面端执行：WebBridge 出于安全考虑拒绝了配对/发现等本地信任操作。';
  }
  if (/not a paired|unpaired-peer|paired\/verified/.test(lower)) {
    return '该节点尚未配对：请先在设备列表或手动添加中完成配对，然后再连接。';
  }
  if (/not in the allowlist/.test(lower)) {
    return '目标不在允许列表中：请检查已配对节点配置后重试。';
  }
  if (/target address rejected|non-tailnet|tailnet|100\.64\.0\.0\/10|\*\.ts\.net|target not allowed|only supports/.test(lower)) {
    return '目标地址不符合 tailnet 策略：仅允许已配对的 100.64.0.0/10 IP 或 MagicDNS（*.ts.net）主机名，且拒绝回环/局域网/公网地址。';
  }
  if (/dns resolution|enotfound|eai_again|resolve.*host|lookup/.test(lower)) {
    return 'DNS 解析失败：请确认本机 Tailscale 正在运行且 MagicDNS 可用，或改用 100.x tailnet IP 配对。';
  }
  if (/invalid token/.test(lower)) {
    return 'Token 格式无效：不能包含换行或 NUL 字符，且长度不超过 4096。';
  }
  if (/invalid device|serial device (must|path)|traversal/.test(lower)) {
    return '远端串口设备路径无效：需填写 /dev/ 下的绝对路径（如 /dev/ttyUSB0），不能包含 .. 或空白字符。';
  }
  if (/port must be|invalid port|1-65535|port required/.test(lower)) {
    return '端口必须是 1–65535 的整数。';
  }
  if (/device token|token unavailable|keychain|secret/.test(lower)) {
    return '未找到设备 Token：请在“连接参数”中填写本次会话 Token，或先在设置中把设备 Token 保存到系统钥匙串。';
  }
  if (/max serial connections/.test(lower)) {
    return '已达到最大串口连接数（5）：请先关闭其他串口或网络串口连接。';
  }
  if (/already exists|already connected|already open/.test(lower)) {
    return '该连接或端点已存在：请先断开已有会话后重试。';
  }
  if (/unsupported serial transport/.test(lower)) {
    return '不支持的传输类型：请选择 Device Agent 或原始 TCP。';
  }
  if (/econnrefused|connection refused/.test(lower)) {
    return '目标拒绝连接：请确认目标主机上的桥接服务已启动并监听该端口。';
  }
  if (/timeout|timed out/.test(lower)) {
    return '连接超时：请确认目标主机在线、端口已监听，且 tailnet ACL 允许访问。';
  }
  if (/request timeout/.test(lower)) {
    return '请求超时：请确认 SeeleLink 主进程运行正常后重试。';
  }
  return `操作失败：${cleaned}`;
}

export interface NetSerialStateDisplay {
  label: string;
  tone: 'idle' | 'info' | 'success' | 'warning' | 'error';
}

const STATE_DISPLAY: Record<SerialConnectionState, NetSerialStateDisplay> = {
  idle: { label: '未连接', tone: 'idle' },
  connecting: { label: '连接中', tone: 'info' },
  ready: { label: '已连接', tone: 'success' },
  reconnecting: { label: '重连中', tone: 'warning' },
  closed: { label: '已断开', tone: 'idle' },
  error: { label: '错误', tone: 'error' },
};

export function describeNetSerialState(state: SerialConnectionState | string | null | undefined): NetSerialStateDisplay {
  const key = String(state || 'idle') as SerialConnectionState;
  return STATE_DISPLAY[key] || STATE_DISPLAY.idle;
}

/**
 * Whether a terminal tab should count as connected in the global status bar.
 * Tailnet serial tabs use the live per-session transport state from
 * netSerialStore; other terminal tabs keep their existing tab-presence
 * behavior because App does not receive their live transport state.
 */
export function isTerminalTabConnected(
  tab: { connId?: string; conn?: { type?: string } | null } | null | undefined,
  netSerialStatuses?: Record<string, { state?: string } | undefined> | null,
  sessionStatuses?: Record<string, { state?: string } | undefined> | null,
): boolean {
  if (!tab || !tab.conn) return false;
  if (tab.conn.type === 'netserial') {
    return netSerialStatuses?.[tab.connId || '']?.state === 'ready';
  }
  const state = sessionStatuses?.[tab.connId || '']?.state;
  if (tab.conn.type === 'powershell' || tab.conn.type === 'cmd') {
    return state ? state === 'connected' : true;
  }
  return state === 'connected';
}

export function formatRetryDelay(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—';
  const n = Math.max(0, Number(ms));
  if (n < 1000) return `${Math.round(n)} 毫秒`;
  const seconds = n / 1000;
  return seconds >= 10 ? `${Math.round(seconds)} 秒` : `${seconds.toFixed(1)} 秒`;
}

/** Remaining retry delay given the status snapshot time (event receipt). */
export function computeRetryRemainingMs(nextRetryMs: number | null | undefined, elapsedMs: number): number | null {
  if (nextRetryMs === null || nextRetryMs === undefined || !Number.isFinite(Number(nextRetryMs))) return null;
  const total = Math.max(0, Number(nextRetryMs));
  const elapsed = Number.isFinite(Number(elapsedMs)) ? Math.max(0, Number(elapsedMs)) : 0;
  return Math.max(0, total - elapsed);
}

export interface NetSerialDiscoverDisplay {
  tone: 'idle' | 'ok' | 'warn' | 'error';
  title: string;
  detail: string;
}

export function describeDiscoverStatus(result: TailnetDiscoverResult | null | undefined): NetSerialDiscoverDisplay {
  if (!result) {
    return {
      tone: 'idle',
      title: '尚未读取 Tailscale 状态',
      detail: '点击刷新读取本机 tailscale status（只读，不扫描网络、不自动连接）。',
    };
  }
  if (result.ok) {
    const state = result.backendState || 'Unknown';
    if (result.running) {
      const suffix = result.magicDnsSuffix ? ` · MagicDNS 后缀 ${result.magicDnsSuffix}` : '';
      const selfHost = result.self
        ? (result.self.dnsName || (Array.isArray(result.self.ips) && result.self.ips[0]) || result.self.hostname || '')
        : '';
      return {
        tone: 'ok',
        title: `已读取本机 Tailscale 状态（${state}）`,
        detail: `发现 ${Array.isArray(result.peers) ? result.peers.length : 0} 个节点${suffix}${selfHost ? ` · 本机 ${selfHost}` : ''}。候选节点仅作提示，需手动配对后才能连接。`,
      };
    }
    return {
      tone: 'warn',
      title: `Tailscale 未运行（${state}）`,
      detail: `无法列出在线节点，请手动输入 MagicDNS 或 100.x 地址配对。${Array.isArray(result.peers) && result.peers.length ? `列表含 ${result.peers.length} 个离线/缓存节点。` : ''}`,
    };
  }
  const reason = result.reason || 'tailscale-unavailable';
  const byReason: Record<string, string> = {
    'tailscale-unavailable': '未找到 tailscale 命令（CLI 不可用）：请安装 Tailscale，或直接在下方手动输入 100.x / *.ts.net。',
    'tailscale-timeout': 'tailscale status 超时：请确认 Tailscale 已启动，或手动输入目标地址。',
    'invalid-json': 'tailscale status 输出格式异常：已回退为手动输入。',
    'invalid-status': 'tailscale status 输出格式异常：已回退为手动输入。',
    'tailscale-error': '读取 tailscale 状态失败（可能未登录或服务未启动）：请检查 Tailscale，或手动输入目标地址。',
    'output-too-large': 'tailscale status 输出过大：已回退为手动输入。',
  };
  const detail = byReason[reason]
    || `读取失败：${sanitizeNetSerialMessage(result.error || reason)}。可手动输入目标地址。`;
  return {
    tone: 'warn',
    title: '无法读取 Tailscale 节点列表（已回退手动输入）',
    detail,
  };
}

export function describePairResult(r: { ok?: boolean; added?: boolean; peer?: NetSerialPeer | null; error?: string }): string {
  if (r && r.ok) {
    const label = r.peer ? peerDisplayName(r.peer) : '';
    return r.added === false ? `已更新配对：${label || '节点'}` : `已配对：${label || '节点'}`;
  }
  return describeNetSerialConnectError(r && r.error ? r.error : 'pair failed');
}

export function describeUnpairResult(r: { ok?: boolean; removed?: boolean; error?: string }, host: string): string {
  if (r && r.ok) return r.removed === false ? `未找到配对记录：${host}` : `已取消配对：${host}`;
  return describeNetSerialConnectError(r && r.error ? r.error : 'unpair failed');
}

/** Status snapshot helper for seeding an optimistic 'connecting' state. */
export function makeInitialNetSerialStatus(params: {
  connId: string;
  transport: SerialTransportKind | NetSerialTransport;
  host: string;
  tcpPort: number;
  device?: string | null;
  baudRate: string | number;
  state?: SerialConnectionState;
}): SerialConnectionStatus {
  return {
    connId: params.connId,
    transport: params.transport as SerialTransportKind,
    endpoint: formatNetSerialEndpoint(params.host, params.tcpPort),
    host: params.host,
    tcpPort: params.tcpPort,
    device: params.device || null,
    baudRate: params.baudRate,
    state: params.state || 'idle',
    isOpen: false,
    shared: false,
    generation: 0,
    reconnectAttempt: 0,
    nextRetryMs: null,
    lastError: null,
  };
}

export function configPeers(config: NetSerialConfig | null | undefined): NetSerialPeer[] {
  return config && Array.isArray(config.peers) ? config.peers : [];
}
