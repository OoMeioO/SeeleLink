/**
 * protocolPickerModel.ts — pure protocol catalog + recent-order sorting (N1)
 */
import type { SavedConn } from '../types';

export type ProtocolOptionId =
  | 'ssh' | 'shell' | 'websocket' | 'serial' | 'netserial'
  | 'android' | 'device' | 'ir' | 'ftp';

export interface ProtocolOption {
  id: ProtocolOptionId;
  label: string;
  description: string;
  icon: string;
  badge: string;
}

export const PROTOCOL_OPTIONS: ProtocolOption[] = [
  { id: 'ssh', label: 'SSH', description: '远程终端：主机、端口、用户名与认证', icon: 'terminal', badge: 'ssh' },
  { id: 'shell', label: '本地 Shell', description: 'PowerShell / Zsh / CMD 本地终端', icon: 'terminal', badge: 'device' },
  { id: 'websocket', label: 'WebSocket', description: '连接 ws:// 或 wss:// 终端', icon: 'globe', badge: 'websocket' },
  { id: 'serial', label: '本地串口', description: '端口、波特率（自动探测），8N1', icon: 'cable', badge: 'serial' },
  { id: 'netserial', label: 'Tailnet 串口', description: '网络串口：Device Agent / TCP（需显式配对）', icon: 'network', badge: 'netserial' },
  { id: 'android', label: 'Android 设备', description: 'USB / WiFi / 局域网发现与投屏控制', icon: 'smartphone', badge: 'android' },
  { id: 'device', label: '设备 Agent（局域网）', description: 'HDMI / U 盘 / 串口桥接 / FTP / 网络', icon: 'monitor', badge: 'device' },
  { id: 'ir', label: 'IR 红外', description: '遥控器、指令库与 USB 红外小板', icon: 'tv', badge: 'ir' },
  { id: 'ftp', label: 'FTP', description: '文件浏览、上传与下载队列', icon: 'folder', badge: 'ftp' },
];

export function protocolIdForConnType(type: string): ProtocolOptionId {
  switch (type) {
    case 'ssh': return 'ssh';
    case 'powershell':
    case 'cmd': return 'shell';
    case 'websocket': return 'websocket';
    case 'serial': return 'serial';
    case 'netserial': return 'netserial';
    case 'ftp': return 'ftp';
    default: return 'ssh';
  }
}

/** Derive recently used protocol ids from recent connections (most recent first). */
export function recentProtocolsFromConnections(
  connections: SavedConn[],
  recentConnectionIds?: string[],
): ProtocolOptionId[] {
  const byId = new Map((connections || []).map((c) => [c.id, c]));
  const ordered = recentConnectionIds && recentConnectionIds.length > 0
    ? recentConnectionIds.map((id) => byId.get(id)).filter((c): c is SavedConn => !!c)
    : connections || [];
  const out: ProtocolOptionId[] = [];
  for (const conn of ordered) {
    const id = protocolIdForConnType(conn.type);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** Put recently used protocols first while keeping the catalog order for the rest. */
export function sortProtocolOptions(
  recentProtocols?: ProtocolOptionId[] | string[] | null,
  options: ProtocolOption[] = PROTOCOL_OPTIONS,
): ProtocolOption[] {
  const recent = (recentProtocols || []).filter((id): id is ProtocolOptionId => (
    options.some((o) => o.id === id)
  ));
  const recentSet = new Set(recent);
  const ordered: ProtocolOption[] = [];
  for (const id of recent) {
    const opt = options.find((o) => o.id === id);
    if (opt && !ordered.includes(opt)) ordered.push(opt);
  }
  for (const opt of options) {
    if (!recentSet.has(opt.id)) ordered.push(opt);
  }
  return ordered;
}
