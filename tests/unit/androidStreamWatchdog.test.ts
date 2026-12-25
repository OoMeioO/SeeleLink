/**
 * 投屏看门狗状态机单测
 *
 * 覆盖:
 *  - 静态画面(含静态起流)原始帧为 0 时不误报重试;
 *  - 有原始帧但 UI 持续无输出 → stalled(画面无更新)并锁存, UI 恢复出帧才解除;
 *  - 采集进程/连接死亡 → interrupted(投屏已中断);
 *  - 设备掉线 / streamError / 停流 → 复位 idle。
 */
import { describe, it, expect } from 'vitest';
import {
  initialWatchdogState,
  stepStreamWatchdog,
  type StreamWatchdogState,
  type StreamWatchdogSample,
} from '../../src/ui/store/androidStreamWatchdog';

const base = (over: Partial<StreamWatchdogSample> = {}): StreamWatchdogSample => ({
  now: 1000,
  streaming: true,
  connected: true,
  streamError: undefined,
  uiFps: 0,
  rawFrames: 0,
  captureAlive: true,
  ...over,
});

function run(samples: StreamWatchdogSample[], opts = { stallMs: 5000, deadConfirm: 2 }): StreamWatchdogState {
  let s = initialWatchdogState();
  for (const smp of samples) s = stepStreamWatchdog(s, smp, opts);
  return s;
}

describe('androidStreamWatchdog', () => {
  it('静态起流 + 静态画面: 原始帧为 0 永不误报', () => {
    let s = initialWatchdogState();
    for (let i = 0; i < 20; i++) {
      s = stepStreamWatchdog(s, base({ now: 1000 + i * 1000 }));
      expect(s.stalled).toBe(false);
      expect(s.phase).toBe('starting');
    }
    // 起过流后画面静止: static, 仍不提示重试
    s = stepStreamWatchdog(s, base({ now: 22000, rawFrames: 30, uiFps: 0 })); // 刚收到一批帧但 UI 还没到 1s 统计点
    expect(s.stalled).toBe(false);
    for (let i = 0; i < 10; i++) {
      s = stepStreamWatchdog(s, base({ now: 23000 + i * 1000, rawFrames: 30, uiFps: 0 }));
      expect(s.stalled).toBe(false);
      expect(s.phase).toBe('static');
    }
  });

  it('正常出帧: live 且不锁存', () => {
    let s = initialWatchdogState();
    s = stepStreamWatchdog(s, base({ now: 1000, rawFrames: 0, uiFps: 0 }));
    s = stepStreamWatchdog(s, base({ now: 2000, rawFrames: 25, uiFps: 25 }));
    expect(s.phase).toBe('live');
    expect(s.stalled).toBe(false);
  });

  it('有原始帧但 UI 持续 5s 无输出 → stalled(no-ui-update), 画面停下后仍保持提示', () => {
    let s = initialWatchdogState();
    s = stepStreamWatchdog(s, base({ now: 1000, rawFrames: 0 }));
    s = stepStreamWatchdog(s, base({ now: 2000, rawFrames: 20, uiFps: 0 }));
    expect(s.stalled).toBe(false);
    s = stepStreamWatchdog(s, base({ now: 4000, rawFrames: 40, uiFps: 0 }));
    expect(s.stalled).toBe(false);
    s = stepStreamWatchdog(s, base({ now: 7000, rawFrames: 70, uiFps: 0 }));
    expect(s.stalled).toBe(true);
    expect(s.phase).toBe('stalled');
    expect(s.reason).toBe('no-ui-update');
    // 原始帧停止(画面不动)也不能让重试提示消失
    s = stepStreamWatchdog(s, base({ now: 9000, rawFrames: 70, uiFps: 0 }));
    expect(s.stalled).toBe(true);
    expect(s.phase).toBe('stalled');
    // UI 真正恢复出帧才解除
    s = stepStreamWatchdog(s, base({ now: 10000, rawFrames: 70, uiFps: 28 }));
    expect(s.stalled).toBe(false);
    expect(s.phase).toBe('live');
  });

  it('偶尔一次统计采样为 0 不误报(需要持续 5s)', () => {
    let s = initialWatchdogState();
    s = stepStreamWatchdog(s, base({ now: 1000, rawFrames: 0 }));
    s = stepStreamWatchdog(s, base({ now: 2000, rawFrames: 30, uiFps: 0 }));
    s = stepStreamWatchdog(s, base({ now: 3000, rawFrames: 60, uiFps: 30 }));
    expect(s.stalled).toBe(false);
    s = stepStreamWatchdog(s, base({ now: 4000, rawFrames: 90, uiFps: 0 }));
    expect(s.stalled).toBe(false);
    s = stepStreamWatchdog(s, base({ now: 5000, rawFrames: 120, uiFps: 0 }));
    expect(s.stalled).toBe(false);
    s = stepStreamWatchdog(s, base({ now: 6000, rawFrames: 150, uiFps: 0 }));
    // 从 4000 开始 raw 活跃且 ui=0, 已过 2s < 5s
    expect(s.stalled).toBe(false);
    s = stepStreamWatchdog(s, base({ now: 9000, rawFrames: 240, uiFps: 0 }));
    expect(s.stalled).toBe(true);
  });

  it('采集进程死亡连续两次确认 → interrupted(capture-dead)', () => {
    let s = initialWatchdogState();
    s = stepStreamWatchdog(s, base({ now: 1000, rawFrames: 0 }));
    // 170s 续流重启间隙: 只漏一次不报
    s = stepStreamWatchdog(s, base({ now: 2000, rawFrames: 10, captureAlive: false }));
    expect(s.stalled).toBe(false);
    s = stepStreamWatchdog(s, base({ now: 3000, rawFrames: 10, captureAlive: true }));
    expect(s.stalled).toBe(false);
    // 真正死亡: 连续两次 false
    s = stepStreamWatchdog(s, base({ now: 4000, rawFrames: 10, captureAlive: false }));
    expect(s.stalled).toBe(false);
    s = stepStreamWatchdog(s, base({ now: 5000, rawFrames: 10, captureAlive: false }));
    expect(s.stalled).toBe(true);
    expect(s.phase).toBe('interrupted');
    expect(s.reason).toBe('capture-dead');
  });

  it('设备掉线 / streamError / 停流 → idle 复位', () => {
    let s = stepStreamWatchdog(initialWatchdogState(), base({ now: 2000, rawFrames: 20, captureAlive: false }));
    s = stepStreamWatchdog(s, base({ now: 3000, rawFrames: 20, captureAlive: false }));
    expect(s.phase).toBe('interrupted');
    s = stepStreamWatchdog(s, base({ now: 4000, connected: false }));
    expect(s.phase).toBe('idle');
    expect(s.stalled).toBe(false);
    s = stepStreamWatchdog(s, base({ now: 5000, streaming: false }));
    expect(s.phase).toBe('idle');
    s = stepStreamWatchdog(s, base({ now: 6000, streamError: '解码失败' }));
    expect(s.phase).toBe('idle');
  });

  it('主进程未提供 rawFrames 时保持安静(不把未知当故障)', () => {
    let s = initialWatchdogState();
    for (let i = 0; i < 12; i++) {
      s = stepStreamWatchdog(s, base({ now: 1000 + i * 1000, rawFrames: undefined, captureAlive: undefined }));
      expect(s.stalled).toBe(false);
    }
  });
});
