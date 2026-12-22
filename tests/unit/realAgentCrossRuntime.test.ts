/**
 * Cross-runtime tests: real Python Device Agent + PTY + production Node
 * Device Agent transport (phase 2 review fixes P2-BLK-01 / P2-BLK-02 /
 * P2-MED-02).
 *
 * Covers:
 *   - /dev/serial/by-id/... alias requested by client while the Agent reports
 *     the realpath in device:serial:open and serial:data.dev (RX non-zero)
 *   - serial_idle_timeout expiry -> Agent serial:closed -> client reconnects,
 *     re-opens and writes again
 *   - hot-unplug (PTY master close) -> Agent cleans up + serial:closed ->
 *     client reconnects after replug and resumes RX
 */
import { describe, it, expect } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createDeviceAgentTransport } = require('../../electron/net-serial.cjs');

const ROOT = join(__dirname, '..', '..');
const HELPER = join(__dirname, 'helpers', 'real_agent_pty.py');
const TOKEN = 'real-agent-cross-runtime-token-123';
const HOST = '100.77.89.56';

function waitFor(predicate: () => boolean, timeoutMs = 4000, intervalMs = 10): Promise<void> {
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

interface RealAgent {
  child: ChildProcessWithoutNullStreams;
  ready: { port: number; alias: string; real: string; slave: string };
  cmd: (obj: Record<string, unknown>, timeoutMs?: number) => Promise<any>;
  stop: () => Promise<void>;
  stderr: () => string;
}

async function startRealAgent(env: Record<string, string> = {}): Promise<RealAgent> {
  const child = spawn(process.env.PYTHON || 'python3', ['-u', HELPER, ROOT], {
    env: {
      ...process.env,
      PYTHONPATH: join(ROOT, 'agent'),
      SEELELINK_TEST_TOKEN: TOKEN,
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderrText = '';
  child.stderr.on('data', (chunk) => { stderrText += chunk.toString(); });
  let buffer = '';
  const lines: any[] = [];
  const waiters: Array<(obj: any) => void> = [];
  let exited = false;
  let exitCode: number | null = null;

  const dispatchLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let obj: any;
    try { obj = JSON.parse(trimmed); } catch (e) { return; }
    const waiter = waiters.shift();
    if (waiter) waiter(obj);
    else lines.push(obj);
  };

  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      dispatchLine(line);
    }
  });
  child.on('exit', (code) => {
    exited = true;
    exitCode = code;
  });

  const nextLine = (timeoutMs = 8000): Promise<any> => {
    if (lines.length) return Promise.resolve(lines.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`real agent helper timeout (exit=${exitCode}); stderr: ${stderrText.slice(-2000)}`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      waiters.push((obj) => { clearTimeout(timer); resolve(obj); });
      if (exited) {
        clearTimeout(timer);
        reject(new Error(`real agent helper exited (${exitCode}); stderr: ${stderrText.slice(-2000)}`));
      }
    });
  };

  const cmd = async (obj: Record<string, unknown>, timeoutMs = 5000) => {
    if (exited) throw new Error(`real agent helper exited (${exitCode}); stderr: ${stderrText.slice(-2000)}`);
    child.stdin.write(JSON.stringify(obj) + '\n');
    return await nextLine(timeoutMs);
  };

  let ready: any;
  try {
    ready = await nextLine(10000);
  } catch (e) {
    try { child.kill('SIGKILL'); } catch (err) { /* ignore */ }
    throw e;
  }
  if (!ready || !ready.ok) {
    try { child.kill('SIGKILL'); } catch (err) { /* ignore */ }
    throw new Error(`real agent helper failed to start: ${JSON.stringify(ready)} stderr: ${stderrText.slice(-2000)}`);
  }

  const stop = async () => {
    if (exited) return;
    try { await cmd({ cmd: 'exit' }, 1500); } catch (e) { /* ignore */ }
    if (!exited) {
      try { child.stdin.end(); } catch (e) { /* ignore */ }
      try { child.kill('SIGTERM'); } catch (e) { /* ignore */ }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
          resolve();
        }, 1500);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  };

  return { child, ready, cmd, stop, stderr: () => stderrText };
}

function makeTransport(agent: RealAgent, extra: Record<string, unknown> = {}) {
  return createDeviceAgentTransport({
    host: HOST,
    port: 9400,
    token: TOKEN,
    device: agent.ready.alias,
    resolveTarget: async () => ({
      allowed: true,
      host: HOST,
      connectHost: '127.0.0.1',
      port: agent.ready.port,
      endpoint: `${HOST}:9400`,
    }),
    timeouts: { connectMs: 3000, requestMs: 3000, heartbeatIntervalMs: 100, heartbeatTimeoutMs: 1000, writeTimeoutMs: 1500 },
    ...extra,
  });
}

