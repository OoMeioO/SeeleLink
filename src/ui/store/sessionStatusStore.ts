/**
 * sessionStatusStore.ts — connection lifecycle state for non-Tailnet
 * terminal/FTP sessions (SSH / Serial / WebSocket / FTP / local shells).
 *
 * Tailnet serial keeps its richer state machine in netSerialStore; this store
 * lets every other session expose the same connecting → connected | error |
 * closed semantics to tabs, pane headers, inspector and status bar.
 */
import { create } from 'zustand';

export type SessionConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error'
  | 'closed';

export interface SessionConnectionStatus {
  state: SessionConnectionState;
  /** User-facing localized message (shown in pane/terminal error block). */
  error?: string;
  /** Raw backend/Node error kept for the 详情 disclosure. */
  detail?: string;
}

interface SessionStatusState {
  statuses: Record<string, SessionConnectionStatus>;
  setStatus: (connId: string, status: SessionConnectionStatus) => void;
  clearStatus: (connId: string) => void;
  resetForTests: () => void;
}

export const useSessionStatusStore = create<SessionStatusState>((set) => ({
  statuses: {},
  setStatus: (connId, status) => set((state) => ({
    statuses: { ...state.statuses, [connId]: status },
  })),
  clearStatus: (connId) => set((state) => {
    if (!(connId in state.statuses)) return state;
    const next = { ...state.statuses };
    delete next[connId];
    return { statuses: next };
  }),
  resetForTests: () => set({ statuses: {} }),
}));

/** Read a session's status snapshot outside React (used by pure models). */
export function getSessionStatus(connId: string | null | undefined): SessionConnectionStatus | undefined {
  if (!connId) return undefined;
  return useSessionStatusStore.getState().statuses[connId];
}

/** Map the store's state names to the shared tab/pane status union. */
export function mapSessionStateToTabStatus(
  state: SessionConnectionState | string | undefined,
): 'connecting' | 'connected' | 'reconnecting' | 'idle' | 'error' | 'closed' {
  switch (state) {
    case 'connected': return 'connected';
    case 'connecting': return 'connecting';
    case 'reconnecting': return 'reconnecting';
    case 'error': return 'error';
    case 'closed': return 'closed';
    default: return 'idle';
  }
}
