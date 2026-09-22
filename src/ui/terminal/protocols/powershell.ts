/**
 * powershell.ts — Protocol adapter for PowerShell connections
 */
import type { ProtocolAdapter, ProtocolAdapterOptions } from '../core/types.js';
import { electronAPI } from '../../electronAPI.js';

export function createPowershellAdapter(_options: ProtocolAdapterOptions): ProtocolAdapter {
  return {
    send: (data: string) => {
      if (!window.electronAPI) return;
      electronAPI.psExecute(_options.connId, data);
    },
    disconnect: () => {
      if (!window.electronAPI) return;
      electronAPI.psDisconnect(_options.connId);
    },
    resize: (cols: number, rows: number) => {
      if (!window.electronAPI) return;
      // Fire-and-forget: ConPTY size sync keeps cursor/echo aligned while typing.
      window.electronAPI.psResize(_options.connId, cols, rows);
    },
  };
}