describe.skipIf(process.platform === 'win32')('real Python Device Agent <-> Node transport (cross-runtime)', () => {
  it('receives RX via /dev/serial/by-id alias using Agent-reported realpath (P2-BLK-01)', async () => {
    const agent = await startRealAgent();
    const transport = makeTransport(agent);
    const data: Buffer[] = [];
    transport.on('data', (d: Buffer) => data.push(d));
    try {
      await transport.open();
      const status = transport.getStatus();
      expect(status.state).toBe('ready');
      expect(status.requestedDevice).toBe(agent.ready.alias);
      expect(status.device).toBe(agent.ready.real);
      expect(status.device).not.toBe(agent.ready.alias);

      const rx = await agent.cmd({ cmd: 'write-master', data: Buffer.from('alias-rx-bytes').toString('base64') });
      expect(rx.ok).toBe(true);
      await waitFor(() => data.length > 0, 3000);
      expect(Buffer.concat(data).toString()).toContain('alias-rx-bytes');

      // TX path also works through the alias.
      await expect(transport.writeAsync(Buffer.from('alias-tx'))).resolves.toBe(true);
      const read = await agent.cmd({ cmd: 'read-master', timeoutMs: 1000, minBytes: 8 });
      expect(read.ok).toBe(true);
      expect(Buffer.from(read.data, 'base64').toString()).toBe('alias-tx');
    } finally {
      await transport.close();
      await agent.stop();
    }
  }, 20000);

  it('auto-recovers after Agent serial_idle_timeout expiry and re-opens serial (P2-BLK-02)', async () => {
    const agent = await startRealAgent({
      SEELELINK_TEST_IDLE_TIMEOUT: '0.6',
      SEELELINK_TEST_SESSION_TTL: '10',
    });
    const states: string[] = [];
    const errors: string[] = [];
    const transport = makeTransport(agent, {
      reconnect: { initialDelayMs: 50, maxDelayMs: 100, factor: 1.5, jitter: 0, maxAttempts: 10 },
    });
    transport.on('state', (s: any) => states.push(s.state));
    transport.on('error', (e: any) => errors.push(`${e.code}:${e.message}`));
    try {
      await transport.open();
      expect(transport.state).toBe('ready');
      await waitFor(() => states.includes('reconnecting'), 4000);
      await waitFor(() => states.filter((s) => s === 'ready').length >= 2 && transport.state === 'ready', 4000);
      expect(errors).toEqual([]);
      const openInfo = await agent.cmd({ cmd: 'serial-open' });
      expect(openInfo.open).toBeTruthy();
      expect(openInfo.open.device).toBe(agent.ready.real);

      await expect(transport.writeAsync(Buffer.from('after-idle-recovery'))).resolves.toBe(true);
      const read = await agent.cmd({ cmd: 'read-master', timeoutMs: 1000, minBytes: 19 });
      expect(read.ok).toBe(true);
      expect(Buffer.from(read.data, 'base64').toString()).toContain('after-idle-recovery');
    } finally {
      await transport.close();
      await agent.stop();
    }
  }, 20000);

  it('handles hot-unplug (serial:closed + session cleanup) and recovers after replug', async () => {
    const agent = await startRealAgent({ SEELELINK_TEST_IDLE_TIMEOUT: '300', SEELELINK_TEST_SESSION_TTL: '3600' });
    const states: string[] = [];
    const errors: string[] = [];
    const data: Buffer[] = [];
    const transport = makeTransport(agent, {
      reconnect: { initialDelayMs: 100, maxDelayMs: 150, factor: 1.2, jitter: 0, maxAttempts: 20 },
    });
    transport.on('state', (s: any) => states.push(s.state));
    transport.on('error', (e: any) => errors.push(`${e.code}:${e.message}`));
    transport.on('data', (d: Buffer) => data.push(d));
    try {
      await transport.open();
      expect(transport.state).toBe('ready');
      expect(transport.getStatus().device).toBe(agent.ready.real);

      await agent.cmd({ cmd: 'close-master' });
      await waitFor(() => states.includes('reconnecting'), 4000);
      // Agent read thread must clear the stale session and publish serial:closed.
      let openInfo = await agent.cmd({ cmd: 'serial-open' });
      // Poll serial-open until the Agent session is cleared.
      const deadline = Date.now() + 3000;
      while (openInfo.open && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
        openInfo = await agent.cmd({ cmd: 'serial-open' });
      }
      expect(openInfo.open).toBeNull();

      const replug = await agent.cmd({ cmd: 'replug' });
      expect(replug.ok).toBe(true);
      await waitFor(() => transport.state === 'ready' && states.filter((s) => s === 'ready').length >= 2, 5000);
      expect(transport.getStatus().device).toBe(replug.real);

      await agent.cmd({ cmd: 'write-master', data: Buffer.from('after-replug-rx').toString('base64') });
      await waitFor(() => data.some((b) => b.toString().includes('after-replug-rx')), 3000);
      expect(errors).toEqual([]);
    } finally {
      await transport.close();
      await agent.stop();
    }
  }, 25000);
});
