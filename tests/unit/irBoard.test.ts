/**
 * USB 红外小板协议单测:官方 5 字节帧 / 十六进制解析 / send 健壮性
 * 帧:<header> F1 <addrHi> <addrLo> <cmd>,9600 8N1,小板回 0xF1。
 * 参考《08 红外小板》说明书:通用电视上键 = A1 F1 00 BF 16。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  buildFrame, parseHex, classifyAck, normalizeFrameParams, registerIrBoard,
} = require('../../electron/ir-board.cjs');

describe('buildFrame', () => {
  it('通用电视 上键 (A1 / 00BF / 16)', () => {
    expect(buildFrame(0xA1, 0x00BF, 0x16).toString('hex')).toBe('a1f100bf16');
  });

  it('新批次红外头用 FA 首字节', () => {
    expect(buildFrame(0xFA, 0x00BF, 0x16).toString('hex')).toBe('faf100bf16');
  });

  it('工厂键 出厂设置 (FC / 47)', () => {
    expect(buildFrame(0xA1, 0x00FC, 0x47).toString('hex')).toBe('a1f100fc47');
  });

  it('Android TV 上键 (8877 / 15)', () => {
    expect(buildFrame(0xA1, 0x8877, 0x15).toString('hex')).toBe('a1f1887715');
  });

  it('MCP schema 十六进制字符串参数 (header 可缺省为 A1)', () => {
    expect(buildFrame('A1', '00BF', '16').toString('hex')).toBe('a1f100bf16');
    expect(buildFrame(undefined, '00BF', '16').toString('hex')).toBe('a1f100bf16');
    expect(buildFrame('0xFA', '0x00BF', '0x16').toString('hex')).toBe('faf100bf16');
  });

  it('数字参数保持兼容,非法/超范围值直接抛错(不再静默截断/NaN)', () => {
    expect(() => buildFrame(0x1A1, 0x00BF, 0x16)).toThrow(/header out of range/);
    expect(() => buildFrame(0xA1, 0x100BF, 0x16)).toThrow(/addr out of range/);
    expect(() => buildFrame(0xA1, 0x00BF, 0x116)).toThrow(/cmd out of range/);
    expect(() => buildFrame(0xA1, 0x00BF, NaN)).toThrow(/finite integer/);
    expect(() => buildFrame(0xA1, 0x00BF, 1.5)).toThrow(/finite integer/);
    expect(() => buildFrame('ZZ', '00BF', '16')).toThrow(/header must be a hex string/);
    expect(() => buildFrame('A1', '00BFZZ', '16')).toThrow(/addr must be a hex string/);
    expect(() => buildFrame('A1', '00BF', '123')).toThrow(/cmd hex string too long/);
    expect(() => buildFrame('A1', '', '16')).toThrow(/addr is required/);
  });
});

describe('normalizeFrameParams', () => {
  it('字符串与数字归一化结果一致', () => {
    expect(normalizeFrameParams('A1', '00BF', '16')).toEqual({ header: 0xA1, addr: 0x00BF, cmd: 0x16 });
    expect(normalizeFrameParams(0xA1, 0x00BF, 0x16)).toEqual({ header: 0xA1, addr: 0x00BF, cmd: 0x16 });
  });

  it('header 缺省 A1,空字符串也按缺省处理', () => {
    expect(normalizeFrameParams(undefined, '00BF', '16').header).toBe(0xA1);
    expect(normalizeFrameParams(null, '00BF', '16').header).toBe(0xA1);
    expect(normalizeFrameParams('', '00BF', '16').header).toBe(0xA1);
  });

  it('非法类型报错', () => {
    expect(() => normalizeFrameParams(true, '00BF', '16')).toThrow(/number or hex string/);
    expect(() => normalizeFrameParams('A1', {}, '16')).toThrow(/number or hex string/);
    expect(() => normalizeFrameParams('A1', '00BF', -1)).toThrow(/out of range/);
  });
});

describe('classifyAck', () => {
  it('单字节 0xF1 是 ACK', () => {
    expect(classifyAck(Buffer.from([0xF1]))).toBe(true);
  });

  it('0xF1 + 1 字节尾随噪声仍算 ACK', () => {
    expect(classifyAck(Buffer.from([0xF1, 0x00]))).toBe(true);
  });

  it('设备回显探测帧不能被误判为 ACK(关键回归)', () => {
    // 探测帧 A1 F1 00 FF 00 中间含 F1,旧实现 rx.includes(0xF1) 会误判成红外小板
    expect(classifyAck(buildFrame(0xA1, 0x00FF, 0x00))).toBe(false);
    expect(classifyAck(Buffer.from('A1F100FF00', 'hex'))).toBe(false);
  });

  it('连续数据流即使以 F1 开头也不算 ACK', () => {
    expect(classifyAck(Buffer.from([0xF1, 0x00, 0x01, 0x02, 0x03]))).toBe(false);
  });

  it('空数据不算 ACK', () => {
    expect(classifyAck(Buffer.alloc(0))).toBe(false);
    expect(classifyAck(null)).toBe(false);
  });
});

describe('parseHex', () => {
  it('空格/0x/逗号分隔', () => {
    expect(parseHex('A1 F1 00 BF 16')?.toString('hex')).toBe('a1f100bf16');
    expect(parseHex('0xA1,0xF1,0x00,0xBF,0x16')?.toString('hex')).toBe('a1f100bf16');
    expect(parseHex('a1f100bf16')?.toString('hex')).toBe('a1f100bf16');
  });

  it('非法输入返回 null', () => {
    expect(parseHex('')).toBeNull();
    expect(parseHex('A1 F')).toBeNull();
    expect(parseHex('ZZ')).toBeNull();
    expect(parseHex('A1 ZZ')).toBeNull();
  });
});

class FakeSerialPort extends EventEmitter {
  isOpen = false;
  written: Buffer[] = [];
  autoAck = true;
  echoFrame = false;
  writeError: Error | null = null;
  constructor(public opts: { path: string; baudRate: number }) { super(); }
  open(cb: (err?: Error | null) => void) { this.isOpen = true; cb(null); }
  write(buf: Buffer, cb?: (err?: Error | null) => void) {
    this.written.push(Buffer.from(buf));
    if (this.writeError) { cb?.(this.writeError); return; }
    cb?.(null);
    if (this.echoFrame) {
      setImmediate(() => this.emit('data', Buffer.from(buf)));
    } else if (this.autoAck) {
      setImmediate(() => this.emit('data', Buffer.from([0xF1])));
    }
  }
  close(cb?: (err?: Error | null) => void) { this.isOpen = false; cb?.(null); }
}

describe('send / sendRaw', () => {
  let ops: any;
  let fake: FakeSerialPort | null = null;
  let PortCtor: any;

  afterEach(() => {
    if (ops) ops.cleanupAll();
    fake = null;
    ops = null;
  });

  async function setup(configure?: (p: FakeSerialPort) => void) {
    PortCtor = class extends FakeSerialPort {
      constructor(opts: { path: string; baudRate: number }) {
        super(opts);
        fake = this;
        if (configure) configure(this);
      }
    };
    ops = registerIrBoard({
      SerialPortCtor: PortCtor,
      listPorts: async () => [],
      validatePort: () => true,
    });
    const r = await ops.connect('irboard:/dev/fake0', '/dev/fake0');
    expect(r.ok).toBe(true);
    return fake!;
  }

  it('未连接时返回 NOT_CONNECTED + 指引', async () => {
    ops = registerIrBoard({ SerialPortCtor: FakeSerialPort, listPorts: async () => [], validatePort: () => true });
    const r = await ops.send('irboard:/dev/missing', 'A1', '00BF', '16');
    expect(r.ok).toBe(false);
    expect(r.code).toBe('NOT_CONNECTED');
    expect(r.error).toMatch(/not connected/);
    expect(r.hint).toMatch(/irboard_connect/);
  });

  it('字符串参数组出正确帧并收到严格 ACK', async () => {
    const port = await setup();
    const r = await ops.send('irboard:/dev/fake0', 'A1', '00BF', '16');
    expect(r).toEqual({ ok: true, ack: true, frame: 'A1F100BF16' });
    expect(port.written[0].toString('hex')).toBe('a1f100bf16');
  });

  it('缺省 header 用 A1;数字参数兼容', async () => {
    const port = await setup();
    const r1 = await ops.send('irboard:/dev/fake0', undefined, '00BF', '16');
    expect(r1.frame).toBe('A1F100BF16');
    const r2 = await ops.send('irboard:/dev/fake0', 0xFA, 0x00BF, 0x16);
    expect(r2.frame).toBe('FAF100BF16');
    expect(port.written.map((b: Buffer) => b.toString('hex'))).toEqual(['a1f100bf16', 'faf100bf16']);
  });

  it('非法参数返回 INVALID_PARAMS 且不写串口', async () => {
    const port = await setup();
    const r = await ops.send('irboard:/dev/fake0', 'A1', '00BFZZ', '16');
    expect(r.ok).toBe(false);
    expect(r.code).toBe('INVALID_PARAMS');
    expect(port.written.length).toBe(0);
  });

  it('设备回显整帧不会被误判为 ACK', async () => {
    const port = await setup((p) => { p.autoAck = false; p.echoFrame = true; });
    const r = await ops.send('irboard:/dev/fake0', 'A1', '00BF', '16');
    expect(r.ok).toBe(true);
    expect(r.ack).toBe(false);
    expect(port.written[0].toString('hex')).toBe('a1f100bf16');
  });

  it('写错误返回 WRITE_FAILED', async () => {
    await setup((p) => { p.writeError = new Error('EIO'); });
    const r = await ops.send('irboard:/dev/fake0', 'A1', '00BF', '16');
    expect(r.ok).toBe(false);
    expect(r.code).toBe('WRITE_FAILED');
    expect(r.error).toMatch(/EIO/);
  });

  it('端口已关闭返回 PORT_CLOSED 并清掉会话', async () => {
    const port = await setup();
    port.isOpen = false;
    const r = await ops.send('irboard:/dev/fake0', 'A1', '00BF', '16');
    expect(r.ok).toBe(false);
    expect(r.code).toBe('PORT_CLOSED');
    expect(ops.sessions.has('irboard:/dev/fake0')).toBe(false);
  });

  it('发送中端口 close 事件返回 PORT_CLOSED', async () => {
    const port = await setup((p) => { p.autoAck = false; });
    const pending = ops.send('irboard:/dev/fake0', 'A1', '00BF', '16');
    port.isOpen = false;
    port.emit('close');
    const r = await pending;
    expect(r.ok).toBe(false);
    expect(r.code).toBe('PORT_CLOSED');
  });

  it('resolveConnId 兼容把 port 路径当 connId', async () => {
    await setup();
    expect(ops.resolveConnId('/dev/fake0')).toBe('irboard:/dev/fake0');
    expect(ops.resolveConnId('irboard:/dev/fake0')).toBe('irboard:/dev/fake0');
    expect(ops.resolveConnId('other')).toBe('other');
  });

  it('sendRaw 校验 hex 并在写错误/端口关闭时返回错误', async () => {
    const port = await setup();
    const bad = await ops.sendRaw('irboard:/dev/fake0', 'A1 ZZ');
    expect(bad.ok).toBe(false);
    expect(bad.code).toBe('INVALID_PARAMS');
    const ok = await ops.sendRaw('irboard:/dev/fake0', 'A1 F1 00 BF 16');
    expect(ok).toEqual({ ok: true, bytes: 5, hex: 'A1F100BF16' });
    port.isOpen = false;
    const closed = await ops.sendRaw('irboard:/dev/fake0', 'A1 F1');
    expect(closed.code).toBe('PORT_CLOSED');
  });
});
