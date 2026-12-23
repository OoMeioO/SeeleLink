/**
 * netSerialSessionModel.ts — pure Tailnet serial pane summary (N2)
 *
 * Keeps the same state/error/reconnect wording as NetSerialStatusBar
 * (`describeNetSerialState`, `describeNetSerialError`, retry countdown) so the
 * pane header + Inspector show consistent, token-redacted information.
 */
import type { SavedConn, SerialConnectionStatus } from '../types';
import {
  NET_SERIAL_RECONNECT_NOTE,
  NET_SERIAL_TRANSPORT_LABELS,
  computeRetryRemainingMs,
  describeNetSerialError,
  describeNetSerialState,
  formatNetSerialEndpoint,
  formatRetryDelay,
} from '../netSerialLogic';

export type NetSerialTone = 'idle' | 'info' | 'success' | 'warning' | 'error';

export interface NetSerialPaneSummary {
  state: string;
  stateLabel: string;
  tone: NetSerialTone;
  transport: 'tcp' | 'agent';
  transportLabel: string;
  host: string;
  port: number | string | null;
  endpoint: string;
  device: string;
  baud: string | number;
  reconnectEnabled: boolean;
  reconnectNote: string;
  active: boolean;
  canConnect: boolean;
  waitingRetry: boolean;
  retryAttempt: number;
  retryText: string;
  errorHint: string;
  errorCode: string;
  errorRetryable: boolean;
}

export interface BuildNetSerialSummaryInput {
  conn?: Partial<SavedConn> | null;
  status?: SerialConnectionStatus | null;
  statusAt?: number;
  token?: string;
  now?: number;
}

export function buildNetSerialPaneSummary(input: BuildNetSerialSummaryInput): NetSerialPaneSummary {
  const conn = input.conn || {};
  const status = input.status || null;
  const state = status?.state || 'idle';
  const stateDisplay = describeNetSerialState(state);
  const tone = (stateDisplay.tone === 'info' ? 'info' : stateDisplay.tone) as NetSerialTone;
  const transport: 'tcp' | 'agent' = conn.serialTransport === 'tcp' ? 'tcp' : 'agent';
  const host = conn.serialHost || conn.host || status?.host || '';
  const port = conn.serialTcpPort ?? status?.tcpPort ?? (conn.port ? Number(conn.port) || conn.port : null);
  const endpoint = status?.endpoint || formatNetSerialEndpoint(host, port ?? '');
  const device = (transport === 'agent' && (conn.serialDevice || status?.device)) || '';
  const baud = status?.baudRate ?? conn.baudRate ?? '—';
  const reconnectEnabled = conn.serialReconnect !== false;
  const secrets = input.token ? [input.token] : [];
  const errorHint = status?.lastError ? describeNetSerialError(status.lastError, secrets) : '';
  const waitingRetry = state === 'reconnecting' && status?.nextRetryMs != null;
  const remainingMs = computeRetryRemainingMs(status?.nextRetryMs, (input.now ?? Date.now()) - (input.statusAt || 0));
  let retryText = '';
  if (waitingRetry) {
    const attempt = status?.reconnectAttempt || 1;
    retryText = `第 ${attempt} 次重试${remainingMs != null ? ` · 下次重试 ${formatRetryDelay(remainingMs)} 后` : ' · 等待重试'}`;
  }
  const active = state === 'ready' || state === 'connecting' || state === 'reconnecting';
  const canConnect = state === 'closed' || state === 'error' || state === 'idle';
  return {
    state,
    stateLabel: stateDisplay.label,
    tone,
    transport,
    transportLabel: NET_SERIAL_TRANSPORT_LABELS[transport],
    host,
    port,
    endpoint,
    device,
    baud,
    reconnectEnabled,
    reconnectNote: NET_SERIAL_RECONNECT_NOTE,
    active,
    canConnect,
    waitingRetry,
    retryAttempt: status?.reconnectAttempt || 1,
    retryText,
    errorHint,
    errorCode: status?.lastError?.code || '',
    errorRetryable: !!status?.lastError?.retryable,
  };
}
