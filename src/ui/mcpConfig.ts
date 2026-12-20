/**
 * MCP client configuration snippet for Settings → MCP Server → Copy Config.
 *
 * SeeleLink exposes a Streamable HTTP MCP endpoint at
 * `http://<host>:<port>/mcp`. The snippet uses the common
 * `mcpServers` / `claude_desktop_config` shape:
 *
 * {
 *   "mcpServers": {
 *     "SeeleLink": {
 *       "url": "http://127.0.0.1:9381/mcp",
 *       "headers": { "Authorization": "Bearer <token>" }
 *     }
 *   }
 * }
 *
 * The UI copies from the persisted config via the dedicated
 * `mcpApi:getCopyConfig` IPC, so the snippet always matches the running server
 * (including a token that survives an app restart). The helpers below mirror
 * the main-process validation for button availability and unit tests.
 *
 * This module is pure (no React/DOM) so the generated JSON can be unit-tested.
 */

export interface McpConfigInput {
  enabled?: boolean;
  host?: string | null;
  port?: number | string | null;
  token?: string | null;
}

export interface McpConfigAvailabilityInput extends McpConfigInput {
  /** True when a token is persisted (the token itself is not needed here). */
  tokenSet?: boolean;
  /** True when the MCP HTTP server is currently listening. */
  listening?: boolean;
  /** True when the editable form differs from the persisted config. */
  dirty?: boolean;
}

export interface McpConfigSnippet {
  /** Pretty-printed JSON ready for the clipboard. */
  json: string;
  /** Endpoint URL embedded in the snippet. */
  url: string;
  /** The `mcpServers.SeeleLink` object. */
  server: Record<string, unknown>;
}

export type CopyConfigAvailability =
  | { enabled: true; reason: null }
  | { enabled: false; reason: string };

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 9381;
const MCP_PATH = '/mcp';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Bracket IPv6 literals so the result is a valid URL. */
function formatHost(host: string): string {
  const trimmed = host.trim();
  if (!trimmed) return DEFAULT_HOST;
  if (trimmed.includes(':') && !trimmed.startsWith('[')) return `[${trimmed}]`;
  return trimmed;
}

function normalisePort(port: number | string | null | undefined): number {
  const n = Number(port);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PORT;
}

function isIPv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  // Match Node's net.isIP: no leading zeros (except "0") and 0-255.
  return parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

function isIPv6(host: string): boolean {
  let s = host;
  // net.isIP accepts a non-empty zone id (e.g. fe80::1%eth0) whose characters
  // are limited to letters, digits, '.', ':' and '-'. A second '%' or '!' is
  // rejected (fe80::1%eth0%foo, fe80::1%eth0!).
  const pct = s.indexOf('%');
  if (pct !== -1) {
    const zone = s.slice(pct + 1);
    if (!zone || !/^[A-Za-z0-9.:-]+$/.test(zone)) return false;
    s = s.slice(0, pct);
  }
  if (!s || !/^[0-9A-Fa-f:.]+$/.test(s)) return false;

  // An embedded IPv4 tail (e.g. ::ffff:192.0.2.1) counts as two groups.
  let ipv4TailGroups = 0;
  if (s.includes('.')) {
    const lastColon = s.lastIndexOf(':');
    if (lastColon === -1) return false;
    const tail = s.slice(lastColon + 1);
    if (!isIPv4(tail)) return false;
    ipv4TailGroups = 2;
    s = s.slice(0, lastColon + 1);
  }

  const halves = s.split('::');
  if (halves.length > 2) return false;
  const hasDoubleColon = halves.length === 2;
  const head = halves[0];
  const tail = hasDoubleColon ? halves[1] : '';
  const headGroups = head === '' ? [] : head.split(':');
  const tailGroups = tail === '' ? [] : tail.split(':');

  // The trailing ':' left after removing an IPv4 tail is not an empty group.
  if (ipv4TailGroups > 0 && s.endsWith(':')) {
    if (tailGroups.length && tailGroups[tailGroups.length - 1] === '') tailGroups.pop();
    else if (headGroups.length && headGroups[headGroups.length - 1] === '') headGroups.pop();
  }

  const groups = [...headGroups, ...tailGroups];
  for (const g of groups) {
    if (!/^[0-9A-Fa-f]{1,4}$/.test(g)) return false;
  }
  const total = groups.length + ipv4TailGroups;
  // With '::' at least one group must be compressed (net.isIP semantics).
  return hasDoubleColon ? total < 8 : total === 8;
}

/** Validate a hostname / IPv4 / IPv6 literal without scheme or path. */
export function isValidMcpHost(host: string | null | undefined): boolean {
  const h = String(host || '').trim();
  if (!h) return false;
  if (h.includes('://') || /[\/\\?#@\s]/.test(h)) return false;
  if (h.startsWith('[') && h.endsWith(']')) return isIPv6(h.slice(1, -1));
  if (isIPv4(h) || isIPv6(h)) return true;
  // Dotted-numeric hosts must be valid IPv4; do not fall back to a DNS lookup
  // for values like 01.2.3.4 or 256.1.1.1 that net.isIP rejects.
  if (/^[0-9.]+$/.test(h) && h.includes('.')) return false;
  // DNS hostname (labels 1-63 chars, total <= 253).
  return /^(?=.{1,253}$)([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(h);
}

export function isLoopbackMcpHost(host: string | null | undefined): boolean {
  return LOOPBACK_HOSTS.has(String(host || '').trim().toLowerCase());
}

/** Port must be an integer in 1-65535, matching server.listen(). */
export function isValidMcpPort(port: number | string | null | undefined): boolean {
  const n = Number(port);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

export function buildMcpServerUrl(input: McpConfigInput): string {
  const host = formatHost(input.host || DEFAULT_HOST);
  const port = normalisePort(input.port);
  return `http://${host}:${port}${MCP_PATH}`;
}

export function buildMcpServerEntry(input: McpConfigInput): Record<string, unknown> {
  const entry: Record<string, unknown> = { url: buildMcpServerUrl(input) };
  const token = (input.token || '').trim();
  if (token) entry.headers = { Authorization: `Bearer ${token}` };
  return entry;
}

export function buildMcpConfigSnippet(input: McpConfigInput): McpConfigSnippet {
  const server = buildMcpServerEntry(input);
  const config = { mcpServers: { SeeleLink: server } };
  return {
    json: JSON.stringify(config, null, 2),
    url: String(server.url),
    server,
  };
}

/**
 * Whether the Copy Config control should be enabled. Mirrors the preconditions
 * `startMcpServer()` enforces: enabled, valid host/port, a token for a
 * non-loopback host, and an actually listening server. Unsaved form edits are
 * blocked so the copied JSON cannot describe a server that is not running.
 */
export function getCopyConfigAvailability(input: McpConfigAvailabilityInput): CopyConfigAvailability {
  if (!input.enabled) return { enabled: false, reason: 'MCP Server 未启用' };
  if (input.dirty) return { enabled: false, reason: '有未保存修改，请先保存' };
  if (!isValidMcpHost(input.host)) return { enabled: false, reason: 'Host 无效' };
  if (!isValidMcpPort(input.port)) return { enabled: false, reason: 'Port 必须是 1-65535 的整数' };
  if (!isLoopbackMcpHost(input.host) && !input.tokenSet) {
    return { enabled: false, reason: '非回环 Host 必须配置 token' };
  }
  if (input.listening === false) return { enabled: false, reason: 'MCP Server 未运行' };
  return { enabled: true, reason: null };
}