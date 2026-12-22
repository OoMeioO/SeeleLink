/**
 * P2-R2-LOW-02: serial terminal adapter surfaces write failures.
 *
 * The serial adapter must forward non-session-loss write errors returned by
 * electronAPI.serialExecute (or a rejected IPC call) to the owning terminal's
 * onError callback instead of silently ignoring them.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createSerialAdapter } from '../../src/ui/terminal/protocols/serial.js';

type SerialExecute = (connId: string, data: string) => Promise<unknown>;

function setup(serialExecute: SerialExecute) {
  const errors: string[] = [];
  (globalThis as any).window = {
    electronAPI: {
      serialExecute: vi.fn(serialExecute),
      serialDisconnect: vi.fn(),
    },
  };
  const adapter = createSerialAdapter({
    tabId: 'tab-1',
    connId: 'conn-1',
    onError: (message) => errors.push(message),
  });
  return { adapter, errors };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('serial terminal adapter error reporting', () => {
  beforeEach(() => {
    delete (globalThis as any).window;
  });

  it('reports "error: ..." strings from serialExecute', async () => {
    const { adapter, errors } = setup(async () => 'error: serial write timeout');
    adapter.send('hello');
    await flush();
    expect(errors).toEqual(['serial write timeout']);
  });

  it('reports not connected', async () => {
    const { adapter, errors } = setup(async () => 'not connected');
    adapter.send('hello');
    await flush();
    expect(errors).toEqual(['串口未连接']);
  });

  it('reports structured { ok: false, error } results', async () => {
    const { adapter, errors } = setup(async () => ({ ok: false, error: 'AGENT_ERROR: boom' }));
    adapter.send('hello');
    await flush();
    expect(errors).toEqual(['AGENT_ERROR: boom']);
  });

  it('reports rejected IPC promises', async () => {
    const { adapter, errors } = setup(async () => { throw new Error('ipc failed'); });
    adapter.send('hello');
    await flush();
    expect(errors).toEqual(['ipc failed']);
  });

  it('stays silent on success', async () => {
    const { adapter, errors } = setup(async () => 'executed');
    adapter.send('hello');
    await flush();
    expect(errors).toEqual([]);
  });
});
