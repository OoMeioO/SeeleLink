/**
 * Android 投屏启动/停止竞态单测
 *
 * 覆盖实际踩过的坑:
 *  - AndroidPage 的 effect 在 streaming 变 true 前会重复触发 startStream,
 *    第二次 start 会先把第一次的 scrcpy server stop 掉,导致 TV 编码器争用
 *    (MediaCodec$CodecException) / 连接异常。
 *  - 启动过程中用户关掉实时投屏/切走页面,迟到的启动结果不能把 streaming 写回 true。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Deferred = { promise: Promise<any>; resolve: (v: any) => void };

function deferred(): Deferred {
  let resolve!: (v: any) => void;
  const promise = new Promise<any>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('androidStore startStream 竞态', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    });
  });

  it('并发 startStream 只调用一次 androidStreamStart', async () => {
    const start = deferred();
    const androidStreamStart = vi.fn(() => start.promise);
    const androidStreamStop = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('window', { electronAPI: { androidStreamStart, androidStreamStop } });

    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    useAndroidStore.setState({
      tabs: [{ id: 't1', deviceId: '192.0.2.10:5555', connected: true, screenshot: '', streaming: false } as any],
    });

    const p1 = useAndroidStore.getState().startStream('t1');
    const p2 = useAndroidStore.getState().startStream('t1');

    expect(androidStreamStart).toHaveBeenCalledTimes(1);
    start.resolve({ ok: true, width: 1280, height: 720, deviceName: 'TV' });
    await Promise.all([p1, p2]);

    const tab = useAndroidStore.getState().tabs[0] as any;
    expect(tab.streaming).toBe(true);
    expect(tab.streamError).toBeUndefined();
  });

  it('启动过程中 stopStream:迟到的启动结果不会把 streaming 写回 true', async () => {
    const start = deferred();
    const androidStreamStart = vi.fn(() => start.promise);
    const androidStreamStop = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('window', { electronAPI: { androidStreamStart, androidStreamStop } });

    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    useAndroidStore.setState({
      tabs: [{ id: 't1', deviceId: '192.0.2.10:5555', connected: true, screenshot: '', streaming: false } as any],
    });

    const p = useAndroidStore.getState().startStream('t1');
    await useAndroidStore.getState().stopStream('t1');
    start.resolve({ ok: true, width: 1280, height: 720, deviceName: 'TV' });
    await p;

    const tab = useAndroidStore.getState().tabs[0] as any;
    expect(tab.streaming).toBe(false);
    // stopStream 一次 + 迟到结果清理一次
    expect(androidStreamStop).toHaveBeenCalled();
  });

  it('按画质预设传参并记录兼容投屏模式', async () => {
    const androidStreamStart = vi.fn(async () => ({
      ok: true, width: 1280, height: 720, deviceName: 'VIDAA_TV', mode: 'screenrecord',
    }));
    const androidStreamStop = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('window', { electronAPI: { androidStreamStart, androidStreamStop } });

    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    useAndroidStore.setState({
      tabs: [{ id: 't1', deviceId: '192.0.2.10:5555', connected: true, screenshot: '', streaming: false } as any],
      streamQuality: 'smooth',
    });

    await useAndroidStore.getState().startStream('t1');
    expect(androidStreamStart).toHaveBeenCalledWith('192.0.2.10:5555', {
      maxSize: 1280, maxFps: 30, videoBitRate: 4000000,
    });
    let tab = useAndroidStore.getState().tabs[0] as any;
    expect(tab.streamMode).toBe('screenrecord');
    expect(tab.streamQuality).toBe('smooth');

    useAndroidStore.setState({
      tabs: [{ id: 't1', deviceId: '192.0.2.10:5555', connected: true, screenshot: '', streaming: false } as any],
    });
    useAndroidStore.getState().setStreamQuality('high');
    await useAndroidStore.getState().startStream('t1');
    expect(androidStreamStart).toHaveBeenLastCalledWith('192.0.2.10:5555', {
      maxSize: 1920, maxFps: 60, videoBitRate: 8000000,
    });
  });

  it('启动中切画质: 迟到的旧 start 结果不会停掉新会话, 也不会覆盖新状态', async () => {
    const first = deferred();
    const second = deferred();
    let call = 0;
    const androidStreamStart = vi.fn(() => {
      call += 1;
      return call === 1 ? first.promise : second.promise;
    });
    const androidStreamStop = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('window', { electronAPI: { androidStreamStart, androidStreamStop } });

    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    useAndroidStore.setState({
      tabs: [{ id: 't1', deviceId: '192.0.2.10:5555', connected: true, screenshot: '', streaming: false } as any],
      streamQuality: 'smooth',
    });

    const p1 = useAndroidStore.getState().startStream('t1');
    await useAndroidStore.getState().stopStream('t1');
    useAndroidStore.getState().setStreamQuality('hd');
    const p2 = useAndroidStore.getState().startStream('t1');
    expect(androidStreamStart).toHaveBeenCalledTimes(2);

    second.resolve({ ok: true, width: 1920, height: 1080, deviceName: 'TV', mode: 'screenrecord' });
    await p2;
    let tab = useAndroidStore.getState().tabs[0] as any;
    expect(tab.streaming).toBe(true);
    expect(tab.streamQuality).toBe('hd');

    // 旧启动迟到返回: 不得把新会话 stop 掉, 也不得覆盖 streaming/画质
    first.resolve({ ok: true, width: 1280, height: 720, deviceName: 'TV', mode: 'screenrecord' });
    await p1;
    tab = useAndroidStore.getState().tabs[0] as any;
    expect(tab.streaming).toBe(true);
    expect(tab.streamQuality).toBe('hd');
    // stopStream 自己发的一次 stop, 迟到结果不应再额外发 stop
    expect(androidStreamStop).toHaveBeenCalledTimes(1);
  });
})
