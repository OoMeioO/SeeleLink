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

export interface IntegrationErrorDisplay {
  /** Localized, actionable message for Settings → 集成. */
  message: string;
  /** Action to highlight in the card (e.g. regenerate token). */
  action?: 'regenerate-token';
  /** Original backend error kept for details. */
  detail: string;
}

/**
 * M-3: translate raw English keychain / bind errors from WebBridge/Control/MCP
 * into Chinese copy with a concrete next action.
 */
export function describeIntegrationError(raw: unknown, service: 'webBridge' | 'mcp' | 'control' = 'webBridge'): IntegrationErrorDisplay | null {
  const detail = typeof raw === 'string' ? raw.trim() : (raw instanceof Error ? raw.message.trim() : '');
  if (!detail) return null;
  const lower = detail.toLowerCase();
  if (/os keychain migration failed|token unavailable/.test(lower)) {
    return {
      message: '密钥库迁移失败，无法读取已保存的 Token。请点击下方「重置」生成新 Token，或重新输入后保存。',
      action: 'regenerate-token',
      detail,
    };
  }
  if (/refuses non-loopback bind without explicit opt-in/.test(lower)) {
    return {
      message: '当前配置尝试监听非本机地址，但未显式允许远程访问。请将主机改回 127.0.0.1，或在 config.yaml 中设置 allowRemote=true。',
      detail,
    };
  }
  if (/requires a strong token/.test(lower)) {
    return {
      message: '远程访问需要至少 24 位的强 Token，请先在下方「Token 配置」设置强 Token。',
      detail,
    };
  }
  if (/port must be an integer/.test(lower)) {
    return { message: '端口无效：请填写 1–65535 之间的整数。', detail };
  }
  if (/host is empty/.test(lower)) {
    return { message: '主机地址为空，请检查服务的主机配置。', detail };
  }
  if (/token must be at least|token.*too short/.test(lower)) {
    return { message: 'Token 长度不足：本机访问至少 8 位，远程访问至少 24 位。', detail };
  }
  if (/failed to start/.test(lower)) {
    const label = service === 'webBridge' ? 'WebBridge' : service === 'mcp' ? 'MCP Server' : 'Control API';
    return { message: `${label} 启动失败，请检查上方配置后重试。`, detail };
  }
  if (/[\u4e00-\u9fff]/.test(detail)) {
    return { message: detail, detail };
  }
  const label = service === 'webBridge' ? 'WebBridge' : service === 'mcp' ? 'MCP Server' : 'Control API';
  return { message: `${label} 配置异常：${detail}`, detail };
}
