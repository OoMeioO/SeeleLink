/**
 * Loopback TCP / RFC2217 simulator + production transport integration tests.
 *
 * Drives the real `electron/serial-transport.cjs` TCP adapter against the
 * test-side simulator over real loopback sockets (the transport still applies
 * the tailnet target policy; the injected `connect` maps the validated tailnet
 * endpoint to 127.0.0.1:<simPort>). RFC2217 wire assertions use raw sockets
 * and manually built frames so the simulator remains an independent oracle.
 */
import { describe, it, expect, afterEach } from 'vitest';
import net from 'net';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  createTeilNetSimulator,
  IAC,
  DO,
  WILL,
  WONT,
  DONT,
  SB,
  SE,
  COM_PORT_OPTION,
  BINARY_OPTION,
  SUB,
  deterministicPattern,
} = require('../support/teilnet-simulator.cjs');
const { createTcpSerialTransport } = require('../../electron/serial-transport.cjs');

const sims: any[] = [];

afterEach(async () => {
  while (sims.length > 0) {
    const sim = sims.pop();
    try { await sim.close(); } catch (e) { /* ignore */ }
  }
});

async function makeSim(options: any) {
  const sim = await createTeilNetSimulator(options);
  sims.push(sim);
  return sim;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  if (!predicate()) throw new Error(`timed out waiting for ${label}`);
}

function connectTransport(sim: any, deviceIndex = 0, extra: any = {}) {
  const device = sim.device(deviceIndex);
  const connectCalls: any[] = [];
  const transport = createTcpSerialTransport({
    host: '100.64.0.10',
    port: 4001,
    timeoutMs: 2000,
    // Simulator tests assert terminal FIN/RST/refused behavior; production
    // reconnect defaults to enabled, so opt out here unless overridden.
    reconnect: false,
    ...extra,
    connect: (opts: any) => {
      connectCalls.push(opts);
      return net.connect({ host: sim.host, port: device.port });
    },
  });
  return { transport, connectCalls, device };
}

function trackTransport(transport: any) {
  const chunks: Buffer[] = [];
  const closes: boolean[] = [];
  const errors: any[] = [];
  transport.on('data', (d: any) => chunks.push(Buffer.from(d)));
  transport.on('close', (hadError: boolean) => closes.push(!!hadError));
  transport.on('error', (e: any) => errors.push(e));
  return {
    chunks,
    closes,
    errors,
    bytes: () => Buffer.concat(chunks),
    text: () => Buffer.concat(chunks).toString('utf8'),
  };
}

function connectRaw(host: string, port: number) {
  return new Promise<any>((resolve, reject) => {
    const socket = net.connect({ host, port });
    const state: any = {
      socket,
      chunks: [] as Buffer[],
      closed: false,
      ended: false,
      errors: [] as any[],
    };
    socket.on('data', (c) => state.chunks.push(Buffer.from(c)));
    socket.on('close', () => { state.closed = true; });
    socket.on('end', () => { state.ended = true; });
    socket.on('error', (e) => { state.errors.push(e); });
    socket.once('connect', () => resolve(state));
    socket.once('error', reject);
  });
}

function rawBytes(state: any) {
  return Buffer.concat(state.chunks);
}

function clearRaw(state: any) {
  state.chunks.length = 0;
}

function buildSb(sub: number, value: Buffer = Buffer.alloc(0)) {
  const payload = Buffer.concat([Buffer.from([sub]), value]);
  return Buffer.concat([
    Buffer.from([IAC, SB, COM_PORT_OPTION]),
    escapeTestIac(payload),
    Buffer.from([IAC, SE]),
  ]);
}

function escapeTestIac(buf: Buffer) {
  const out: number[] = [];
  for (const b of buf) {
    out.push(b);
    if (b === IAC) out.push(IAC);
  }
  return Buffer.from(out);
}

function extractNegotiations(buf: Buffer) {
  const out: any[] = [];
  for (let i = 0; i + 2 < buf.length; i++) {
    if (buf[i] !== IAC) continue;
    const cmd = buf[i + 1];
    if (cmd === WILL || cmd === WONT || cmd === DO || cmd === DONT) {
      out.push({ cmd, option: buf[i + 2] });
      i += 2;
    }
  }
  return out;
}

