/**
 * Android USB 连接单测
 *
 * 回归:USB 设备没有 IP,旧 connect() 直接报"设备没有 IP 地址",
 * 导致 USB 调试设备完全打不开。现在 USB 应直接用 adb serial 开会话。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const USB_ID = '6P6TVOGMJB75EYTC';
const DEVICES_OUT = `List of devices attached\n${USB_ID}\tdevice product:TestTV model:TestTV device:MTK0000 transport_id:41\n`;

function mockApi(devicesOut = DEVICES_OUT) {
  const execAdb = vi.fn(async (args: string[]) => {
    let stdout = '';
    if (args[0] === 'devices') stdout = devicesOut;
    else if (args[0] === '-s' && args[2] === 'shell' && args[3] === 'getprop') {
      if (args[4] === 'ro.product.model') stdout = 'TestTV\n';
      else if (args[4] === 'ro.product.manufacturer') stdout = 'TestVendor\n';
      else if (args[4] === 'ro.build.version.release') stdout = '14\n';
    }
    return { ok: true, stdout, stderr: '', code: 0 };
  });
  const execAdbScreenshot = vi.fn(async () => ({ ok: true, screenshot: 'BASE64' }));
  vi.stubGlobal('window', { electronAPI: { execAdb, execAdbScreenshot } });
  return { execAdb, execAdbScreenshot };
}

describe('androidStore USB 连接', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });

  it('USB 设备直接用 serial 开会话,不走 adb connect', async () => {
    const { execAdb, execAdbScreenshot } = mockApi();
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');

    await useAndroidStore.getState().connect({
      id: USB_ID,
      type: 'usb',
      status: 'connected',
      model: 'TestTV',
    } as any);

    const s = useAndroidStore.getState();
    expect(s.error).toBe('');
    expect(s.tabs).toHaveLength(1);
    expect(s.tabs[0].deviceId).toBe(USB_ID);
    expect(s.tabs[0].device.type).toBe('usb');
    expect(s.tabs[0].connected).toBe(true);
    expect(s.tabs[0].screenshot).toBe('BASE64');
    expect(execAdbScreenshot).toHaveBeenCalledWith(USB_ID);
    expect(execAdb.mock.calls.some((c) => c[0]?.[0] === 'connect')).toBe(false);
  });

  it('USB unauthorized 时报明确错误,不建会话', async () => {
    mockApi(`List of devices attached\n${USB_ID}\tunauthorized\n`);
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');

    await useAndroidStore.getState().connect({ id: USB_ID, type: 'usb', status: 'connected' } as any);

    const s = useAndroidStore.getState();
    expect(s.tabs).toHaveLength(0);
    expect(s.error).toContain('未授权');
  });

  it('重复点击已连接的设备只切 tab,不重复建会话', async () => {
    mockApi();
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    const dev = { id: USB_ID, type: 'usb', status: 'connected' } as any;

    await useAndroidStore.getState().connect(dev);
    await useAndroidStore.getState().connect(dev);

    expect(useAndroidStore.getState().tabs).toHaveLength(1);
  });

  it('手动 IP 连接失败时写入错误并保留输入 (MED-02)', async () => {
    const execAdb = vi.fn(async (args: string[]) => {
      if (args[0] === 'connect') return { ok: true, stdout: 'failed to connect\n', stderr: '', code: 0 };
      if (args[0] === 'devices') return { ok: true, stdout: `List of devices attached\n${USB_ID}\tdevice\n`, stderr: '', code: 0 };
      return { ok: true, stdout: '', stderr: '', code: 0 };
    });
    vi.stubGlobal('window', { electronAPI: { execAdb } });
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');

    useAndroidStore.getState().setManualIp('192.0.2.1:5555');
    await useAndroidStore.getState().manualConnect();

    const s = useAndroidStore.getState();
    expect(s.tabs).toHaveLength(0);
    expect(s.error).toContain('连接失败');
    expect(s.error).not.toMatch(/连接失败[:：]\s*连接失败/);
    expect(s.manualIp).toBe('192.0.2.1:5555');
    expect(execAdb.mock.calls.some((c) => c[0]?.[0] === 'connect' && c[0]?.[1] === '192.0.2.1:5555')).toBe(true);
  });

  it('同一设备连点/并发 connect 不会创建重复 tab', async () => {
    const { execAdbScreenshot } = mockApi();
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');

    const p1 = useAndroidStore.getState().connect({ id: USB_ID, type: 'usb', status: 'connected', model: 'TestTV' } as any);
    const p2 = useAndroidStore.getState().connect({ id: USB_ID, type: 'usb', status: 'connected', model: 'TestTV' } as any);
    await Promise.all([p1, p2]);

    const s = useAndroidStore.getState();
    expect(s.tabs).toHaveLength(1);
    expect(s.tabs[0].deviceId).toBe(USB_ID);
    expect(execAdbScreenshot).toHaveBeenCalledTimes(1);
  });
})
