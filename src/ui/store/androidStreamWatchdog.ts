/**
 * androidStreamWatchdog — 投屏看门狗状态机(纯函数, 可单测)
 *
 * 背景: VIDAA_TV 等设备回退到 `screenrecord` 后, 编码器只在画面变化时出帧,
 * 静态画面 0fps 是正常行为, 旧版「连续 8 秒 0fps → 画面无更新 · 重试」会误报。
 *
 * 新策略基于主进程提供的真实信号:
 *  - rawFrames: 主进程累计转发的原始视频帧数(能区分「设备没出帧」与「出帧了但 UI 没更新」);
 *  - captureAlive: 采集进程/视频 socket 是否存活(screenrecord 进程死/断流 → 提示重试);
 *  - uiFps: 渲染端解码输出帧率(解码连续错误/解码器卡死时归零);
 *  - 设备掉线由 connected / streamError 处理(已有 UI)。
 *
 * 判定:
 *  - 原始帧在增长、UI 帧率持续 0 超过 stallMs → stalled(no-ui-update), 明确提示重试;
 *  - captureAlive 连续 deadConfirm 次为 false → interrupted(capture-dead), 明确提示重试;
 *  - 原始帧不增长且采集存活(静态画面/静态起流) → static/starting, 不提示重试;
 *  - stalled/interrupted 会保持(锁存)直到 UI 真正恢复出帧, 避免画面停下后提示消失。
 */
export type WatchdogPhase = 'idle' | 'starting' | 'live' | 'static' | 'stalled' | 'interrupted';
export type WatchdogReason = 'no-ui-update' | 'capture-dead';

export interface StreamWatchdogState {
  phase: WatchdogPhase;
  stalled: boolean;
  reason?: WatchdogReason;
  /** 最近一次看到原始帧增长的时间 */
  rawSeenAt?: number;
  /** 原始帧开始增长但 UI 还没出帧的起始时间 */
  rawActiveSince?: number;
  lastRawFrames?: number;
  aliveMissCount: number;
  seenFrame: boolean;
}

export interface StreamWatchdogSample {
  now: number;
  streaming: boolean;
  connected: boolean;
  streamError?: string;
  uiFps?: number;
  rawFrames?: number;
  captureAlive?: boolean;
}

export interface StreamWatchdogOptions {
  /** 有原始帧但 UI 无输出持续多久判定 stalled */
  stallMs: number;
  /** captureAlive=false 连续多少次判定 interrupted */
  deadConfirm: number;
}

export const WATCHDOG_DEFAULTS: StreamWatchdogOptions = { stallMs: 5000, deadConfirm: 2 };

export function initialWatchdogState(): StreamWatchdogState {
  return { phase: 'idle', stalled: false, aliveMissCount: 0, seenFrame: false };
}

export function stepStreamWatchdog(
  prev: StreamWatchdogState,
  sample: StreamWatchdogSample,
  opts: StreamWatchdogOptions = WATCHDOG_DEFAULTS,
): StreamWatchdogState {
  if (!sample.streaming || !sample.connected || sample.streamError) {
    return initialWatchdogState();
  }

  const wasLatched = prev.phase === 'stalled' || prev.phase === 'interrupted';
  const next: StreamWatchdogState = {
    ...prev,
    phase: prev.phase === 'idle' ? 'starting' : prev.phase,
  };

  const uiAdvanced = (sample.uiFps || 0) > 0;
  let rawAdvanced = false;
  if (typeof sample.rawFrames === 'number') {
    if (typeof next.lastRawFrames === 'number' && sample.rawFrames > next.lastRawFrames) {
      rawAdvanced = true;
    }
    next.lastRawFrames = sample.rawFrames;
  }
  if (rawAdvanced) {
    next.rawSeenAt = sample.now;
    next.seenFrame = true;
  }
  if (uiAdvanced) next.seenFrame = true;

  if (sample.captureAlive === false) {
    next.aliveMissCount = (next.aliveMissCount || 0) + 1;
  } else if (sample.captureAlive === true) {
    next.aliveMissCount = 0;
  }

  // 采集进程/socket 明确死亡(连续确认) → 中断, 提示重试
  if (next.aliveMissCount >= opts.deadConfirm) {
    return { ...next, phase: 'interrupted', stalled: true, reason: 'capture-dead', rawActiveSince: undefined };
  }

  // UI 真的出帧了 → 恢复正常并解除锁存
  if (uiAdvanced) {
    return { ...next, phase: 'live', stalled: false, reason: undefined, rawActiveSince: undefined };
  }

  if (rawAdvanced) {
    if (!next.rawActiveSince) next.rawActiveSince = sample.now;
    if (wasLatched || sample.now - next.rawActiveSince >= opts.stallMs) {
      return { ...next, phase: 'stalled', stalled: true, reason: 'no-ui-update' };
    }
    return { ...next, phase: next.seenFrame ? 'live' : 'starting', stalled: false, reason: undefined };
  }

  // 没有新原始帧也没有 UI 帧: 静态画面/静态起流。若之前已判定故障则保持锁存。
  if (wasLatched) {
    return {
      ...next,
      phase: prev.phase,
      stalled: true,
      reason: prev.reason,
    };
  }
  return {
    ...next,
    phase: next.seenFrame ? 'static' : 'starting',
    stalled: false,
    reason: undefined,
    rawActiveSince: undefined,
  };
}
