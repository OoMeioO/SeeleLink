/**
 * IR 设备自动刷新（Omni 左栏 IR 域）单元测试。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  createIrAutoRefresh,
  portsSignature,
} from '../../src/ui/components/irAutoRefresh';

afterEach(() => {
  vi.useRealTimers();
});

describe('portsSignature', () => {
  it('is order-insensitive and ignores empty entries', () => {
    expect(portsSignature([{ path: '/dev/tty.usbserial-11440' }, { path: '/dev/cu.Bluetooth' }]))
      .toBe('/dev/cu.Bluetooth|/dev/tty.usbserial-11440');
    expect(portsSignature([{ path: '' }, {}, null as any])).toBe('');
    expect(portsSignature(null)).toBe('');
  });
});

describe('createIrAutoRefresh', () => {
  function setup(initialPorts: Array<{ path: string }>) {
    let ports = initialPorts;
    let clock = 1000;
    const probeBoards = vi.fn(async () => {});
    const refreshDevices = vi.fn();
    const listPorts = vi.fn(async () => ports);
    const ctrl = createIrAutoRefresh({
      probeBoards,
      refreshDevices,
      listPorts,
      pollMs: 2000,
      probeEveryMs: 10000,
      now: () => clock,
    });
    return {
      ctrl,
      probeBoards,
      refreshDevices,
      listPorts,
      setPorts: (next: Array<{ path: string }>) => { ports = next; },
      advance: (ms: number) => { clock += ms; },
    };
  }

  it('probes immediately on start and records the port baseline', async () => {
    const s = setup([{ path: '/dev/tty.usbserial-11440' }]);
    await s.ctrl.start();
    s.ctrl.stop();
    expect(s.probeBoards).toHaveBeenCalledTimes(1);
    expect(s.refreshDevices).toHaveBeenCalledTimes(1);
    expect(s.ctrl.getState().lastPorts).toBe('/dev/tty.usbserial-11440');
  });

  it('does not re-probe on unchanged ports before probeEveryMs', async () => {
    const s = setup([{ path: '/dev/tty.usbserial-11440' }]);
    await s.ctrl.start();
    s.advance(2000);
    await s.ctrl.tick();
    s.advance(2000);
    await s.ctrl.tick();
    s.ctrl.stop();
    expect(s.probeBoards).toHaveBeenCalledTimes(1);
    expect(s.refreshDevices).toHaveBeenCalledTimes(1);
  });

  it('re-probes when the periodic probe interval elapses', async () => {
    const s = setup([{ path: '/dev/tty.usbserial-11440' }]);
    await s.ctrl.start();
    s.advance(10000);
    await s.ctrl.tick();
    s.ctrl.stop();
    expect(s.probeBoards).toHaveBeenCalledTimes(2);
    expect(s.refreshDevices).toHaveBeenCalledTimes(2);
  });

  it('triggers an immediate probe + device refresh on USB hotplug', async () => {
    const s = setup([{ path: '/dev/cu.Bluetooth' }]);
    await s.ctrl.start();
    expect(s.probeBoards).toHaveBeenCalledTimes(1);
    // Plug in the IR board (no probe interval elapsed yet).
    s.setPorts([{ path: '/dev/cu.Bluetooth' }, { path: '/dev/tty.usbserial-11440' }]);
    s.advance(2000);
    await s.ctrl.tick();
    expect(s.probeBoards).toHaveBeenCalledTimes(2);
    expect(s.refreshDevices).toHaveBeenCalledTimes(2);
    // Unplug it again -> another probe.
    s.setPorts([{ path: '/dev/cu.Bluetooth' }]);
    s.advance(2000);
    await s.ctrl.tick();
    expect(s.probeBoards).toHaveBeenCalledTimes(3);
    s.ctrl.stop();
  });

  it('does not probe or list after stop', async () => {
    const s = setup([{ path: '/dev/tty.usbserial-11440' }]);
    await s.ctrl.start();
    const listCalls = s.listPorts.mock.calls.length;
    s.ctrl.stop();
    s.advance(60000);
    await s.ctrl.tick();
    expect(s.listPorts).toHaveBeenCalledTimes(listCalls);
    expect(s.probeBoards).toHaveBeenCalledTimes(1);
  });

  it('serializes ticks: a concurrent tick is skipped while one is in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const probeBoards = vi.fn(async () => { await gate; });
    const listPorts = vi.fn(async () => [{ path: '/dev/tty.usbserial-11440' }]);
    const ctrl = createIrAutoRefresh({
      probeBoards,
      listPorts,
      pollMs: 2000,
      probeEveryMs: 10000,
      now: () => 1000,
    });
    const p1 = ctrl.start();
    const p2 = ctrl.tick();
    release();
    await Promise.all([p1, p2]);
    ctrl.stop();
    expect(listPorts).toHaveBeenCalledTimes(1);
    expect(probeBoards).toHaveBeenCalledTimes(1);
  });

  it('LibrarySidebar auto-refresh is silent (no manual spinner) and keeps the manual button', () => {
    const src = readFileSync(resolve(__dirname, '../../src/ui/components/LibrarySidebar.tsx'), 'utf-8');
    expect(src).toContain('const silent = opts?.silent === true;');
    expect(src).toContain('if (probe && !silent) setIrBoardProbing(true);');
    expect(src).toContain('data-testid="ir-sidebar-detect-board"');
    expect(src).toContain('自动检测中');
    // 面板头刷新按钮也必须走探测，不能只读缓存（0.1.7 回归：点刷新不探测）。
    expect(src).toContain("loadIrBoards({ force: true, probe: true })");
  });
});
