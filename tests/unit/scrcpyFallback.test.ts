/**
 * scrcpy → screenrecord 兼容回退 + 控制兜底单测。
 *
 * 背景: Hisense VIDAA Android 11 上 scrcpy server 在 MediaCodec 构造时因
 * sys.his.mm.appname 属性写入失败而崩溃; 主进程自动回退到 screenrecord
 * 原始 H.264 (Annex B) + control-only scrcpy / adb input。
 */
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import path from 'path';

const require = createRequire(import.meta.url);
const { AnnexBParser, nalType, isFirstSliceOfFrame } = require('../../electron/scrcpy/annexb.cjs');
const { AdbInputController, parseWmSize, escapeInputText } = require('../../electron/scrcpy/adb-input.cjs');
const { ScrcpyManager } = require('../../electron/scrcpy/session.cjs');
const { computeVideoSize } = require('../../electron/scrcpy/screenrecord.cjs');

function nal(headerHex: string, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from('00000001' + headerHex, 'hex'), payload]);
}

describe('AnnexBParser (screenrecord raw H.264)', () => {
  // SPS 0x67 42 00 1f + PPS 0x68 ..., IDR slice (first_mb=0), P slice (first_mb=0)
  const sps = nal('67', Buffer.from('42001f8d8d602802dd21010101400000fa4000753003c2211b8000', 'hex'));
  const pps = nal('68', Buffer.from('ca43c800', 'hex'));
  const idr = nal('65', Buffer.from('88', 'hex'));
  const p1 = nal('41', Buffer.from('9a', 'hex'));
  const p2 = nal('41', Buffer.from('9a', 'hex'));
  const stream = Buffer.concat([sps, pps, idr, p1, p2]);

  it('classifies NAL types and first_mb_in_slice', () => {
    expect(nalType(sps)).toBe(7);
    expect(nalType(pps)).toBe(8);
    expect(nalType(idr)).toBe(5);
    expect(isFirstSliceOfFrame(idr)).toBe(true);
    // 0x00 payload MSB=0 -> first_mb_in_slice != 0 (same frame continuation)
    expect(isFirstSliceOfFrame(nal('41', Buffer.from([0x00])))).toBe(false);
  });

  it('emits config once and groups NALs into key/delta frames even across chunks', () => {
    const configs: Buffer[] = [];
    const frames: Array<{ keyframe: boolean; data: Buffer; pts: number }> = [];
    const p = new AnnexBParser({
      onConfig: (c: Buffer) => configs.push(c),
      onFrame: (f: any) => frames.push(f),
    });
    for (let i = 0; i < stream.length; i += 3) p.push(stream.subarray(i, i + 3));
    p.flush();
    expect(configs).toHaveLength(1);
    // parser normalizes start codes to 3 bytes and trims trailing zero padding
    expect(configs[0].includes(Buffer.from('6742001f', 'hex'))).toBe(true);
    expect(configs[0].includes(Buffer.from('68ca43c8', 'hex'))).toBe(true);
    expect(frames).toHaveLength(3);
    expect(frames[0].keyframe).toBe(true);
    expect(frames[1].keyframe).toBe(false);
    expect(frames[2].keyframe).toBe(false);
    expect(frames[0].pts).toBeLessThan(frames[1].pts);
    expect(frames[1].pts).toBeLessThan(frames[2].pts);
  });

  it('keeps multi-slice NALs in the same access unit', () => {
    const cont = nal('41', Buffer.from([0x00, 0x11]));
    const p = new AnnexBParser({ onFrame: (f: any) => frames.push(f) });
    const frames: any[] = [];
    p.push(Buffer.concat([idr, cont, p1]));
    p.flush();
    expect(frames).toHaveLength(2);
    expect(frames[0].data.includes(Buffer.from('410011', 'hex'))).toBe(true);
    expect(frames[0].keyframe).toBe(true);
  });
});

