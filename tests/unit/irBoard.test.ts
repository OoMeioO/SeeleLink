/**
 * USB 红外小板协议单测:官方 5 字节帧 / 十六进制解析
 * 帧:<header> F1 <addrHi> <addrLo> <cmd>,9600 8N1,小板回 0xF1。
 * 参考《08 红外小板》说明书:通用电视上键 = A1 F1 00 BF 16。
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { buildFrame, parseHex, classifyAck } = require('../../electron/ir-board.cjs');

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

  it('VIDAA Android_TV 上键 (8877 / 15)', () => {
    expect(buildFrame(0xA1, 0x8877, 0x15).toString('hex')).toBe('a1f1887715');
  });

  it('超范围值按 8/16 位截断', () => {
    expect(buildFrame(0x1A1, 0x100BF, 0x116).toString('hex')).toBe('a1f100bf16');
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
  });
});