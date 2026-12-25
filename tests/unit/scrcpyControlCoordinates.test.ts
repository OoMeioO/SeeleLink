/**
 * control-only scrcpy (screenrecord fallback) coordinate mapping.
 *
 * scrcpy 4.1 server in video=false mode never creates a SurfaceCapture, so
 * Controller.displayData is null and INJECT_TOUCH / INJECT_SCROLL x,y are
 * injected as raw device-screen pixels (width/height ignored). The fallback
 * stream is downscaled by maxSize (e.g. 1280x720 on a 1920x1080 TV), so the
 * control session must map stream coordinates to device coordinates before
 * encoding — otherwise a center click (640,360) lands at the top-left quarter.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { ScrcpyControlSession, mapPositionToDevice } = require('../../electron/scrcpy/control-session.cjs');
const { ScreenRecordSession } = require('../../electron/scrcpy/screenrecord.cjs');

describe('control-only scrcpy coordinate mapping', () => {
  const device = { width: 1920, height: 1080 };
  const stream = { width: 1280, height: 720 };

  it('maps stream coordinates to device pixels (center 640,360 -> 960,540)', () => {
    const touch = {
      type: 'touch', action: 0, pointerId: -1,
      x: 640, y: 360, width: stream.width, height: stream.height,
      pressure: 1, actionButton: 1, buttons: 1,
    };
    expect(mapPositionToDevice(touch, device)).toMatchObject({
      x: 960, y: 540, width: 1920, height: 1080,
    });
    expect(mapPositionToDevice({ ...touch, x: 0, y: 0 }, device)).toMatchObject({ x: 0, y: 0 });
    // right/bottom edge clamped inside device bounds
    expect(mapPositionToDevice({ ...touch, x: 1280, y: 720 }, device)).toMatchObject({ x: 1919, y: 1079 });
  });

  it('maps scroll position but keeps scroll deltas', () => {
    const scroll = {
      type: 'scroll', x: 640, y: 360, width: 1280, height: 720,
      scrollX: -1, scrollY: 2, buttons: 0,
    };
    expect(mapPositionToDevice(scroll, device)).toMatchObject({
      x: 960, y: 540, width: 1920, height: 1080, scrollX: -1, scrollY: 2,
    });
  });

  it('leaves non-positional events, same-size messages and missing screen size untouched', () => {
    const key = { type: 'key', action: 0, keycode: 20 };
    expect(mapPositionToDevice(key, device)).toBe(key);
    const same = { type: 'touch', x: 100, y: 200, width: 1920, height: 1080 };
    expect(mapPositionToDevice(same, device)).toBe(same);
    const noDevice = { type: 'touch', x: 640, y: 360, width: 1280, height: 720 };
    expect(mapPositionToDevice(noDevice, null)).toBe(noDevice);
  });

  it('sendControl encodes mapped touch and scroll bytes on the control socket', () => {
    const writes: Buffer[] = [];
    const session = new ScrcpyControlSession({
      adbPath: 'adb', serial: '192.168.1.50:5555', serverPath: '/tmp/scrcpy-server', screenSize: device,
    });
    session.socket = {
      destroyed: false, writable: true,
      write(buf: Buffer) { writes.push(Buffer.from(buf)); return true; },
    };
    expect(session.sendControl({
      type: 'touch', action: 0, pointerId: -1,
      x: 640, y: 360, width: 1280, height: 720,
      pressure: 1, actionButton: 1, buttons: 1,
    })).toEqual({ ok: true });
    expect(session.sendControl({
      type: 'scroll', x: 640, y: 360, width: 1280, height: 720,
      scrollX: -1, scrollY: 2, buttons: 0,
    })).toEqual({ ok: true });

    const touch = writes[0];
    expect(touch.length).toBe(32);
    expect(touch[0]).toBe(2);
    expect(touch.readUInt32BE(10)).toBe(960);
    expect(touch.readUInt32BE(14)).toBe(540);
    expect(touch.readUInt16BE(18)).toBe(1920);
    expect(touch.readUInt16BE(20)).toBe(1080);

    const scroll = writes[1];
    expect(scroll.length).toBe(21);
    expect(scroll[0]).toBe(3);
    expect(scroll.readUInt32BE(1)).toBe(960);
    expect(scroll.readUInt32BE(5)).toBe(540);
    expect(scroll.readUInt16BE(9)).toBe(1920);
    expect(scroll.readUInt16BE(11)).toBe(1080);
    expect(scroll.readInt16BE(13)).toBe(-2048);
    expect(scroll.readInt16BE(15)).toBe(4096);
  });

  it('ScreenRecordSession passes its wm-size device size to the control-only session', async () => {
    let received: any = null;
    const session = new ScreenRecordSession({
      adbPath: 'adb', serial: '192.168.1.50:5555', serverPath: '/tmp/scrcpy-server',
      options: { maxSize: 1280 },
      createControlSession: (opts: any) => {
        received = opts;
        return {
          async start() { return { deviceName: 'VIDAA_TV' }; },
          async stop() {},
          sendControl() { return { ok: true }; },
        };
      },
    });
    session.screenSize = device;
    await session._startControl();
    expect(received).toEqual({ screenSize: device });
    expect(session.control).toBeTruthy();
  });
});
