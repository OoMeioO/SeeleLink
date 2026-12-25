import { describe, it, expect, beforeEach } from 'vitest';
import { useIrLogStore } from '../../src/ui/store/irLogStore';

describe('irLogStore', () => {
  beforeEach(() => {
    useIrLogStore.getState().resetForTests();
  });

  it('按 connId 追加发送记录并保留时间', () => {
    const { add } = useIrLogStore.getState();
    add('irboard:/dev/ttyUSB0', '已发送 上 · A1F100BF16 · ACK');
    add('irboard:/dev/ttyUSB0', '发送失败 确认: 未连接（请点「重新连接」）');
    const logs = useIrLogStore.getState().logs['irboard:/dev/ttyUSB0'];
    expect(logs).toHaveLength(2);
    expect(logs[0].text).toBe('已发送 上 · A1F100BF16 · ACK');
    expect(logs[0].time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(logs[1].text).toMatch(/发送失败/);
  });

  it('不同 connId 相互隔离,clear 只清指定会话', () => {
    const { add, clear } = useIrLogStore.getState();
    add('a', 'one');
    add('b', 'two');
    clear('a');
    expect(useIrLogStore.getState().logs.a).toBeUndefined();
    expect(useIrLogStore.getState().logs.b).toHaveLength(1);
  });

  it('每个 connId 最多保留 50 条', () => {
    const { add } = useIrLogStore.getState();
    for (let i = 0; i < 60; i++) add('k', `entry-${i}`);
    const logs = useIrLogStore.getState().logs.k;
    expect(logs).toHaveLength(50);
    expect(logs[0].text).toBe('entry-10');
    expect(logs[49].text).toBe('entry-59');
  });
});
