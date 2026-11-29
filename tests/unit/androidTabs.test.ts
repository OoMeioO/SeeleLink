/**
 * Android 会话在线状态同步单测(纯函数)
 *
 * 覆盖用户要求:
 *  - adb 设备掉了 → 对应会话立即断开(connected=false),不再显示已连接
 *  - 设备回插/恢复 → 自动恢复 connected=true
 *  - offline / unauthorized 也算断开
 *  - 无关设备变化不影响其它会话
 */
import { describe, it, expect } from 'vitest';
import { syncTabsWithDevices, type AndroidTabLike } from '../../src/ui/store/androidTabs';

const tab = (deviceId: string, extra: Partial<AndroidTabLike> = {}): AndroidTabLike & { id: string } => ({
  id: 'tab-' + deviceId, deviceId, connected: true, screenshot: 'BASE64', ...extra,
});

describe('syncTabsWithDevices', () => {
  it('设备消失 → 断开并清空截图', () => {
    const tabs = [tab('192.0.2.10:5555')];
    const out = syncTabsWithDevices(tabs, []);
    expect(out[0].connected).toBe(false);
    expect(out[0].screenshot).toBe('');
  });

  it('设备回插(state=device) → 自动恢复连接', () => {
    const tabs = [tab('192.0.2.10:5555', { connected: false, screenshot: '' })];
    const out = syncTabsWithDevices(tabs, [{ id: '192.0.2.10:5555', state: 'device' }]);
    expect(out[0].connected).toBe(true);
  });

  it('offline / unauthorized 视为断开', () => {
    const tabs = [tab('usb-1'), tab('usb-2')];
    const out = syncTabsWithDevices(tabs, [
      { id: 'usb-1', state: 'offline' },
      { id: 'usb-2', state: 'unauthorized' },
    ]);
    expect(out.every(t => t.connected === false)).toBe(true);
  });

  it('无变化时返回原数组(引用不变,避免无谓重渲染)', () => {
    const tabs = [tab('usb-1')];
    const out = syncTabsWithDevices(tabs, [{ id: 'usb-1', state: 'device' }]);
    expect(out).toBe(tabs);
  });

  it('只影响对应设备,其它会话保持原状', () => {
    const a = tab('a');
    const b = tab('b');
    const out = syncTabsWithDevices([a, b], [{ id: 'a', state: 'device' }]);
    expect(out[0]).toBe(a);
    expect(out[1].connected).toBe(false);
  });
});