function extractSuboptionFrames(buf: Buffer) {
  const frames: any[] = [];
  for (let i = 0; i < buf.length; i++) {
    if (!(buf[i] === IAC && buf[i + 1] === SB && buf[i + 2] === COM_PORT_OPTION)) continue;
    let j = i + 3;
    const payload: number[] = [];
    let ok = false;
    while (j < buf.length) {
      if (buf[j] === IAC) {
        if (buf[j + 1] === SE) { ok = true; j += 2; break; }
        if (buf[j + 1] === IAC) { payload.push(255); j += 2; continue; }
        break;
      }
      payload.push(buf[j]);
      j += 1;
    }
    if (ok && payload.length > 0) {
      frames.push({ sub: payload[0], value: Buffer.from(payload.slice(1)) });
      i = j - 1;
    }
  }
  return frames;
}

function decodeEscapedData(buf: Buffer) {
  const out: number[] = [];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === IAC && buf[i + 1] === IAC) {
      out.push(255);
      i += 1;
    } else {
      out.push(buf[i]);
    }
  }
  return Buffer.from(out);
}

async function waitSubReply(state: any, sub: number, timeoutMs = 1500) {
  await waitFor(
    () => extractSuboptionFrames(rawBytes(state)).some((f: any) => f.sub === sub + 100),
    timeoutMs,
    `suboption reply ${sub + 100}`,
  );
  return extractSuboptionFrames(rawBytes(state)).find((f: any) => f.sub === sub + 100);
}

async function exchangeSub(state: any, sub: number, value: Buffer) {
  clearRaw(state);
  state.socket.write(buildSb(sub, value));
  return waitSubReply(state, sub);
}

