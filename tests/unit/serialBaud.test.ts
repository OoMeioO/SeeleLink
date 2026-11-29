/**
 * 串口波特率自动探测单测
 *
 * 覆盖:
 *   - scoreBytes 对正常文本 / 乱码 / 空数据 / 纯 CRLF 的判定
 *   - 115200 优先命中
 *   - 115200 不通时扫到 921600
 *   - 全部不通兜底 115200
 *   - 端口被占用(Access denied)立即停止扫描
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  DEFAULT_BAUD,
  CANDIDATES,
  detectBaud,
  scoreBytes,
  clearCache,
} = require('../../electron/serial-baud.cjs');

/** 按波特率返回预设响应的假 SerialPort */
function makeFakeSerialPort(responses: Record<number, string | Buffer>, opts: { deny?: boolean } = {}) {
  return class FakeSerialPort extends EventEmitter {
    baudRate: number;
    lastWrite: unknown;
    constructor(config: { path: string; baudRate: number; autoOpen?: boolean }) {
      super();
      this.baudRate = config.baudRate;
    }
    open(cb: (err?: Error | null) => void) {
      setTimeout(() => {
        if (opts.deny) return cb(new Error('Opening COM99: Access denied'));
        cb(null);
        const resp = responses[this.baudRate];
        if (resp) setTimeout(() => this.emit('data', Buffer.from(resp)), 2);
      }, 2);
    }
    write(data: unknown, cb?: (err?: Error | null) => void) {
      this.lastWrite = data;
      if (cb) cb(null);
      return true;
    }
    close(cb?: (err?: Error | null) => void) {
      setTimeout(() => cb && cb(null), 2);
    }
  };
}

const FAST = { initialWait: 5, responseWait: 30, openTimeout: 300 };

beforeEach(() => clearCache());

describe('scoreBytes', () => {
  it('正常 ASCII 文本算通', () => {
    const r = scoreBytes(Buffer.from('U-Boot 2020.01\r\n=> '));
    expect(r.ok).toBe(true);
    expect(r.ratio).toBe(1);
    expect(r.hasLineBreak).toBe(true);
  });

  it('只回显 CRLF 也算通(静默设备) ', () => {
    expect(scoreBytes(Buffer.from('\r\n')).ok).toBe(true);
  });

  it('短文本无换行不算通', () => {
    expect(scoreBytes(Buffer.from('ab')).ok).toBe(false);
  });

  it('乱码/二进制不算通', () => {
    expect(scoreBytes(Buffer.from([0x00, 0xff, 0x80, 0x01, 0x7f])).ok).toBe(false);
  });

  it('空数据不算通', () => {
    const r = scoreBytes(Buffer.alloc(0));
    expect(r.ok).toBe(false);
    expect(r.len).toBe(0);
  });
});

describe('detectBaud', () => {
  it('115200 优先命中', async () => {
    const Fake = makeFakeSerialPort({ 115200: 'console ready\r\n#' });
    const r = await detectBaud('COM_TEST_115200', { ...FAST, SerialPortCtor: Fake });
    expect(r.baud).toBe(115200);
    expect(r.reason).toBe('detected');
  });

  it('115200 不通时扫到 921600', async () => {
    const Fake = makeFakeSerialPort({ 921600: 'boot log\r\nlogin: ' });
    const r = await detectBaud('COM_TEST_921600', { ...FAST, SerialPortCtor: Fake });
    expect(r.baud).toBe(921600);
    expect(r.reason).toBe('detected');
  });

  it('全都不通兜底 115200', async () => {
    const Fake = makeFakeSerialPort({});
    const r = await detectBaud('COM_TEST_SILENT', { ...FAST, SerialPortCtor: Fake });
    expect(r.baud).toBe(DEFAULT_BAUD);
    expect(r.reason).toBe('fallback');
  });

  it('端口被占用时立即停止扫描并兜底 115200', async () => {
    let constructed = 0;
    const Base = makeFakeSerialPort({}, { deny: true });
    class CountingFake extends Base {
      constructor(config: { path: string; baudRate: number; autoOpen?: boolean }) {
        super(config);
        constructed++;
      }
    }
    const r = await detectBaud('COM_TEST_BUSY', { ...FAST, SerialPortCtor: CountingFake });
    expect(r.baud).toBe(DEFAULT_BAUD);
    expect(r.reason).toBe('busy');
    expect(constructed).toBe(1);
  });

  it('探测结果有缓存,第二次不再打开端口', async () => {
    let constructed = 0;
    const Base = makeFakeSerialPort({ 115200: 'ok\r\n' });
    class CountingFake extends Base {
      constructor(config: { path: string; baudRate: number; autoOpen?: boolean }) {
        super(config);
        constructed++;
      }
    }
    const first = await detectBaud('COM_TEST_CACHE', { ...FAST, SerialPortCtor: CountingFake });
    expect(first.baud).toBe(115200);
    const before = constructed;
    const second = await detectBaud('COM_TEST_CACHE', { ...FAST, SerialPortCtor: CountingFake });
    expect(second.cached).toBe(true);
    expect(constructed).toBe(before);
  });

  it('候选表 115200 排第一', () => {
    expect(CANDIDATES[0]).toBe(115200);
    expect(CANDIDATES).toContain(921600);
    expect(CANDIDATES).toContain(9600);
  });
});

describe('open 超时竞态', () => {
  it('open 在超时之后才成功时仍会 close,不留僵尸句柄', async () => {
    let opened = 0;
    let closed = 0;
    class SlowOpen extends EventEmitter {
      constructor(_config: unknown) { super(); opened++; }
      open(cb: (err?: Error | null) => void) {
        // 比 openTimeout 晚很多才落定:旧实现此时已经按"not open"放弃 close
        setTimeout(() => cb(null), 220);
      }
      write() { return true; }
      close(cb?: (err?: Error | null) => void) {
        closed++;
        setTimeout(() => cb && cb(null), 2);
      }
    }
    const r = await detectBaud('COM_TEST_SLOW_OPEN', {
      ...FAST, openTimeout: 80, SerialPortCtor: SlowOpen as never,
    });
    expect(r.reason).toBe('fallback');
    // 等所有迟到的 open 回调落定并完成 close
    await new Promise((res) => setTimeout(res, 500));
    expect(opened).toBeGreaterThan(0);
    expect(closed).toBe(opened);
  });

  it('每个探测实例都会通过 onCreate 上报', async () => {
    const seen: string[] = [];
    const Fake = makeFakeSerialPort({});
    await detectBaud('COM_TEST_ONCREATE', {
      ...FAST, SerialPortCtor: Fake,
      onCreate: (p: string) => seen.push(p),
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(p => p === 'COM_TEST_ONCREATE')).toBe(true);
  });
});