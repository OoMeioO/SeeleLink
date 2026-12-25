/**
 * IR 设备自动刷新（Omni 左栏 IR 域）。
 *
 * 定时探测 + 热插拔刷新，不需要手动点「检测红外小板」：
 *  - 每 pollMs（默认 2s）枚举一次串口（serialList，只读、不打开端口），
 *    端口集合变化（插入/拔出 USB 小板）时立即触发一次探测；
 *  - 每 probeEveryMs（默认 10s）做一次兜底探测，覆盖小板被占用后释放等
 *    不改变端口列表的状态变化；
 *  - 探测调用主进程 irboard:list({ probe:true })；主进程会跳过已连接的 IR
 *    会话、Serial 页正在使用的端口，并通过共享 serialArbiter 串行化，不会
 *    抢占正在发送/已连接的串口会话。
 *  - 同一时刻最多一个探测/枚举在途，避免重复打开同一端口。
 */
import { useEffect, useRef } from 'react';

export interface IrAutoRefreshDeps {
  /** 触发一次红外小板探测（应调用 irboard:list({ probe: true })）。 */
  probeBoards: () => Promise<void> | void;
  /** 刷新已配置 IR 设备列表（廉价配置读取）。 */
  refreshDevices?: () => void;
  /** 串口枚举（默认 window.electronAPI.serialList）。 */
  listPorts?: () => Promise<Array<{ path?: string }>>;
  /** 热插拔检查周期，默认 2000ms。 */
  pollMs?: number;
  /** 兜底探测周期，默认 10000ms。 */
  probeEveryMs?: number;
  /** 测试注入时钟，默认 Date.now。 */
  now?: () => number;
}

export function portsSignature(ports: Array<{ path?: string }> | null | undefined): string {
  return (Array.isArray(ports) ? ports : [])
    .map((p) => String(p && p.path ? p.path : ''))
    .filter(Boolean)
    .sort()
    .join('|');
}

export interface IrAutoRefreshController {
  start: () => Promise<void>;
  stop: () => void;
  tick: () => Promise<void>;
  getState: () => { lastPorts: string | null; lastProbeAt: number; stopped: boolean };
}

export function createIrAutoRefresh(deps: IrAutoRefreshDeps): IrAutoRefreshController {
  const pollMs = Math.max(250, deps.pollMs ?? 2000);
  const probeEveryMs = Math.max(pollMs, deps.probeEveryMs ?? 10000);
  const now = deps.now || (() => Date.now());
  const listPorts = deps.listPorts
    || (() => window.electronAPI?.serialList?.() || Promise.resolve([]));

  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let inFlight = false;
  let probing = false;
  let lastPorts: string | null = null;
  let lastProbeAt = 0;

  async function probe(): Promise<void> {
    if (stopped || probing) return;
    probing = true;
    lastProbeAt = now();
    try {
      await deps.probeBoards();
    } catch {
      /* ignore probe failures; next tick retries */
    } finally {
      probing = false;
    }
  }

  async function tick(): Promise<void> {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      let ports: Array<{ path?: string }> = [];
      try {
        ports = (await listPorts()) || [];
      } catch {
        ports = [];
      }
      if (stopped) return;
      const sig = portsSignature(ports);
      const changed = lastPorts !== null && sig !== lastPorts;
      lastPorts = sig;
      if (changed) {
        deps.refreshDevices?.();
        await probe();
      } else if (now() - lastProbeAt >= probeEveryMs) {
        deps.refreshDevices?.();
        await probe();
      }
    } finally {
      inFlight = false;
    }
  }

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void tick().then(() => { schedule(); });
    }, pollMs);
  }

  async function start(): Promise<void> {
    stopped = false;
    deps.refreshDevices?.();
    inFlight = true;
    try {
      try {
        const ports = await listPorts();
        if (!stopped) lastPorts = portsSignature(ports);
      } catch {
        if (!stopped) lastPorts = '';
      }
      if (!stopped) await probe();
    } finally {
      inFlight = false;
    }
    schedule();
  }

  function stop(): void {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return {
    start,
    stop,
    tick,
    getState: () => ({ lastPorts, lastProbeAt, stopped }),
  };
}

/** React hook wrapper: active only while the Omni IR domain panel is visible. */
export function useIrAutoRefresh(enabled: boolean, deps: IrAutoRefreshDeps): void {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const pollMs = deps.pollMs ?? 2000;
  const probeEveryMs = deps.probeEveryMs ?? 10000;
  useEffect(() => {
    if (!enabled) return;
    const ctrl = createIrAutoRefresh({
      probeBoards: () => depsRef.current.probeBoards(),
      refreshDevices: () => depsRef.current.refreshDevices?.(),
      listPorts: () => depsRef.current.listPorts
        ? depsRef.current.listPorts()
        : (window.electronAPI?.serialList?.() || Promise.resolve([])),
      pollMs,
      probeEveryMs,
      now: depsRef.current.now,
    });
    void ctrl.start();
    return () => ctrl.stop();
  }, [enabled, pollMs, probeEveryMs]);
}