describe('AdbInputController', () => {
  function makeController(screenSize: any = { width: 1920, height: 1080 }) {
    const calls: string[][] = [];
    const execFileImpl = (file: string, args: string[], _opts: any, cb: any) => {
      calls.push([file, ...args]);
      process.nextTick(() => cb(null, '', ''));
    };
    const ctrl = new AdbInputController({
      adbPath: 'adb',
      serial: '192.168.1.50:5555',
      screenSize,
      execFileImpl,
    });
    return { ctrl, calls };
  }

  it('parses wm size (Override wins over Physical)', () => {
    expect(parseWmSize('Physical size: 1920x1080\n')).toEqual({ width: 1920, height: 1080 });
    expect(parseWmSize('Physical size: 1920x1080\nOverride size: 1280x720\n')).toEqual({ width: 1280, height: 720 });
    expect(parseWmSize('garbage')).toBeNull();
  });

  it('maps tap coordinates from video size to device screen size', async () => {
    const { ctrl, calls } = makeController();
    await ctrl.handle({ type: 'touch', action: 0, x: 640, y: 360, width: 1280, height: 720 });
    await ctrl.handle({ type: 'touch', action: 1, x: 640, y: 360, width: 1280, height: 720 });
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(-4)).toEqual(['input', 'tap', '960', '540']);
  });

  it('coalesces drag into one swipe', async () => {
    const { ctrl, calls } = makeController();
    await ctrl.handle({ type: 'touch', action: 0, x: 100, y: 100, width: 1280, height: 720 });
    await ctrl.handle({ type: 'touch', action: 2, x: 600, y: 100, width: 1280, height: 720 });
    await ctrl.handle({ type: 'touch', action: 1, x: 600, y: 100, width: 1280, height: 720 });
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(-7)).toEqual(['input', 'swipe', '150', '150', '900', '150', '200']);
    expect(Number(calls[0][calls[0].length - 1])).toBeGreaterThanOrEqual(50);
  });

  it('sends keyevent only on action DOWN (renderer sends DOWN+UP)', async () => {
    const { ctrl, calls } = makeController();
    await ctrl.handle({ type: 'key', action: 0, keycode: 20 });
    await ctrl.handle({ type: 'key', action: 1, keycode: 20 });
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(-3)).toEqual(['input', 'keyevent', '20']);
  });

  it('escapes text for input text', () => {
    expect(escapeInputText('a b')).toBe('a%sb');
    expect(escapeInputText('x;rm -rf')).toBe('xrm%s-rf');
  });
});

describe('ScreenRecordSession helpers', () => {
  it('computes even H.264 video size bounded by maxSize', () => {
    expect(computeVideoSize({ width: 1920, height: 1080 }, 1280)).toEqual({ width: 1280, height: 720 });
    expect(computeVideoSize({ width: 1920, height: 1080 }, 1920)).toEqual({ width: 1920, height: 1080 });
    expect(computeVideoSize({ width: 1921, height: 1081 }, 0)).toEqual({ width: 1920, height: 1080 });
  });
});

