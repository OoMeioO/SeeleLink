import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const proto = require('../../electron/scrcpy/protocol.cjs');

describe('scrcpy protocol — 视频包解析', () => {
  it('session 包: 0x80 + width/height(u32)', () => {
    // 真机抓到的: 80000000 00000500 000002d0 → 1280x720
    const header = Buffer.from('8000000000000500000002d0', 'hex');
    expect(proto.parsePacketHeader(header)).toEqual({
      type: 'session',
      clientResize: false,
      width: 1280,
      height: 720,
    });
  });

  it('session 包: bit0 为 client_resize', () => {
    const header = Buffer.from('8100000000000500000002d0', 'hex');
    expect(proto.parsePacketHeader(header).clientResize).toBe(true);
  });

  it('config 包: 0x40 + size(u32)', () => {
    const header = Buffer.from('40000000000000000000027e', 'hex');
    expect(proto.parsePacketHeader(header)).toEqual({ type: 'config', size: 638 });
  });

  it('data 包: 0x20 keyframe + PTS(u61) + size(u32)', () => {
    const header = Buffer.from('20000000d8d3414a0005a469', 'hex');
    const pkt = proto.parsePacketHeader(header);
    expect(pkt.type).toBe('data');
    expect(pkt.keyframe).toBe(true);
    expect(pkt.pts).toBe(3637723466);
    expect(pkt.size).toBe(369769);
  });

  it('data 包: 非关键帧', () => {
    const header = Buffer.from('00000000d8d4286e00000010', 'hex');
    const pkt = proto.parsePacketHeader(header);
    expect(pkt.type).toBe('data');
    expect(pkt.keyframe).toBe(false);
    expect(pkt.pts).toBe(3637782638);
  });
});

describe('scrcpy protocol — 设备名 / codec', () => {
  it('64 字节设备名按首个 NUL 截断', () => {
    const buf = Buffer.alloc(64);
    buf.write('Test_TV', 'utf8');
    expect(proto.parseDeviceName(buf)).toBe('Test_TV');
  });

  it('从 SPS 生成 WebCodecs codec string', () => {
    // 真机 config 包: 00 00 00 01 67 42 c0 28
    const sps = Buffer.from('000000016742c02801020304', 'hex');
    expect(proto.spsToCodecString(sps)).toBe('avc1.42c028');
  });

  it('没有 SPS 时回退到 avc1.42E01E', () => {
    expect(proto.spsToCodecString(Buffer.from('0000000165888406', 'hex'))).toBe('avc1.42E01E');
  });
});

describe('scrcpy protocol — 控制消息字节布局', () => {
  it('INJECT_TOUCH_EVENT: 32 字节, 大端, pointerId=-1 转 u64 全 1', () => {
    const b = proto.encodeTouch({
      action: 0,
      pointerId: -1,
      x: 100,
      y: 200,
      width: 1280,
      height: 720,
      pressure: 1,
      actionButton: 1,
      buttons: 1,
    });
    expect(b.length).toBe(32);
    expect(b[0]).toBe(2);
    expect(b[1]).toBe(0);
    expect(b.readBigUInt64BE(2)).toBe(0xffffffffffffffffn);
    expect(b.readUInt32BE(10)).toBe(100);
    expect(b.readUInt32BE(14)).toBe(200);
    expect(b.readUInt16BE(18)).toBe(1280);
    expect(b.readUInt16BE(20)).toBe(720);
    expect(b.readUInt16BE(22)).toBe(0xffff);
    expect(b.readUInt32BE(24)).toBe(1);
    expect(b.readUInt32BE(28)).toBe(1);
  });

  it('INJECT_KEYCODE: 14 字节', () => {
    const b = proto.encodeKey({ action: 0, keycode: 20, repeat: 0, metaState: 0 });
    expect(b.length).toBe(14);
    expect(b[0]).toBe(0);
    expect(b[1]).toBe(0);
    expect(b.readUInt32BE(2)).toBe(20);
    expect(b.readUInt32BE(6)).toBe(0);
    expect(b.readUInt32BE(10)).toBe(0);
  });

  it('INJECT_SCROLL_EVENT: 21 字节, scroll 为 i16 定点(scrcpy 4.1)', () => {
    const b = proto.encodeScroll({
      x: 1, y: 2, width: 1280, height: 720, scrollX: -1, scrollY: 2, buttons: 0,
    });
    expect(b.length).toBe(21);
    expect(b[0]).toBe(3);
    expect(b.readUInt32BE(1)).toBe(1);
    expect(b.readUInt32BE(5)).toBe(2);
    expect(b.readUInt16BE(9)).toBe(1280);
    expect(b.readUInt16BE(11)).toBe(720);
    // scroll / 16 归一化后写 i16 定点: -1 → -2048, 2 → 4096
    expect(b.readInt16BE(13)).toBe(-2048);
    expect(b.readInt16BE(15)).toBe(4096);
    expect(b.readInt32BE(17)).toBe(0);
  });

  it('INJECT_SCROLL_EVENT: 滚动量按 [-16,16] 截断并写满量程定点', () => {
    const max = proto.encodeScroll({ x: 0, y: 0, width: 1, height: 1, scrollX: 16, scrollY: 100 });
    expect(max.readInt16BE(13)).toBe(0x7fff);
    expect(max.readInt16BE(15)).toBe(0x7fff);
    const min = proto.encodeScroll({ x: 0, y: 0, width: 1, height: 1, scrollX: -16, scrollY: -100 });
    expect(min.readInt16BE(13)).toBe(-0x8000);
    expect(min.readInt16BE(15)).toBe(-0x8000);
  });

  it('BACK_OR_SCREEN_ON / SET_DISPLAY_POWER / ROTATE_DEVICE', () => {
    expect([...proto.encodeBackOrScreenOn(0)]).toEqual([4, 0]);
    expect([...proto.encodeSetDisplayPower(true)]).toEqual([10, 2]);
    expect([...proto.encodeSetDisplayPower(false)]).toEqual([10, 0]);
    expect([...proto.encodeRotateDevice()]).toEqual([11]);
  });

  it('INJECT_TEXT: u32 长度 + UTF-8', () => {
    const b = proto.encodeText('ab');
    expect(b.length).toBe(7);
    expect(b[0]).toBe(1);
    expect(b.readUInt32BE(1)).toBe(2);
    expect(b.subarray(5).toString('utf8')).toBe('ab');
  });
});

describe('scrcpy protocol — server 启动参数', () => {
  it('包含 scid / tunnel_forward / audio=false / 分辨率 / 帧率 / 码率', () => {
    const args = proto.buildServerArgs({
      scid: '1a2b3c4d',
      maxSize: 1920,
      maxFps: 60,
      videoBitRate: 8000000,
    });
    expect(args).toContain('scid=1a2b3c4d');
    expect(args).toContain('tunnel_forward=true');
    expect(args).toContain('audio=false');
    expect(args).toContain('cleanup=false');
    expect(args).toContain('max_size=1920');
    expect(args).toContain('max_fps=60');
    expect(args).toContain('video_bit_rate=8000000');
  });

  it('默认 h264 不显式下发', () => {
    const args = proto.buildServerArgs({ scid: '00000001' });
    expect(args.some(a => a.startsWith('video_codec='))).toBe(false);
  });

  it('多显示器电视显式下发 display_id', () => {
    const args = proto.buildServerArgs({ scid: '00000001', displayId: 2 });
    expect(args).toContain('display_id=2');
  });
});