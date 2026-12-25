/**
 * 默认画质迁移单测(0.1.6: 默认 1080p30 高清 hd)
 *
 * - 旧版只在用户手动切换时才写 `seelelink-android-quality`;
 * - 升级后未手动改过(无键/非法值) → 新默认 hd(1920×1080/30fps/6M);
 * - 手动选过(smooth/hd/high) → 保留原值, 不被迁移覆盖。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

function stubStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  const storage = {
    getItem: vi.fn((k: string) => (data.has(k) ? data.get(k)! : null)),
    setItem: vi.fn((k: string, v: string) => { data.set(k, v); }),
    removeItem: vi.fn((k: string) => { data.delete(k); }),
  };
  vi.stubGlobal('localStorage', storage);
  return { data, storage };
}

describe('androidStore 默认画质 1080p30 与迁移', () => {
  beforeEach(() => { vi.resetModules(); });

  it('resolveStreamQuality: 缺省/非法 → hd; 显式选择保留', async () => {
    stubStorage();
    const mod = await import('../../src/ui/store/androidStore');
    expect(mod.DEFAULT_STREAM_QUALITY).toBe('hd');
    expect(mod.resolveStreamQuality(null)).toBe('hd');
    expect(mod.resolveStreamQuality(undefined)).toBe('hd');
    expect(mod.resolveStreamQuality('')).toBe('hd');
    expect(mod.resolveStreamQuality('bogus')).toBe('hd');
    expect(mod.resolveStreamQuality('smooth')).toBe('smooth');
    expect(mod.resolveStreamQuality('hd')).toBe('hd');
    expect(mod.resolveStreamQuality('high')).toBe('high');
    const hd = mod.ANDROID_STREAM_PRESETS.hd;
    expect(hd).toMatchObject({ maxSize: 1920, maxFps: 30, videoBitRate: 6000000 });
  });

  it('未手动改过画质的旧用户(无键)升级后使用 hd', async () => {
    stubStorage();
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    expect(useAndroidStore.getState().streamQuality).toBe('hd');
  });

  it('手动选过 smooth 的用户升级后保留 smooth', async () => {
    stubStorage({ 'seelelink-android-quality': 'smooth' });
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    expect(useAndroidStore.getState().streamQuality).toBe('smooth');
  });

  it('setStreamQuality 持久化, 下次启动读取到用户选择', async () => {
    const { data, storage } = stubStorage();
    const mod1 = await import('../../src/ui/store/androidStore');
    mod1.useAndroidStore.getState().setStreamQuality('high');
    expect(storage.setItem).toHaveBeenCalledWith('seelelink-android-quality', 'high');
    expect(data.get('seelelink-android-quality')).toBe('high');
    expect(mod1.useAndroidStore.getState().streamQuality).toBe('high');

    vi.resetModules();
    stubStorage({ 'seelelink-android-quality': 'high' });
    const mod2 = await import('../../src/ui/store/androidStore');
    expect(mod2.useAndroidStore.getState().streamQuality).toBe('high');
  });

  it('默认启动投屏按 hd 1080p30/6M 传参', async () => {
    stubStorage();
    const androidStreamStart = vi.fn(async () => ({ ok: true, width: 1920, height: 1080, deviceName: 'VIDAA_TV', mode: 'screenrecord' }));
    const androidStreamStop = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('window', { electronAPI: { androidStreamStart, androidStreamStop } });
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    useAndroidStore.setState({
      tabs: [{ id: 't1', deviceId: '192.0.2.10:5555', connected: true, screenshot: '', streaming: false } as any],
    });
    await useAndroidStore.getState().startStream('t1');
    expect(androidStreamStart).toHaveBeenCalledWith('192.0.2.10:5555', { maxSize: 1920, maxFps: 30, videoBitRate: 6000000 });
    expect(useAndroidStore.getState().tabs[0].streamQuality).toBe('hd');
  });
});
