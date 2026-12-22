/**
 * serial.ts — Protocol adapter for Serial connections
 */
import type { ProtocolAdapter, ProtocolAdapterOptions } from '../core/types.js';
import { electronAPI } from '../../electronAPI.js';

export function createSerialAdapter(_options: ProtocolAdapterOptions): ProtocolAdapter {
  const report = (message: string) => {
    try { _options.onError?.(message); } catch { /* ignore UI error reporting failures */ }
  };
  const handleResult = (result: unknown) => {
    if (result === 'not connected') {
      report('串口未连接');
    } else if (typeof result === 'string' && result.startsWith('error:')) {
      report(result.slice('error:'.length).trim() || '串口写入失败');
    } else if (result && typeof result === 'object' && (result as { ok?: boolean }).ok === false) {
      report(String((result as { error?: string }).error || '串口写入失败'));
    }
  };
  return {
    send: (data: string) => {
      if (!window.electronAPI) return;
      // P2-R2-LOW-02: surface async Agent/serial write failures in the terminal UI.
      Promise.resolve(electronAPI.serialExecute(_options.connId, data))
        .then(handleResult)
        .catch((e: unknown) => report(e instanceof Error ? e.message : String(e)));
    },
    disconnect: () => {
      if (!window.electronAPI) return;
      electronAPI.serialDisconnect(_options.connId);
    },
  };
}
