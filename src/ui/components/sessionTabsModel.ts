/**
 * sessionTabsModel.ts — pure data model for SessionTabs (N1)
 */
import type { WorkSession } from '../store/workspaceStore';
import {
  connectionBadgeKey,
  connectionIconKey,
  connectionKindLabel,
  sessionEndpoint,
} from '../connectionFormat';

export type SessionTabStatus = 'connected' | 'reconnecting' | 'idle' | 'error' | 'closed';

export interface SessionTabItem {
  key: string;
  kind: WorkSession['kind'];
  title: string;
  endpoint: string;
  kindLabel: string;
  badge: string;
  icon: string;
  status: SessionTabStatus;
  unread: boolean;
  active: boolean;
}

export interface BuildSessionTabsInput {
  sessions: WorkSession[];
  activeKey?: string | null;
  netSerialStatuses?: Record<string, { state?: string } | undefined> | null;
  unread?: Record<string, boolean> | null;
}

export function sessionTabStatus(
  sess: WorkSession,
  netSerialStatuses?: Record<string, { state?: string } | undefined> | null,
): SessionTabStatus {
  if (sess.kind === 'netserial') {
    const state = netSerialStatuses?.[sess.connId]?.state;
    if (state === 'ready') return 'connected';
    if (state === 'connecting' || state === 'reconnecting') return 'reconnecting';
    if (state === 'error') return 'error';
    if (state === 'closed') return 'closed';
    return 'idle';
  }
  if (sess.kind === 'device' || sess.kind === 'android' || sess.kind === 'ir') return 'connected';
  return 'connected';
}

export function buildSessionTabs(input: BuildSessionTabsInput): SessionTabItem[] {
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const activeKey = input.activeKey || null;
  return sessions.map((sess) => {
    const active = sess.key === activeKey;
    return {
      key: sess.key,
      kind: sess.kind,
      title: sess.title || sess.conn?.name || sess.key,
      endpoint: sessionEndpoint(sess),
      kindLabel: connectionKindLabel(sess.kind),
      badge: connectionBadgeKey(sess.kind),
      icon: connectionIconKey(sess.kind),
      status: sessionTabStatus(sess, input.netSerialStatuses),
      unread: !active && !!input.unread?.[sess.key],
      active,
    };
  });
}

export function sessionStatusLabel(status: SessionTabStatus): string {
  switch (status) {
    case 'connected': return '已连接';
    case 'reconnecting': return '重连中';
    case 'idle': return '未连接';
    case 'error': return '连接失败';
    case 'closed': return '已断开';
  }
}