describe('simulator + production TCP transport (raw mode)', () => {
  it('connects through the tailnet policy and echoes binary bytes transparently', async () => {
    const sim = await makeSim({ mode: 'raw', devices: [{ profile: 'echo' }] });
    const { transport, connectCalls } = connectTransport(sim);
    const out = trackTransport(transport);
    expect(transport.kind).toBe('tcp');
    expect(transport.isOpen).toBe(false);
    await transport.open();
    expect(transport.isOpen).toBe(true);
    expect(connectCalls).toEqual([{ host: '100.64.0.10', port: 4001 }]);

    const payload = Buffer.from([0x00, 0xff, 0x0d, 0x0a, 0x7f, 0x80, 0xfe, 0x01, 0xff]);
    transport.write(payload);
    await waitFor(() => out.bytes().length >= payload.length, 1500, 'echo payload');
    expect(out.bytes().equals(payload)).toBe(true);

    await transport.close();
    expect(transport.isOpen).toBe(false);
    await waitFor(() => out.closes.length > 0, 500, 'transport close event');
    expect(sim.device(0).stats.connections).toBe(1);
    const result = await sim.close();
    expect(result.residualConnections).toBe(0);
  });

  it('still rejects non-tailnet targets before creating a socket', async () => {
    const sim = await makeSim({ mode: 'raw', devices: [{ profile: 'echo' }] });
    let called = 0;
    expect(() => createTcpSerialTransport({
      host: '127.0.0.1',
      port: sim.device(0).port,
      connect: () => { called++; throw new Error('should not connect'); },
    })).toThrow();
    expect(called).toBe(0);
  });

  it('supports line, silent and binary profiles', async () => {
    const sim = await makeSim({
      mode: 'raw',
      devices: [
        { profile: 'line' },
        { profile: 'silent' },
        { profile: 'binary' },
      ],
    });

    const line = connectTransport(sim, 0);
    const lineOut = trackTransport(line.transport);
    await line.transport.open();
    line.transport.write('ping\n');
    await waitFor(() => lineOut.text().includes('PONG\r\n'), 1500, 'line PONG');
    line.transport.write('hello\r\n');
    await waitFor(() => lineOut.text().includes('OK:hello\r\n'), 1500, 'line OK');
    line.transport.write('id\r\n');
    await waitFor(() => lineOut.text().includes('SIM-LINE\r\n'), 1500, 'line id');
    await line.transport.close();

    const silent = connectTransport(sim, 1);
    const silentOut = trackTransport(silent.transport);
    await silent.transport.open();
    silent.transport.write(Buffer.from('abc'));
    await sleep(60);
    expect(silentOut.bytes().length).toBe(0);
    expect(silent.transport.isOpen).toBe(true);
    expect(sim.device(1).stats.bytesIn).toBe(3);
    await silent.transport.close();

    const binary = connectTransport(sim, 2);
    const binaryOut = trackTransport(binary.transport);
    await binary.transport.open();
    binary.transport.write(Buffer.from([0x01]));
    const pattern = deterministicPattern();
    await waitFor(() => binaryOut.bytes().length >= pattern.length, 1500, 'binary pattern');
    expect(binaryOut.bytes().equals(pattern)).toBe(true);
    expect(binaryOut.bytes().includes(0xff)).toBe(true);
    await binary.transport.close();
  });

  it('keeps multiple simulator devices isolated', async () => {
    const sim = await makeSim({
      mode: 'raw',
      devices: [{ profile: 'echo' }, { profile: 'line' }],
    });
    const a = connectTransport(sim, 0);
    const b = connectTransport(sim, 1);
    const outA = trackTransport(a.transport);
    const outB = trackTransport(b.transport);
    await a.transport.open();
    await b.transport.open();
    a.transport.write('alpha');
    b.transport.write('ping\n');
    await waitFor(() => outA.text() === 'alpha', 1500, 'device A echo');
    await waitFor(() => outB.text() === 'PONG\r\n', 1500, 'device B line');
    expect(outA.text()).not.toContain('PONG');
    expect(outB.text()).not.toContain('alpha');
    await a.transport.close();
    await b.transport.close();
  });

  it('closes on server FIN and RST (flaky profile)', async () => {
    const sim = await makeSim({
      mode: 'raw',
      devices: [
        { profile: 'flaky', options: { closeAfterBytes: 4, closeMode: 'fin' } },
        { profile: 'flaky', options: { closeAfterBytes: 4, closeMode: 'rst' } },
        { profile: 'flaky', options: { closeAfterMs: 30, closeMode: 'fin' } },
      ],
    });

    const fin = connectTransport(sim, 0);
    const finOut = trackTransport(fin.transport);
    await fin.transport.open();
    fin.transport.write('abcd');
    await waitFor(() => finOut.closes.length > 0, 1000, 'FIN close');
    expect(fin.transport.isOpen).toBe(false);

    const rst = connectTransport(sim, 1);
    const rstOut = trackTransport(rst.transport);
    await rst.transport.open();
    rst.transport.write('abcd');
    await waitFor(() => rstOut.closes.length > 0, 1000, 'RST close');
    expect(rst.transport.isOpen).toBe(false);

    const timed = connectTransport(sim, 2);
    const timedOut = trackTransport(timed.transport);
    await timed.transport.open();
    await waitFor(() => timedOut.closes.length > 0, 1000, 'timed close');
    expect(timed.transport.isOpen).toBe(false);
  });

  it('flap protection: first K connections fail, then the device works', async () => {
    const sim = await makeSim({ mode: 'raw', devices: [{ profile: 'echo' }] });
    const device = sim.device(0);
    device.setFlap({ failFirst: 2, mode: 'fin' });

    async function attempt() {
      const { transport } = connectTransport(sim);
      const out = trackTransport(transport);
      try {
        await transport.open();
      } catch (e) {
        return { ok: false };
      }
      transport.write('hi');
      try {
        await waitFor(() => out.text() === 'hi', 250, 'flap echo');
        await transport.close();
        return { ok: true };
      } catch (e) {
        try { await transport.close(); } catch (e2) { /* ignore */ }
        return { ok: false };
      }
    }

    expect((await attempt()).ok).toBe(false);
    expect((await attempt()).ok).toBe(false);
    expect((await attempt()).ok).toBe(true);
    expect(device.stats.flakyFailures).toBe(2);
    expect(device.stats.connections).toBe(3);
  });

  it('reports ECONNREFUSED when stopped and reconnects after restart / port change', async () => {
    const sim = await makeSim({ mode: 'raw', devices: [{ profile: 'echo' }] });
    const device = sim.device(0);
    const oldPort = device.port;
    await device.stop();

    const refused = connectTransport(sim);
    const refusedOut = trackTransport(refused.transport);
    await expect(refused.transport.open()).rejects.toThrow(/ECONNREFUSED/);
    expect(refused.transport.isOpen).toBe(false);
    expect(refusedOut.closes.length).toBeGreaterThanOrEqual(0);

    await device.start();
    expect(device.port).toBe(oldPort);
    const again = connectTransport(sim);
    const againOut = trackTransport(again.transport);
    await again.transport.open();
    again.transport.write('back');
    await waitFor(() => againOut.text() === 'back', 1500, 'restart echo');
    await again.transport.close();

    const newPort = await device.restart({ newPort: true });
    expect(newPort).not.toBe(oldPort);
    const moved = connectTransport(sim);
    const movedOut = trackTransport(moved.transport);
    await moved.transport.open();
    moved.transport.write('moved');
    await waitFor(() => movedOut.text() === 'moved', 1500, 'new port echo');
    await moved.transport.close();

    const stale = connectTransport(sim);
    trackTransport(stale.transport);
    // The injected connect uses the device's current port, so point at the old port explicitly.
    const staleTransport = createTcpSerialTransport({
      host: '100.64.0.10',
      port: 4001,
      timeoutMs: 1500,
      connect: () => net.connect({ host: sim.host, port: oldPort }),
    });
    trackTransport(staleTransport);
    await expect(staleTransport.open()).rejects.toThrow(/ECONNREFUSED/);
  });

  it('handles half-open connections and resumes reading', async () => {
    const sim = await makeSim({ mode: 'raw', devices: [{ profile: 'echo' }] });
    const device = sim.device(0);
    const { transport } = connectTransport(sim);
    const out = trackTransport(transport);
    await transport.open();
    transport.write('x');
    await waitFor(() => out.text() === 'x', 1500, 'initial echo');

    device.halfOpen();
    transport.write('y');
    await sleep(60);
    expect(out.text()).toBe('x');
    expect(transport.isOpen).toBe(true);

    device.resumeReading();
    await waitFor(() => out.text() === 'xy', 1500, 'resumed echo');

    device.resetConnections('rst');
    await waitFor(() => out.closes.length > 0, 1000, 'rst close after half-open');
    expect(transport.isOpen).toBe(false);
  });

  it('supports paused writes, slow chunked writes and coalescing', async () => {
    const sim = await makeSim({ mode: 'raw', devices: [{ profile: 'echo' }] });
    const device = sim.device(0);
    const { transport } = connectTransport(sim);
    const out = trackTransport(transport);
    await transport.open();

    device.pauseWrites();
    transport.write('abc');
    await sleep(40);
    expect(out.bytes().length).toBe(0);
    device.resumeWrites();
    await waitFor(() => out.text() === 'abc', 1500, 'resumed writes');

    device.setFault({ writeChunkSize: 1, writeDelayMs: 4 });
    const writesBefore = device.stats.writes;
    transport.write('hello');
    await waitFor(() => out.text() === 'abchello', 1500, 'chunked writes');
    expect(device.stats.writes - writesBefore).toBeGreaterThanOrEqual(5);

    device.setFault({ writeChunkSize: 0, writeDelayMs: 0, coalesce: true });
    const coalesceBefore = device.stats.writes;
    clearRaw({ chunks: out.chunks });
    device.send(Buffer.from('a'));
    device.send(Buffer.from('b'));
    await waitFor(() => out.text() === 'ab', 1500, 'coalesced writes');
    expect(device.stats.writes - coalesceBefore).toBe(1);
    await transport.close();
  });

  it('applies backpressure when the simulator pauses reading', async () => {
    const sim = await makeSim({ mode: 'raw', devices: [{ profile: 'echo' }] });
    const device = sim.device(0);
    const { transport } = connectTransport(sim);
    trackTransport(transport);
    await transport.open();
    device.pauseReading();
    let sawBackpressure = false;
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    for (let i = 0; i < 96 && !sawBackpressure; i++) {
      const ok = transport.write(chunk);
      if (ok === false) sawBackpressure = true;
    }
    expect(sawBackpressure).toBe(true);
    device.resumeReading();
    await transport.close();
    expect(transport.isOpen).toBe(false);
  });

  it('cleans up repeated connect/close cycles with no residual sockets', async () => {
    const sim = await makeSim({ mode: 'raw', devices: [{ profile: 'echo' }] });
    for (let i = 0; i < 20; i++) {
      const { transport } = connectTransport(sim);
      const out = trackTransport(transport);
      await transport.open();
      transport.write(`m${i}`);
      await waitFor(() => out.text() === `m${i}`, 1000, `echo ${i}`);
      await transport.close();
    }
    expect(sim.device(0).stats.connections).toBe(20);
    expect(sim.device(0).sockets.size).toBe(0);
    const result = await sim.close();
    expect(result.residualConnections).toBe(0);
  });
});

