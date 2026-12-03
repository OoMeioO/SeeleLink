/**
 * androidTabs.ts — Android 会话在线状态同步(纯函数,便于单测)
 *
 * main 进程每秒轮询 `adb devices -l`,设备集合/状态变化时推送给渲染层。
 * 这里把「已打开的 Android 会话」和「当前在线设备」对齐:
 *   - 设备消失 / offline / unauthorized → connected=false,清空截图(不再显示已连接)
 *   - 设备重新出现且 state=device      → connected=true,自动恢复刷新
 *   - 不删除 tab:用户正在看的会话保留,只显示"已断开",回插后自动恢复
 */

export interface AndroidTabLike {
  deviceId: string;
  connected?: boolean;
  screenshot?: string;
}

export interface AdbDeviceLike {
  id: string;
  state: string;
}

/** 返回新的 tabs 数组;无变化时返回原数组(引用不变,避免无谓重渲染) */
export function syncTabsWithDevices<T extends AndroidTabLike>(tabs: T[], devices: AdbDeviceLike[]): T[] {
  const online = new Set((devices || []).filter(d => d && d.state === 'device').map(d => d.id));
  let changed = false;
  const next = tabs.map(t => {
    const isOnline = online.has(t.deviceId);
    const wasOnline = t.connected !== false;
    if (isOnline === wasOnline) return t;
    changed = true;
    return isOnline
      ? { ...t, connected: true }
      : { ...t, connected: false, screenshot: '' };
  });
  return changed ? next : tabs;
}