describe('ScrcpyManager fallback', () => {
  const SERVER = path.resolve(__dirname, '../../vendor/scrcpy/scrcpy-server');
  class FakeSession extends EventEmitter {
    info: any = null;
    startResult: any;
    startError: string | null;
    started = false;
    stopped = false;
    controls: any[] = [];
    constructor(opts: { startResult?: any; startError?: string | null } = {}) {
      super();
      this.startResult = opts.startResult;
      this.startError = opts.startError ?? null;
    }
    async start() {
      if (this.startError) throw new Error(this.startError);
      this.started = true;
      this.info = this.startResult;
      return this.startResult;
    }
    async stop() { this.stopped = true; this.emit('event', { type: 'closed' }); }
    sendControl(msg: any) { this.controls.push(msg); return { ok: true }; }
    getBootstrap() { return { ok: this.started }; }
    captureAlive = true;
    isCaptureAlive() { return this.captureAlive; }
  }

  it('falls back to screenrecord when scrcpy fails and reports mode', async () => {
    const scrcpy = new FakeSession({ startError: '设备 MediaCodec 限制: failed to set system property' });
    const fallback = new FakeSession({
      startResult: { deviceName: 'VIDAA_TV', codec: 'avc1.42001f', width: 1280, height: 720, mode: 'screenrecord' },
    });
    const events: any[] = [];
    const manager = new ScrcpyManager({
      getAdbPath: () => 'adb',
      getServerPath: () => SERVER,
      log: () => {},
      onEvent: (_dev: string, ev: any) => events.push(ev),
      createSession: () => scrcpy,
      createFallbackSession: () => fallback,
    });
    const r = await manager.start('192.168.1.50:5555', { maxSize: 1280, maxFps: 30, videoBitRate: 4000000 });
    expect(r.ok).toBe(true);
    expect(r.mode).toBe('screenrecord');
    expect(r.fallbackReason).toContain('failed to set system property');
    expect(scrcpy.stopped).toBe(true);
    expect(fallback.started).toBe(true);
    expect(manager.status('192.168.1.50:5555')).toMatchObject({ ok: true, streaming: true, mode: 'screenrecord', rawFrames: 0, captureAlive: true });
    fallback.emit('event', { type: 'session', width: 1280, height: 720 });
    expect(events).toEqual([{ type: 'session', width: 1280, height: 720 }]);
    // 看门狗健康信号: 原始帧计数 / 采集存活 / bootstrap 补齐逻辑分辨率
    fallback.emit('event', { type: 'data', keyframe: true, pts: 1, data: new Uint8Array([1]) });
    fallback.emit('event', { type: 'data', keyframe: false, pts: 2, data: new Uint8Array([2]) });
    expect(manager.status('192.168.1.50:5555')).toMatchObject({ rawFrames: 2, captureAlive: true });
    fallback.captureAlive = false;
    expect(manager.status('192.168.1.50:5555')).toMatchObject({ rawFrames: 2, captureAlive: false });
    expect(manager.getBootstrap('192.168.1.50:5555')).toMatchObject({ ok: true, width: 1280, height: 720, mode: 'screenrecord' });
    expect(manager.sendControl('192.168.1.50:5555', { type: 'key', action: 0, keycode: 20 })).toEqual({ ok: true });
    expect(fallback.controls).toHaveLength(1);
    await manager.stop('192.168.1.50:5555');
    expect(fallback.stopped).toBe(true);
    expect(manager.status('192.168.1.50:5555').streaming).toBe(false);
  });

  it('returns combined error when both scrcpy and screenrecord fail', async () => {
    const scrcpy = new FakeSession({ startError: 'scrcpy boom' });
    const fallback = new FakeSession({ startError: 'screenrecord boom' });
    const manager = new ScrcpyManager({
      getAdbPath: () => 'adb',
      getServerPath: () => SERVER,
      log: () => {},
      onEvent: () => {},
      createSession: () => scrcpy,
      createFallbackSession: () => fallback,
    });
    const r = await manager.start('192.168.1.50:5555', {});
    expect(r.ok).toBe(false);
    expect(r.error).toContain('scrcpy boom');
    expect(r.error).toContain('screenrecord boom');
  });

  it('does not fall back when explicitly disabled', async () => {
    const scrcpy = new FakeSession({ startError: 'scrcpy boom' });
    const fallback = new FakeSession({ startResult: { width: 1280, height: 720 } });
    const manager = new ScrcpyManager({
      getAdbPath: () => 'adb',
      getServerPath: () => SERVER,
      log: () => {},
      onEvent: () => {},
      createSession: () => scrcpy,
      createFallbackSession: () => fallback,
    });
    const r = await manager.start('192.168.1.50:5555', { fallback: false });
    expect(r.ok).toBe(false);
    expect(fallback.started).toBe(false);
  });
});
