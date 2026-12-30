/**
 * SeeleLink Unit Tests — 直接测试真实实现 electron/utils.cjs(不再复制粘贴假代码)
 *
 * Integration tests (require running Electron) are in tests/integration/
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  getEncryptionKey,
  encryptPassword,
  decryptPassword,
  utf8Decoders,
  decodeTermData,
  encodeSerialOutbound,
  connOutputBuffers,
  recordOutput,
  readOutputTail,
  clearOutputBuffer,
  sanitizeDeviceId,
  sanitizeCoordinate,
  isValidSerialPort,
  OUTPUT_BUFFER_MAX,
} = require('../../electron/utils.cjs');
const iconv = require('iconv-lite');

// 每个用例开始前清理共享状态,避免连接间串扰
beforeEach(() => {
  utf8Decoders.clear();
  connOutputBuffers.clear();
});

describe('encryptPassword / decryptPassword (AES-256-GCM)', () => {
  it('round trips plaintext incl. Chinese and special chars', () => {
    for (const secret of ['secret123', '密码abc!@#', '', 'a:b:c', 'long-password-with-中文-😀']) {
      const enc = encryptPassword(secret);
      expect(decryptPassword(enc)).toBe(secret);
    }
  });

  it('returns input unchanged for empty / non-encrypted values', () => {
    expect(encryptPassword('')).toBe('');
    expect(decryptPassword('')).toBe('');
    expect(decryptPassword('plain-text')).toBe('plain-text');
    expect(decryptPassword('only:two:parts:x')).toBe('only:two:parts:x'); // parts.length !== 3
  });

  it('falls back to original text on tampered authTag', () => {
    const enc = encryptPassword('secret中文');
    const [iv, , body] = enc.split(':');
    const tampered = [iv, 'deadbeef'.padEnd(32, '0'), body].join(':');
    expect(decryptPassword(tampered)).toBe(tampered);
  });

  it('derives a stable key from machine identity', () => {
    expect(getEncryptionKey()).toHaveLength(32);
  });
});

describe('decodeTermData (UTF-8 / GBK 自动探测)', () => {
  it('decodes plain UTF-8 (whole, split, byte-by-byte)', () => {
    const utf = Buffer.from('测温度A', 'utf8');
    expect(decodeTermData('u1', utf)).toBe('测温度A');
    expect(decodeTermData('u2', utf.subarray(0, 4))).toBe('测');
    expect(decodeTermData('u2', utf.subarray(4))).toBe('温度A');
    let out = '';
    for (let i = 0; i < utf.length; i++) out += decodeTermData('u3', utf.subarray(i, i + 1));
    expect(out).toBe('测温度A');
  });

  it('decodes GBK Chinese (whole + split at odd byte boundary)', () => {
    const gbk = iconv.encode('开机日志:状态正常', 'gbk');
    expect(decodeTermData('g1', gbk)).toBe('开机日志:状态正常');
    // 7 字节 = 3 个双字节汉字 + 1 个悬空首字节(续接到下一包)
    expect(decodeTermData('g2', gbk.subarray(0, 7))).toBe('开机日');
    expect(decodeTermData('g2', gbk.subarray(7))).toBe('志:状态正常');
  });

  it('stays in GBK mode once switched (coincidence pairs like 0xD7B4)', () => {
    const gbkFull = iconv.encode('开机状态正常', 'gbk');
    // 首包含非法 UTF-8(0xBF...),触发切到 GBK
    expect(decodeTermData('s1', gbkFull.subarray(0, 4))).toBe('开机');
    // 之后 coincidence 对(如 0xD7B4 状)也按 GBK 解,而不是希伯来字符
    expect(decodeTermData('s1', gbkFull.subarray(4))).toBe('状态正常');
    expect(gbkFull.toString('hex')).not.toHaveLength(0);
  });

  it('recovers UTF-8 after a stray noise byte (regression: 节流 must not become 鑺傛祦)', () => {
    // 串口上一个噪声字节(0x9B)不得把连接永久切成 GBK
    decodeTermData('n1', Buffer.from([0x9b]));
    expect(decodeTermData('n1', Buffer.from('节流, 实际25.0帧/s', 'utf8'))).toBe('节流, 实际25.0帧/s');
  });

  it('keeps UTF-8 Chinese when a bad byte shares the same chunk', () => {
    // 坏字节只牺牲自己(变成 U+FFFD),同包内的中文仍按 UTF-8 还原
    const chunk = Buffer.concat([Buffer.from('abc', 'ascii'), Buffer.from([0x9b]), Buffer.from('节流', 'utf8')]);
    expect(decodeTermData('n2', chunk)).toBe('abc\uFFFD节流');
  });

  it('decodes a pure-GBK stream delivered in odd-sized chunks (boundary coincidence)', () => {
    // 3 字节切分会把 GBK 汉字劈在边界上,且某些 GBK 对(如 CCAC=态)恰好是合法
    // UTF-8 —— 此时必须靠"沿用当前模式"留在 GBK,否则会退化成组合字符。
    const gbk = iconv.encode('开机状态正常:温度25度', 'gbk');
    let out = '';
    for (let i = 0; i < gbk.length; i += 3) out += decodeTermData('g3', gbk.subarray(i, i + 3));
    expect(out).toBe('开机状态正常:温度25度');
  });

  it('recovers UTF-8 Chinese after switching to GBK (GBK stickiness regression)', () => {
    // 先来一包 GBK 把连接推到 GBK 模式
    expect(decodeTermData('sticky1', iconv.encode('开机状态', 'gbk'))).toBe('开机状态');
    // 之后是合法 UTF-8 中文:GBK 也能无坏字符地解成 鑺傛祦(平局),
    // 旧实现平局保持 GBK 导致永久乱码;新实现应切回 UTF-8。
    expect(decodeTermData('sticky1', Buffer.from('节流, 实际25.0帧/s', 'utf8'))).toBe('节流, 实际25.0帧/s');
    expect(encodeSerialOutbound('sticky1', '中文')).toBe('中文');
  });

  it('keeps GBK on a clean tie when the UTF-8 coincidence is not CJK', () => {
    // GBK 的 0xCCAC=态 恰好也是合法 UTF-8(U+032C 组合符号),不是中日韩文本,
    // 平局时应继续按 GBK 解码,避免纯 GBK 设备被误切回 UTF-8。
    expect(decodeTermData('tiegbk', iconv.encode('开', 'gbk'))).toBe('开');
    expect(decodeTermData('tiegbk', Buffer.from([0xCC, 0xAC]))).toBe('态');
  });

  it('passes ASCII through unchanged', () => {
    expect(decodeTermData('a1', Buffer.from('hello world 123 !@#'))).toBe('hello world 123 !@#');
    expect(decodeTermData('a2', Buffer.alloc(0))).toBe('');
  });

  it('handles GBK mixed with ASCII suffix', () => {
    const buf = Buffer.concat([iconv.encode('温度= 25°C', 'gbk'), Buffer.from(' end')]);
    expect(decodeTermData('m1', buf)).toBe('温度= 25°C end');
  });
});

describe('encodeSerialOutbound (GBK 模式下发送也转码)', () => {
  it('encodes Chinese as GBK only for gbk-mode connections', () => {
    // 先把连接推到 GBK 模式
    decodeTermData('gbk1', iconv.encode('中', 'gbk'));
    const out = encodeSerialOutbound('gbk1', 'echo 中文测试');
    expect(Buffer.isBuffer(out)).toBe(true);
    expect(iconv.decode(out, 'gbk')).toBe('echo 中文测试');

    // ASCII 不受影响
    expect(encodeSerialOutbound('gbk1', 'echo hello')).toBe('echo hello');

    // UTF-8 模式连接原样返回字符串
    decodeTermData('utf1', Buffer.from('中文', 'utf8'));
    expect(encodeSerialOutbound('utf1', 'echo 中文')).toBe('echo 中文');
  });
});

describe('recordOutput / readOutputTail / clearOutputBuffer (环形缓冲)', () => {
  it('caps at OUTPUT_BUFFER_MAX and supports maxChars tail', () => {
    for (let i = 0; i < 7000; i++) recordOutput('o1', '0123456789'); // 70000 chars > 64K cap
    const tail = readOutputTail('o1');
    expect(tail.length).toBeLessThanOrEqual(OUTPUT_BUFFER_MAX);
    expect(readOutputTail('o1', 10)).toBe('0123456789');
  });

  it('clears per connection', () => {
    recordOutput('o2', 'abc');
    clearOutputBuffer('o2');
    expect(readOutputTail('o2')).toBe('');
  });
});

describe('sanitizers / validators', () => {
  it('sanitizeDeviceId strips shell metacharacters', () => {
    expect(sanitizeDeviceId('ab;rm -rf /c')).toBe('abrm-rfc');
    expect(sanitizeDeviceId('id_123.abc-def:xyz')).toBe('id_123.abc-def:xyz');
    expect(sanitizeDeviceId(null)).toBe('');
    expect(sanitizeDeviceId(123 as any)).toBe('');
  });

  it('sanitizeCoordinate clamps to 0..10000', () => {
    expect(sanitizeCoordinate('500')).toBe(500);
    expect(sanitizeCoordinate('999999')).toBe(0);
    expect(sanitizeCoordinate('-5')).toBe(0);
    expect(sanitizeCoordinate('abc', 42)).toBe(42);
  });

  it('isValidSerialPort accepts COM/n and /dev/tty*', () => {
    expect(isValidSerialPort('COM5')).toBe(true);
    expect(isValidSerialPort('com3')).toBe(true);
    expect(isValidSerialPort('/dev/ttyUSB0')).toBe(true);
    expect(isValidSerialPort('/dev/cu.usbserial-1')).toBe(true);
    expect(isValidSerialPort('')).toBe(false);
    expect(isValidSerialPort('usb0')).toBe(false);
  });
});
