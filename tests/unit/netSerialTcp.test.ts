/**
 * Raw TCP network serial transport state machine + reconnect/backpressure
 * (phase 2 worker 1). Uses injected fake sockets (no real network).
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'events';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createTcpSerialTransport } = require('../../electron/serial-transport.cjs');

const HOST = '100.77.89.56';

function waitFor(predicate: () => boolean, timeoutMs = 2000, intervalMs = 5): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      let ok = false;
      try { ok = !!predicate(); } catch (e) { ok = false; }
      if (ok) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('waitFor timeout'));
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

class FakeSocket extends EventEmitter {
  destroyed = false;
  ended = false;
  writableLength = 0;
  written: unknown[] = [];
  writeError: any = null;
  constructor(public connectOk = true, autoConnect = true) {
    super();
    if (!autoConnect) return;
    process.nextTick(() => {
      if (this.connectOk) this.emit('connect');
      else this.emit('error', Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    });
  }
  setNoDelay() { /* noop */ }
  setKeepAlive() { /* noop */ }
  write(data: unknown, cb?: (err?: Error | null) => void) {
    this.written.push(data);
    if (cb) cb(this.writeError);
    return true;
  }
  end() { this.ended = true; this.destroy(); }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    process.nextTick(() => this.emit('close', false));
  }
}

describe('createTcpSerialTransport — state machine and reconnect', () => {
  it('emits connecting/ready/closed states and closes idempotently', async () => {
    const sockets: FakeSocket[] = [];
    const states: string[] = [];
    const closed: boolean[] = [];
    const data: Buffer[] = [];
    const t = createTcpSerialTransport({
      host: HOST, port: 4001,
      connect: () => { const s = new FakeSocket(); sockets.push(s); return s; },
      reconnect: false,
    });
    t.on('state', (s: any) => states.push(s.state));
    t.on('close', (h: boolean) => closed.push(h));
    t.on('data', (d: Buffer) => data.push(d));
    await t.open();
    expect(t.state).toBe('ready');
    expect(t.isOpen).toBe(true);
    expect(t.getStatus()).toMatchObject({ transport: 'tcp', state: 'ready', endpoint: `${HOST}:4001`, host: HOST, port: 4001 });
    expect(t.write('ping')).toBe(true);
    expect(sockets[0].written).toEqual(['ping']);
    sockets[0].emit('data', Buffer.from('pong'));
    expect(data.map((b) => b.toString())).toEqual(['pong']);
    await t.close();
    expect(t.state).toBe('closed');
    expect(sockets[0].ended).toBe(true);
    expect(closed).toEqual([false]);
    expect(states).toEqual(['connecting', 'ready', 'closed']);
    await t.close();
    expect(closed).toEqual([false]);
  });

  it('reconnects after an unexpected socket close and resumes data', async () => {
    const sockets: FakeSocket[] = [];
    const states: string[] = [];
    const data: Buffer[] = [];
    const t = createTcpSerialTransport({
      host: HOST, port: 4001,
      connect: () => { const s = new FakeSocket(); sockets.push(s); return s; },
      reconnect: { initialDelayMs: 15, maxDelayMs: 40, factor: 1.5, jitter: 0, maxAttempts: 4 },
    });
    t.on('state', (s: any) => states.push(s.state));
    t.on('data', (d: Buffer) => data.push(d));
    await t.open();
    sockets[0].emit('close', true);
    await waitFor(() => states.includes('reconnecting'));
    await waitFor(() => states.filter((s) => s === 'ready').length >= 2);
    expect(sockets.length).toBe(2);
    expect(t.state).toBe('ready');
    sockets[1].emit('data', Buffer.from('after'));
    expect(data.map((b) => b.toString())).toEqual(['after']);
    await t.close();
    expect(states).toContain('closed');
  });

  it('stops after maxAttempts with MAX_RETRIES error + close(true)', async () => {
    let calls = 0;
    const sockets: FakeSocket[] = [];
    const errors: any[] = [];
    const closed: boolean[] = [];
    const t = createTcpSerialTransport({
      host: HOST, port: 4001,
      connect: () => {
        calls += 1;
        const ok = calls === 1;
        const s = new FakeSocket(ok);
        sockets.push(s);
        return s;
      },
      reconnect: { initialDelayMs: 10, maxDelayMs: 20, factor: 1.2, jitter: 0, maxAttempts: 2 },
    });
    t.on('error', (e: any) => errors.push(e));
    t.on('close', (h: boolean) => closed.push(h));
    await t.open();
    sockets[0].emit('close', true);
    await waitFor(() => t.state === 'error', 3000);
    expect(calls).toBe(3); // initial + 2 retries
    expect(errors[errors.length - 1].code).toBe('MAX_RETRIES');
    expect(closed).toEqual([true]);
    await t.close();
  });

  it('with reconnect disabled an unexpected close becomes a terminal error', async () => {
    const sockets: FakeSocket[] = [];
    const errors: any[] = [];
    const closed: boolean[] = [];
    const t = createTcpSerialTransport({
      host: HOST, port: 4001,
      connect: () => { const s = new FakeSocket(); sockets.push(s); return s; },
      reconnect: false,
    });
    t.on('error', (e: any) => errors.push(e));
    t.on('close', (h: boolean) => closed.push(h));
    await t.open();
    sockets[0].emit('close', true);
    await waitFor(() => t.state === 'error');
    expect(errors.length).toBe(1);
    expect(closed).toEqual([true]);
    await t.close();
  });

  it('writeAsync resolves on write callback and rejects on socket write error', async () => {
    const sockets: FakeSocket[] = [];
    const t = createTcpSerialTransport({
      host: HOST, port: 4001,
      connect: () => { const s = new FakeSocket(); sockets.push(s); return s; },
      reconnect: false,
    });
    await t.open();
    await expect(t.writeAsync('ok')).resolves.toBe(true);
    expect(sockets[0].written).toEqual(['ok']);
    sockets[0].writeError = Object.assign(new Error('EPIPE'), { code: 'EPIPE' });
    await expect(t.writeAsync('fail')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    await t.close();
  });

  it('close during in-flight connect aborts cleanly without error state', async () => {
    const errors: any[] = [];
    let pending: FakeSocket | null = null;
    const t = createTcpSerialTransport({
      host: HOST, port: 4001,
      connect: () => {
        const s = new FakeSocket(true, false);
        pending = s;
        return s;
      },
      reconnect: false,
    });
    t.on('error', (e: any) => errors.push(e));
    const opening = t.open();
    await waitFor(() => !!pending);
    await t.close();
    await expect(opening).rejects.toMatchObject({ code: 'CLOSED' });
    expect(t.state).toBe('closed');
    expect(errors).toEqual([]);
  });

  it('enforces write size and backpressure limits', async () => {
    const sockets: FakeSocket[] = [];
    const t = createTcpSerialTransport({
      host: HOST, port: 4001,
      connect: () => { const s = new FakeSocket(); sockets.push(s); return s; },
      reconnect: false,
      limits: { maxWriteBytes: 4, maxBufferedBytes: 8 },
    });
    await t.open();
    expect(() => t.write('12345')).toThrow(/exceeds/i);
    sockets[0].writableLength = 2048;
    let err: any = null;
    try { t.write('ab'); } catch (e) { err = e; }
    expect(err && err.code).toBe('BACKPRESSURE');
    sockets[0].writableLength = 0;
    expect(t.write('ab')).toBe(true);
    await t.close();
  });
});
