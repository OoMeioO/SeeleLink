/**
 * servicesModel.ts — integration service cards / GlobalBar D14 capsule model (N3)
 */
import type { ServiceCapsuleItem } from './globalBarModel';

export type ServiceId = 'control-api' | 'mcp-server' | 'web-bridge';

export interface ServiceConfigInput {
  enabled?: boolean | null;
  host?: string | null;
  port?: number | string | null;
  listening?: boolean | null;
  running?: boolean | null;
  remote?: boolean | null;
  hasToken?: boolean | null;
  tokenSet?: boolean | null;
  lanIp?: string | null;
}

export interface ServicesSnapshot {
  control?: ServiceConfigInput | null;
  mcp?: ServiceConfigInput | null;
  webBridge?: ServiceConfigInput | null;
}

export type ServiceHealth = 'running' | 'enabled' | 'disabled' | 'error';

export interface ServiceCardModel {
  id: ServiceId;
  name: string;
  enabled: boolean;
  running: boolean;
  health: ServiceHealth;
  healthLabel: string;
  address: string;
  tokenConfigured: boolean;
}

function normalizePort(value: number | string | null | undefined, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function serviceHealthLabel(health: ServiceHealth): string {
  switch (health) {
    case 'running': return '运行中';
    case 'enabled': return '已启用';
    case 'disabled': return '已关闭';
    case 'error': return '异常';
  }
}

function buildCard(
  id: ServiceId,
  name: string,
  input: ServiceConfigInput | null | undefined,
  fallbackHost: string,
  fallbackPort: number,
  addressOf: (host: string, port: number, input: ServiceConfigInput) => string,
): ServiceCardModel {
  const cfg = input || {};
  const enabled = cfg.enabled === true;
  const running = enabled && (cfg.running !== false) && (cfg.listening !== false);
  const health: ServiceHealth = !enabled
    ? 'disabled'
    : (cfg.running === false || cfg.listening === false)
      ? 'error'
      : running ? 'running' : 'enabled';
  const host = (cfg.host && String(cfg.host).trim()) || fallbackHost;
  const port = normalizePort(cfg.port, fallbackPort);
  return {
    id,
    name,
    enabled,
    running,
    health,
    healthLabel: serviceHealthLabel(health),
    address: addressOf(host, port, cfg),
    tokenConfigured: !!(cfg.hasToken ?? cfg.tokenSet),
  };
}

/** Build service cards for Settings → 集成 (and status dots). */
export function buildServiceCards(snapshot: ServicesSnapshot): ServiceCardModel[] {
  const s = snapshot || {};
  return [
    buildCard('control-api', 'Control API', s.control, '127.0.0.1', 9380, (host, port) => `${host}:${port}`),
    buildCard('mcp-server', 'MCP Server', s.mcp, '127.0.0.1', 9381, (host, port) => `${host}:${port}`),
    buildCard('web-bridge', 'WebBridge', s.webBridge, '127.0.0.1', 9383, (host, port, cfg) => {
      const remote = cfg.remote === true && cfg.lanIp;
      return `http://${remote ? cfg.lanIp : host}:${port}/`;
    }),
  ];
}

/** D14: capsule items for enabled services only (GlobalBar hides when empty). */
export function buildServiceCapsules(snapshot: ServicesSnapshot): ServiceCapsuleItem[] {
  return buildServiceCards(snapshot)
    .filter((c) => c.enabled)
    .map((c) => ({
      id: c.id,
      name: c.name,
      enabled: c.enabled,
      running: c.running,
    }));
}

/** Map App config state (controlCfg / mcpCfg / webBridge public config) to snapshot. */
export function snapshotFromAppConfigs(input: {
  control?: { enabled?: boolean; host?: string; port?: number | string } | null;
  mcp?: { enabled?: boolean; host?: string; port?: number | string; listening?: boolean; tokenSet?: boolean } | null;
  webBridge?: { enabled?: boolean; host?: string; port?: number | string; listening?: boolean; remote?: boolean; hasToken?: boolean; tokenSet?: boolean; lanIp?: string } | null;
}): ServicesSnapshot {
  return {
    control: input.control
      ? { enabled: input.control.enabled, host: input.control.host, port: input.control.port }
      : null,
    mcp: input.mcp
      ? {
          enabled: input.mcp.enabled,
          host: input.mcp.host,
          port: input.mcp.port,
          listening: input.mcp.listening,
          tokenSet: input.mcp.tokenSet,
        }
      : null,
    webBridge: input.webBridge
      ? {
          enabled: input.webBridge.enabled,
          host: input.webBridge.host,
          port: input.webBridge.port,
          listening: input.webBridge.listening,
          remote: input.webBridge.remote,
          hasToken: input.webBridge.hasToken,
          tokenSet: input.webBridge.tokenSet,
          lanIp: input.webBridge.lanIp,
        }
      : null,
  };
}
