/**
 * Shared Android auto-discovery scheduler (classic sidebar + Omni domain panel).
 *
 * Runs adb device refresh + LAN/mDNS discovery immediately when activated,
 * then every 5s while no LAN device is visible and every 30s once one is.
 */
import { useEffect } from 'react';
import { useAndroidStore } from '../store/androidStore';

export function useAndroidAutoScan(active: boolean) {
  const autoScan = useAndroidStore(s => s.autoScan);
  const backgroundScan = useAndroidStore(s => s.backgroundScan);

  useEffect(() => {
    if (!active || !autoScan) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (cancelled) return;
      try {
        await backgroundScan();
      } catch {
        /* ignore */
      }
      if (cancelled) return;
      const n = useAndroidStore.getState().lanDiscoveredDevices.length;
      timer = setTimeout(tick, n > 0 ? 30000 : 5000);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [active, autoScan, backgroundScan]);
}
