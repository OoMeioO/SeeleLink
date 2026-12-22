/**
 * Cross-runtime integration: real Python Device Agent + production Node
 * createDeviceAgentTransport over loopback HTTP/WS and a real PTY.
 *
 * Uses tests/support/real_agent_pty_bridge.py (test-only) which runs the real
 * `agent/seelelink_agent` against a PTY and maps a virtual
 * `/dev/serial/by-id/...` alias to the PTY realpath (simulating Linux symlink
 * realpath behavior without touching production code).
 *
 * Covers:
 *   - P2-BLK-01: alias requested, Agent publishes realpath in open/serial:data
 *   - P2-BLK-02: serial_idle_timeout / serial_session_ttl -> serial:closed ->
 *     client reconnects and re-executes device:serial:open
 */
import { describe, it, expect, afterEach } from 'vitest';
import { spawn, spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createDeviceAgentTransport, DEFAULT_AGENT_PORT } = require('../../electron/net-serial.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const HELPER = path.resolve(__dirname, '../support/real_agent_pty_bridge.py');
const PYTHON = process.env.PYTHON || 'python3';
const TOKEN = 'sentinel-agent-token-12345';
const HOST = '100.77.89.56';

const pythonCheck = process.platform === 'win32'
  ? { status: 1 }
  : spawnSync(PYTHON, ['--version'], { encoding: 'utf8' });
const pythonOk = pythonCheck.status === 0;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(10);
  }
  if (!predicate()) throw new Error(`timed out waiting for ${label}`);
}

const cleanups: Array<() => Promise<any>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    try { await fn(); } catch (e) { /* ignore */ }
  }
});

async function startRealAgent(extraArgs: string[] = []) {
  const proc = spawn(PYTHON, [HELPER, '--token', TOKEN, ...extraArgs], {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdoutBuf = '';
  let stderrBuf = '';
  proc.stderr.on('data', (d) => { stderrBuf += d.toString(); });

  const ready = new Promise<any>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`real Agent did not start in time; stderr: ${stderrBuf.slice(-500)}`));
    }, 8000);
    if (typeof timer.unref === 'function') timer.unref();
    proc.stdout.on('data', (d) => {
      stdoutBuf += d.toString();
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg && msg.type === 'ready' && !settled) {
            settled = true;
            clearTimeout(timer);
            resolve(msg);
          }
        } catch (e) { /* ignore non-JSON log lines */ }
      }
    });
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    proc.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`real Agent exited early (code=${code} signal=${signal}); stderr: ${stderrBuf.slice(-800)}`));
    });
  });

  let info: any;
  try {
    info = await ready;
  } catch (e) {
    try { proc.kill('SIGKILL'); } catch (e2) { /* ignore */ }
    throw e;
  }

  const handle = {
    proc,
    info,
    stopped: false,
    get stderr() { return stderrBuf; },
    async stop() {
      if (handle.stopped) return;
      handle.stopped = true;
      try { proc.stdin.write('QUIT\n'); } catch (e) { /* ignore */ }
      const exited = new Promise<void>((resolve) => {
        if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
        proc.once('exit', () => resolve());
      });
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch (e) { /* ignore */ }
      }, 1500);
      if (typeof timer.unref === 'function') timer.unref();
      await exited;
      clearTimeout(timer);
    },
  };
  cleanups.push(() => handle.stop());
  return handle;
}

function makeRealTransport(info: any, options: any = {}) {
  const transport = createDeviceAgentTransport({
    host: HOST,
    port: info.port,
    token: TOKEN,
    device: options.device !== undefined ? options.device : info.alias,
    resolveTarget: async () => ({
      allowed: true,
      host: HOST,
      connectHost: '127.0.0.1',
      port: info.port,
      endpoint: `${HOST}:${DEFAULT_AGENT_PORT}`,
    }),
    timeouts: {
      connectMs: 3000,
      requestMs: 3000,
      heartbeatIntervalMs: options.heartbeatIntervalMs !== undefined ? options.heartbeatIntervalMs : 0,
      heartbeatTimeoutMs: 2000,
    },
    reconnect: options.reconnect || {
      initialDelayMs: 25,
      maxDelayMs: 60,
      factor: 1.2,
      jitter: 0,
      maxAttempts: 5,
    },
  });
  cleanups.push(() => transport.close());
  return transport;
}

describe.skipIf(!pythonOk)('real Python Agent <-> Node transport (cross-runtime)', () => {
  it('P2-BLK-01: alias /dev/serial/by-id path resolves to PTY realpath and receives RX bytes', async () => {
    const agent = await startRealAgent(['--alias', '/dev/serial/by-id/seelelink-test']);
    expect(agent.info.alias).toBe('/dev/serial/by-id/seelelink-test');
    expect(agent.info.slave.startsWith('/dev/')).toBe(true);
    const transport = makeRealTransport(agent.info, { reconnect: false });
    const data: Buffer[] = [];
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    expect(transport.state).toBe('ready');
    transport.write(Buffer.from('cross-alias-rx'));
    await waitFor(() => data.some((d) => d.toString() === 'cross-alias-rx'), 3000, 'cross-runtime alias echo');
    await transport.close();
  });

  it('P2-BLK-02: serial_idle_timeout closes the session, emits serial:closed and the client reopens', async () => {
    const agent = await startRealAgent(['--idle-timeout', '0.5', '--session-ttl', '10']);
    const states: string[] = [];
    const data: Buffer[] = [];
    // Use the real path here so this test isolates idle-timeout recovery from
    // the alias realpath behavior (covered above).
    const transport = makeRealTransport(agent.info, {
      device: agent.info.slave,
      heartbeatIntervalMs: 100,
    });
    transport.on('state', (s: any) => states.push(s.state));
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    expect(states).toEqual(['connecting', 'ready']);

    await waitFor(
      () => states.includes('reconnecting') || states.includes('error'),
      2500,
      'idle expiry reconnect/error state',
    );
    await waitFor(
      () => transport.state === 'ready' && states.filter((s) => s === 'ready').length >= 2,
      4000,
      'reopened after idle timeout',
    );
    transport.write(Buffer.from('cross-idle-rx'));
    await waitFor(() => data.some((d) => d.toString() === 'cross-idle-rx'), 3000, 'echo after idle reopen');
    await transport.close();
  });

  it('P2-BLK-02: serial_session_ttl closes the session, emits serial:closed and the client reopens', async () => {
    const agent = await startRealAgent(['--idle-timeout', '10', '--session-ttl', '0.5']);
    const states: string[] = [];
    const data: Buffer[] = [];
    const transport = makeRealTransport(agent.info, {
      device: agent.info.slave,
      heartbeatIntervalMs: 100,
    });
    transport.on('state', (s: any) => states.push(s.state));
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();

    await waitFor(
      () => states.includes('reconnecting') || states.includes('error'),
      2500,
      'ttl expiry reconnect/error state',
    );
    await waitFor(
      () => transport.state === 'ready' && states.filter((s) => s === 'ready').length >= 2,
      4000,
      'reopened after session ttl',
    );
    transport.write(Buffer.from('cross-ttl-rx'));
    await waitFor(() => data.some((d) => d.toString() === 'cross-ttl-rx'), 3000, 'echo after ttl reopen');
    await transport.close();
  });
});
