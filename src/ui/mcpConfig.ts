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
 * `headers` is only emitted when a token is configured. The MCP server then
 * requires `Authorization: Bearer <token>` on every non-health request.
 *
 * This module is pure (no React/DOM) so the generated JSON can be unit-tested.
 */

export interface McpConfigInput {
  enabled?: boolean;
  host?: string | null;
  port?: number | string | null;
  token?: string | null;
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
 * Whether the Copy Config control should be enabled. Mirrors the conditions
 * the server needs to start: MCP enabled plus a host and port.
 */
export function getCopyConfigAvailability(input: McpConfigInput): CopyConfigAvailability {
  if (!input.enabled) return { enabled: false, reason: 'MCP Server 未启用' };
  if (!input.host || !String(input.host).trim()) return { enabled: false, reason: '未配置 Host' };
  if (!Number(input.port)) return { enabled: false, reason: '未配置 Port' };
  return { enabled: true, reason: null };
}