describe('simulator RFC2217 mode (independent raw-socket oracle)', () => {
  it('negotiates COM-PORT-OPTION and BINARY in both directions', async () => {
    const sim = await makeSim({ mode: 'rfc2217', devices: [{ profile: 'echo' }] });
    const state = await connectRaw(sim.host, sim.device(0).port);

    state.socket.write(Buffer.from([IAC, WILL, COM_PORT_OPTION]));
    await waitFor(
      () => extractNegotiations(rawBytes(state)).some((n) => n.cmd === DO && n.option === COM_PORT_OPTION),
      1000,
      'DO 44',
    );

    clearRaw(state);
    state.socket.write(Buffer.from([IAC, DO, COM_PORT_OPTION]));
    await waitFor(
      () => extractNegotiations(rawBytes(state)).some((n) => n.cmd === WILL && n.option === COM_PORT_OPTION),
      1000,
      'WILL 44',
    );

    clearRaw(state);
    state.socket.write(Buffer.from([IAC, DO, BINARY_OPTION]));
    await waitFor(
      () => extractNegotiations(rawBytes(state)).some((n) => n.cmd === WILL && n.option === BINARY_OPTION),
      1000,
      'WILL 0',
    );

    clearRaw(state);
    state.socket.write(Buffer.from([IAC, WILL, BINARY_OPTION]));
    await waitFor(
      () => extractNegotiations(rawBytes(state)).some((n) => n.cmd === DO && n.option === BINARY_OPTION),
      1000,
      'DO 0',
    );

    clearRaw(state);
    state.socket.write(Buffer.from([IAC, DO, 99]));
    await waitFor(
      () => extractNegotiations(rawBytes(state)).some((n) => n.cmd === WONT && n.option === 99),
      1000,
      'WONT 99',
    );

    const options = sim.device(0).stats.negotiations.map((n: any) => `${n.cmd}:${n.option}`);
    expect(options).toContain('WILL:44');
    expect(options).toContain('DO:44');
    expect(options).toContain('DO:0');
    expect(options).toContain('WILL:0');
    state.socket.destroy();
  });

  it('can initiate COM-PORT-OPTION negotiation from the server', async () => {
    const sim = await makeSim({
      mode: 'rfc2217',
      devices: [{ profile: 'echo', fault: { serverInitiate: true } }],
    });
    const state = await connectRaw(sim.host, sim.device(0).port);
    await waitFor(
      () => extractNegotiations(rawBytes(state)).some((n) => n.cmd === WILL && n.option === COM_PORT_OPTION),
      1000,
      'server WILL 44',
    );
    state.socket.destroy();
  });

  it('implements RFC2217 parameter subnegotiation, queries, rejections and notifications', async () => {
    const sim = await makeSim({ mode: 'rfc2217', devices: [{ profile: 'echo' }] });
    const device = sim.device(0);
    const state = await connectRaw(sim.host, device.port);

    const baud = (n: number) => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(n, 0);
      return b;
    };

    let reply = await exchangeSub(state, SUB.SET_BAUDRATE, baud(115200));
    expect(reply.value.readUInt32BE(0)).toBe(115200);
    expect(device.state.baudRate).toBe(115200);

    reply = await exchangeSub(state, SUB.SET_BAUDRATE, baud(0));
    expect(reply.value.readUInt32BE(0)).toBe(115200);

    reply = await exchangeSub(state, SUB.SET_BAUDRATE, baud(9600));
    expect(reply.value.readUInt32BE(0)).toBe(9600);
    expect(device.state.baudRate).toBe(9600);

    reply = await exchangeSub(state, SUB.SET_BAUDRATE, baud(12345));
    expect(reply.value.readUInt32BE(0)).toBe(9600);
    expect(device.state.baudRate).toBe(9600);

    reply = await exchangeSub(state, SUB.SET_DATASIZE, Buffer.from([7]));
    expect(reply.value[0]).toBe(7);
    expect(device.state.dataBits).toBe(7);
    reply = await exchangeSub(state, SUB.SET_DATASIZE, Buffer.from([0]));
    expect(reply.value[0]).toBe(7);
    reply = await exchangeSub(state, SUB.SET_DATASIZE, Buffer.from([9]));
    expect(reply.value[0]).toBe(7);

    reply = await exchangeSub(state, SUB.SET_PARITY, Buffer.from([3]));
    expect(reply.value[0]).toBe(3);
    expect(device.state.parityName).toBe('even');
    reply = await exchangeSub(state, SUB.SET_PARITY, Buffer.from([0]));
    expect(reply.value[0]).toBe(3);
    reply = await exchangeSub(state, SUB.SET_PARITY, Buffer.from([6]));
    expect(reply.value[0]).toBe(3);

    reply = await exchangeSub(state, SUB.SET_STOPSIZE, Buffer.from([2]));
    expect(reply.value[0]).toBe(2);
    expect(device.state.stopBits).toBe(2);
    // 1.5 stop bits only valid with 5 data bits.
    reply = await exchangeSub(state, SUB.SET_STOPSIZE, Buffer.from([3]));
    expect(reply.value[0]).toBe(2);
    reply = await exchangeSub(state, SUB.SET_DATASIZE, Buffer.from([5]));
    expect(reply.value[0]).toBe(5);
    reply = await exchangeSub(state, SUB.SET_STOPSIZE, Buffer.from([3]));
    expect(reply.value[0]).toBe(3);
    expect(device.state.stopBits).toBe(1.5);

    reply = await exchangeSub(state, SUB.SET_CONTROL, Buffer.from([0]));
    expect(reply.value[0]).toBe(1);
    reply = await exchangeSub(state, SUB.SET_CONTROL, Buffer.from([2]));
    expect(reply.value[0]).toBe(2);
    expect(device.state.flowControl).toBe(2);
    for (const val of [4, 5, 6, 7, 8, 9, 10, 11]) {
      reply = await exchangeSub(state, SUB.SET_CONTROL, Buffer.from([val]));
      expect(reply.value[0]).toBe(val);
    }
    expect(device.state.break).toBe(false);
    expect(device.state.dtr).toBe(false);
    expect(device.state.rts).toBe(false);
    expect(device.state.inboundFlow).toBe(11);
    reply = await exchangeSub(state, SUB.SET_CONTROL, Buffer.from([99]));
    expect(reply.value[0]).toBe(2);

    reply = await exchangeSub(state, SUB.SET_LINESTATE_MASK, Buffer.from([0x03]));
    expect(reply.value[0]).toBe(0x03);
    reply = await exchangeSub(state, SUB.SET_LINESTATE_MASK, Buffer.from([0]));
    expect(reply.value[0]).toBe(0x03);
    reply = await exchangeSub(state, SUB.SET_MODEMSTATE_MASK, Buffer.from([0xff]));
    expect(reply.value[0]).toBe(0xff);
    reply = await exchangeSub(state, SUB.SET_MODEMSTATE_MASK, Buffer.from([0]));
    expect(reply.value[0]).toBe(0xff);

    reply = await exchangeSub(state, SUB.PURGE_DATA, Buffer.from([3]));
    expect(reply.value[0]).toBe(3);
    expect(device.state.purgeCount).toBe(1);
    reply = await exchangeSub(state, SUB.PURGE_DATA, Buffer.from([0]));
    expect(reply.value[0]).toBe(0);

    clearRaw(state);
    state.socket.write(buildSb(SUB.FLOWCONTROL_SUSPEND));
    let frame = await waitSubReply(state, SUB.FLOWCONTROL_SUSPEND);
    expect(frame.value.length).toBe(0);
    expect(device.state.flowSuspended).toBe(true);

    clearRaw(state);
    state.socket.write(buildSb(SUB.FLOWCONTROL_RESUME));
    frame = await waitSubReply(state, SUB.FLOWCONTROL_RESUME);
    expect(frame.value.length).toBe(0);
    expect(device.state.flowSuspended).toBe(false);

    clearRaw(state);
    device.notifyLinestate(0x05);
    device.notifyModemstate(0x01);
    await waitFor(() => extractSuboptionFrames(rawBytes(state)).length >= 2, 1000, 'notifications');
    const notifications = extractSuboptionFrames(rawBytes(state));
    expect(notifications.some((f: any) => f.sub === SUB.NOTIFY_LINESTATE + 100 && f.value[0] === 0x05)).toBe(true);
    expect(notifications.some((f: any) => f.sub === SUB.NOTIFY_MODEMSTATE + 100 && f.value[0] === 0x01)).toBe(true);

    expect(device.stats.suboptions.length).toBeGreaterThan(20);
    expect(device.stats.rejected.some((r: any) => r.name === 'baudrate')).toBe(true);
    expect(device.stats.rejected.some((r: any) => r.name === 'datasize')).toBe(true);
    expect(device.stats.rejected.some((r: any) => r.name === 'parity')).toBe(true);
    expect(device.stats.rejected.some((r: any) => r.name === 'stopsize')).toBe(true);
    expect(device.stats.rejected.some((r: any) => r.name === 'control')).toBe(true);

    state.socket.destroy();
  });

  it('keeps 8-bit data transparent and escapes IAC IAC in both directions', async () => {
    const sim = await makeSim({ mode: 'rfc2217', devices: [{ profile: 'echo' }] });
    const device = sim.device(0);
    const state = await connectRaw(sim.host, device.port);

    clearRaw(state);
    // Data: 'A', 0xFF (escaped as IAC IAC), 'B'; interleave a negotiation.
    state.socket.write(Buffer.concat([
      Buffer.from('A'),
      Buffer.from([IAC, IAC]),
      Buffer.from([IAC, DO, BINARY_OPTION]),
      Buffer.from('B'),
    ]));
    await waitFor(() => rawBytes(state).length >= 7, 1000, 'escaped echo');
    const raw = rawBytes(state);
    // Strip negotiation bytes (IAC WILL/WONT/DO/DONT x) before decoding data.
    const dataOnly: number[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === IAC && [WILL, WONT, DO, DONT].includes(raw[i + 1])) {
        i += 2;
        continue;
      }
      dataOnly.push(raw[i]);
    }
    expect(decodeEscapedData(Buffer.from(dataOnly)).equals(Buffer.from([0x41, 0xff, 0x42]))).toBe(true);
    expect(device.stats.suboptions.length).toBe(0);
    state.socket.destroy();
  });

  it('handles fragmented and coalesced SB frames', async () => {
    const sim = await makeSim({ mode: 'rfc2217', devices: [{ profile: 'echo' }] });
    const device = sim.device(0);
    const state = await connectRaw(sim.host, device.port);
    const baud = (n: number) => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(n, 0);
      return b;
    };

    // Byte-by-byte fragmentation across IAC/SB boundaries.
    clearRaw(state);
    const frame = buildSb(SUB.SET_BAUDRATE, baud(19200));
    for (const b of frame) {
      state.socket.write(Buffer.from([b]));
      await sleep(1);
    }
    const reply = await waitSubReply(state, SUB.SET_BAUDRATE);
    expect(reply.value.readUInt32BE(0)).toBe(19200);

    // Multiple suboptions coalesced into a single TCP write.
    clearRaw(state);
    state.socket.write(Buffer.concat([
      buildSb(SUB.SET_BAUDRATE, baud(57600)),
      buildSb(SUB.SET_PARITY, Buffer.from([2])),
      buildSb(SUB.SET_DATASIZE, Buffer.from([8])),
    ]));
    await waitFor(() => extractSuboptionFrames(rawBytes(state)).length >= 3, 1000, 'coalesced replies');
    const frames = extractSuboptionFrames(rawBytes(state));
    expect(frames.find((f: any) => f.sub === SUB.SET_BAUDRATE + 100).value.readUInt32BE(0)).toBe(57600);
    expect(frames.find((f: any) => f.sub === SUB.SET_PARITY + 100).value[0]).toBe(2);
    expect(frames.find((f: any) => f.sub === SUB.SET_DATASIZE + 100).value[0]).toBe(8);

    // Inbound fragmentation fault still preserves byte order.
    device.setFault({ fragmentInbound: 1 });
    clearRaw(state);
    state.socket.write(Buffer.from('hello'));
    await waitFor(() => rawBytes(state).length >= 5, 1000, 'fragmented inbound echo');
    expect(rawBytes(state).subarray(0, 5).toString('utf8')).toBe('hello');
    state.socket.destroy();
  });

  it('escapes binary profile output containing 0x00/0xFF', async () => {
    const sim = await makeSim({ mode: 'rfc2217', devices: [{ profile: 'binary' }] });
    const state = await connectRaw(sim.host, sim.device(0).port);
    clearRaw(state);
    state.socket.write(Buffer.from([0x55]));
    const pattern = deterministicPattern();
    await waitFor(() => decodeEscapedData(rawBytes(state)).length >= pattern.length, 1500, 'escaped binary');
    expect(decodeEscapedData(rawBytes(state)).subarray(0, pattern.length).equals(pattern)).toBe(true);
    state.socket.destroy();
  });

  it('handles handshake anomalies: silent, reject, delay, malformed, drop-early', async () => {
    const silentSim = await makeSim({
      mode: 'rfc2217',
      devices: [{ profile: 'echo', fault: { handshake: 'silent' } }],
    });
    const silent = await connectRaw(silentSim.host, silentSim.device(0).port);
    silent.socket.write(Buffer.from([IAC, WILL, COM_PORT_OPTION]));
    await sleep(60);
    expect(rawBytes(silent).length).toBe(0);
    expect(silentSim.device(0).stats.negotiations.length).toBe(1);
    silent.socket.destroy();

    const rejectSim = await makeSim({
      mode: 'rfc2217',
      devices: [{ profile: 'echo', fault: { handshake: 'reject' } }],
    });
    const reject = await connectRaw(rejectSim.host, rejectSim.device(0).port);
    clearRaw(reject);
    reject.socket.write(Buffer.from([IAC, DO, COM_PORT_OPTION]));
    await waitFor(
      () => extractNegotiations(rawBytes(reject)).some((n) => n.cmd === WONT && n.option === COM_PORT_OPTION),
      1000,
      'WONT 44',
    );
    clearRaw(reject);
    reject.socket.write(Buffer.from([IAC, WILL, COM_PORT_OPTION]));
    await waitFor(
      () => extractNegotiations(rawBytes(reject)).some((n) => n.cmd === DONT && n.option === COM_PORT_OPTION),
      1000,
      'DONT 44',
    );
    reject.socket.destroy();

    const delaySim = await makeSim({
      mode: 'rfc2217',
      devices: [{ profile: 'echo', fault: { handshake: 'delay', handshakeDelayMs: 70 } }],
    });
    const delayed = await connectRaw(delaySim.host, delaySim.device(0).port);
    const started = Date.now();
    delayed.socket.write(Buffer.from([IAC, WILL, COM_PORT_OPTION]));
    await sleep(20);
    expect(rawBytes(delayed).length).toBe(0);
    await waitFor(
      () => extractNegotiations(rawBytes(delayed)).some((n) => n.cmd === DO && n.option === COM_PORT_OPTION),
      1000,
      'delayed DO 44',
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    delayed.socket.destroy();

    const malformedSim = await makeSim({
      mode: 'rfc2217',
      devices: [{ profile: 'echo', fault: { handshake: 'malformed' } }],
    });
    const malformed = await connectRaw(malformedSim.host, malformedSim.device(0).port);
    await waitFor(() => rawBytes(malformed).length > 0, 1000, 'malformed frame');
    expect(rawBytes(malformed).includes(Buffer.from([IAC, SB, COM_PORT_OPTION, SUB.SET_BAUDRATE, 0x00]))).toBe(true);
    expect(malformedSim.device(0).stats.malformedFramesSent).toBe(1);
    malformed.socket.destroy();

    const dropSim = await makeSim({
      mode: 'rfc2217',
      devices: [{ profile: 'echo', fault: { handshake: 'drop-early', handshakeDropMs: 5 } }],
    });
    const dropped = await connectRaw(dropSim.host, dropSim.device(0).port);
    await waitFor(() => dropped.closed, 1000, 'drop-early close');
    expect(dropped.closed).toBe(true);
  });

  it('recovers from malformed/oversize SB and negotiation floods', async () => {
    const sim = await makeSim({
      mode: 'rfc2217',
      devices: [{ profile: 'echo' }],
      maxSuboptionLength: 32,
    });
    const device = sim.device(0);
    const state = await connectRaw(sim.host, device.port);

    // Malformed SB: IAC inside SB followed by something other than SE/IAC.
    clearRaw(state);
    state.socket.write(Buffer.from([IAC, SB, COM_PORT_OPTION, SUB.SET_BAUDRATE, 0x00, IAC, 0x05, 0x41]));
    state.socket.write(Buffer.from([IAC, SE]));
    await waitFor(() => device.stats.protocolErrors.some((e: any) => e.type === 'malformed-sb'), 1000, 'malformed-sb');
    clearRaw(state);
    state.socket.write(Buffer.from('ok'));
    await waitFor(() => rawBytes(state).toString('utf8').includes('ok'), 1000, 'echo after malformed');

    // Oversize SB is bounded and discarded until IAC SE.
    clearRaw(state);
    const big = Buffer.alloc(100, 0x41);
    state.socket.write(Buffer.concat([
      Buffer.from([IAC, SB, COM_PORT_OPTION, SUB.SET_BAUDRATE]),
      big,
      Buffer.from([IAC, SE]),
    ]));
    await waitFor(() => device.stats.protocolErrors.some((e: any) => e.type === 'sb-overflow'), 1000, 'sb-overflow');
    clearRaw(state);
    state.socket.write(Buffer.from('alive'));
    await waitFor(() => rawBytes(state).toString('utf8').includes('alive'), 1000, 'echo after overflow');

    // Negotiation flood stays responsive.
    clearRaw(state);
    const flood = Buffer.alloc(200 * 3);
    for (let i = 0; i < 200; i++) {
      flood[i * 3] = IAC;
      flood[i * 3 + 1] = DO;
      flood[i * 3 + 2] = COM_PORT_OPTION;
    }
    state.socket.write(flood);
    await waitFor(() => device.stats.negotiations.length >= 200, 1500, 'flood negotiations');
    await waitFor(
      () => extractNegotiations(rawBytes(state)).filter((n) => n.cmd === WILL && n.option === COM_PORT_OPTION).length >= 200,
      1500,
      'flood replies',
    );
    clearRaw(state);
    state.socket.write(Buffer.from('still-here'));
    await waitFor(() => rawBytes(state).toString('utf8').includes('still-here'), 1000, 'echo after flood');
    state.socket.destroy();
  });
});
