/**
 * transferStore.ts — 全局传输状态(底部状态栏用)
 *
 * FtpPage 把「进行中」的上传/下载同步到这里。这样切到别的页面(FTP 页只是
 * display:none,传输仍在后台跑)时,状态栏还能看到进度,点一下即可跳回 FTP 页。
 * 只有订阅它的小组件会随进度重渲染,不会拖累整个 App 树。
 */
import { create } from 'zustand';

export interface ActiveTransfer {
  connId: string;
  id: string;
  file: string;
  op: 'upload' | 'download';
  sent: number;
  total: number;
}

interface TransferState {
  active: ActiveTransfer[];
  /** 用某会话的最新进行中列表替换它名下的条目 */
  sync: (connId: string, items: ActiveTransfer[]) => void;
  /** 清掉某会话的全部条目(FTP 标签关闭/组件卸载) */
  clear: (connId: string) => void;
}

export const useTransferStore = create<TransferState>((set) => ({
  active: [],
  sync: (connId, items) => set((state) => ({
    active: [...state.active.filter(t => t.connId !== connId), ...items],
  })),
  clear: (connId) => set((state) => ({
    active: state.active.filter(t => t.connId !== connId),
  })),
}));