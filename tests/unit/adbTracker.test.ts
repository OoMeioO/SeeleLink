/**
 * adb-tracker 单测:host:track-devices 帧解析 / 重连 / 老版本回退
 *
 * 用一个假 adb server(net.Server,按 adb host 协议回 OKAY + 长度前缀帧)
 * 验证真实实现,不需要真机。
 */
import { describe, it, expect } from 'vitest';
import net from 'net';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { AdbTracker, parseDeviceLines, parseServerSocket } = require('../../electron/adb-tracker.cjs');

function frame(payload: string): Buffer {
  const body = Buffer.from(payload, 'utf8');
  return Buffer.concat([Buffer.from(body.length.toString(16).padStart(4, '0'), 'ascii'), body]);
}

function failFrame(msg: string): Buffer {
  return Buffer.concat([Buffer.from('FAIL', 'ascii'), frame(msg)]);
}

/** 假 adb server:收到长度前缀命令后调用 handler(sock, cmd, connIndex) */
function startFakeAdb(handler: (sock: net.Socket, cmd: string, n: number) => void) {
  let conns = 0;
  const server = net.createServer((sock) => {
    conns++;
    const n = conns;
    let buf = Buffer.alloc(0);
    let cmd: string | null = null;
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (cmd === null && buf.length >= 4) {
        const len = parseInt(buf.subarray(0, 4).toString('ascii'), 16);
        if (buf.length >= 4 + len) {
          cmd = buf.subarray(4, 4 + len).toString('utf8');
          buf = buf.subarray(4 + len);
          handler(sock, cmd, n);
        }
      }
    });
    sock.on('error', () => { /* ignore */ });
  });
  return new Promise<{ port: number; server: net.Server; count: () => number }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: (server.address() as net.AddressInfo).port, server, count: () => conns });
    });
  });
}

function waitFor(fn: () => boolean, timeout = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (fn()) { clearInterval(iv); resolve(); }
      else if (Date.now() - t0 > timeout) { clearInterval(iv); reject(new Error('timeout')); }
    }, 20);
  });
}

const LONG = '192.0.2.10:5555   device product:TV model:TEST_TV_A device:pig transport_id:1\n';
const LONG2 = '192.0.2.11:5555   device product:TV2 model:TEST_TV_B device:mt transport_id:2\n';

describe('parseDeviceLines', () => {
  it('解析 adb devices -l 长格式', () => {
    const list = parseDeviceLines('List of devices attached\n' + LONG);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: '192.0.2.10:5555', state: 'device', model: 'TEST_TV_A', product: 'TV' });
  });

  it('解析短格式(host:track-devices)', () => {
    const list = parseDeviceLines('abc123\tdevice\nxyz\tunauthorized\n');
    expect(list.map((d: any) => d.id)).toEqual(['abc123', 'xyz']);
    expect(list[1].state).toBe('unauthorized');
  });

  it('保留 offline/unauthorized,忽略表头与垃圾行', () => {
    const list = parseDeviceLines('List of devices attached\n\nfoo\toffline\nbar\tbogus\n');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'foo', state: 'offline' });
  });
});

describe('parseServerSocket', () => {
  it('tcp:host:port / tcp:port / 非法值', () => {
    expect(parseServerSocket('tcp:127.0.0.1:5038')).toEqual({ host: '127.0.0.1', port: 5038 });
    expect(parseServerSocket('tcp:5039')).toEqual({ host: '127.0.0.1', port: 5039 });
    expect(parseServerSocket('')).toBeNull();
    expect(parseServerSocket('bogus')).toBeNull();
  });
});

describe('AdbTracker', () => {
  it('OKAY + 帧 → 推送设备列表', async () => {
    const fake = await startFakeAdb((sock) => sock.write(Buffer.concat([Buffer.from('OKAY'), frame(LONG)])));
    const got: any[] = [];
    const t = new AdbTracker({ port: fake.port, onDevices: (l: any[]) => got.push(l) });
    t.start();
    await waitFor(() => got.length > 0);
    expect(got[0][0]).toMatchObject({ id: '192.0.2.10:5555', state: 'device', model: 'TEST_TV_A' });
    t.stop(); fake.server.close();
  });

  it('帧被拆成多个 TCP 分片也能解析', async () => {
    const fake = await startFakeAdb((sock) => {
      const f = frame(LONG);
      sock.write(Buffer.concat([Buffer.from('OKAY'), f.subarray(0, 3)]));
      setTimeout(() => sock.write(f.subarray(3)), 20);
    });
    const got: any[] = [];
    const t = new AdbTracker({ port: fake.port, onDevices: (l: any[]) => got.push(l) });
    t.start();
    await waitFor(() => got.length > 0);
    expect(got[0][0].id).toBe('192.0.2.10:5555');
    t.stop(); fake.server.close();
  });

  it('一个分片里的多帧逐条推送', async () => {
    const fake = await startFakeAdb((sock) => {
      sock.write(Buffer.concat([Buffer.from('OKAY'), frame(LONG), frame(LONG2)]));
    });
    const got: any[] = [];
    const t = new AdbTracker({ port: fake.port, onDevices: (l: any[]) => got.push(l) });
    t.start();
    await waitFor(() => got.length >= 2);
    expect(got[0][0].id).toBe('192.0.2.10:5555');
    expect(got[1][0].id).toBe('192.0.2.11:5555');
    t.stop(); fake.server.close();
  });

  it('连接被关闭后自动重连并继续收推送', async () => {
    const fake = await startFakeAdb((sock, _cmd, n) => {
      sock.write(Buffer.concat([Buffer.from('OKAY'), frame(n === 1 ? LONG : LONG2)]));
      if (n === 1) setTimeout(() => sock.end(), 50);
    });
    const got: any[] = [];
    const t = new AdbTracker({ port: fake.port, onDevices: (l: any[]) => got.push(l) });
    t.start();
    await waitFor(() => fake.count() >= 2 && got.some((l) => l[0]?.id === '192.0.2.11:5555'), 6000);
    expect(got[0][0].id).toBe('192.0.2.10:5555');
    expect(got.some((l) => l[0]?.id === '192.0.2.11:5555')).toBe(true);
    t.stop(); fake.server.close();
  });

  it('老版本不支持 track-devices-l → FAIL 后自动退回短格式', async () => {
    const cmds: string[] = [];
    const fake = await startFakeAdb((sock, cmd) => {
      cmds.push(cmd);
      if (cmd === 'host:track-devices-l') {
        sock.write(failFrame('Unknown command'));
      } else {
        sock.write(Buffer.concat([Buffer.from('OKAY'), frame('abc123\tdevice\n')]));
      }
    });
    const got: any[] = [];
    const t = new AdbTracker({ port: fake.port, onDevices: (l: any[]) => got.push(l) });
    t.start();
    await waitFor(() => got.length > 0, 6000);
    expect(cmds).toContain('host:track-devices-l');
    expect(cmds).toContain('host:track-devices');
    expect(got[0][0]).toMatchObject({ id: 'abc123', state: 'device' });
    t.stop(); fake.server.close();
  });
});