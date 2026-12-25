/**
 * irLogStore.ts — IR 发送记录(Inspector「发送记录」标签数据源)
 *
 * IR 遥控器(USB 红外小板 / 经典 IR 设备)每次发送后写一条记录,
 * Inspector 按 session.connId 读取最近条目。仅保存在内存中,重启清空。
 */
import { create } from 'zustand';

export interface IrLogEntry {
  time: string;
  text: string;
}

interface IrLogState {
  logs: Record<string, IrLogEntry[]>;
  add: (connId: string, text: string) => void;
  clear: (connId?: string) => void;
  resetForTests: () => void;
}

const MAX_ENTRIES = 50;

function formatTime(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export const useIrLogStore = create<IrLogState>((set) => ({
  logs: {},
  add: (connId, text) => {
    if (!connId || !text) return;
    set((state) => {
      const prev = state.logs[connId] || [];
      const next = [...prev, { time: formatTime(), text }].slice(-MAX_ENTRIES);
      return { logs: { ...state.logs, [connId]: next } };
    });
  },
  clear: (connId) => set((state) => {
    if (connId === undefined) return { logs: {} };
    if (!(connId in state.logs)) return state;
    const next = { ...state.logs };
    delete next[connId];
    return { logs: next };
  }),
  resetForTests: () => set({ logs: {} }),
}));
