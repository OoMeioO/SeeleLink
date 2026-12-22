/**
 * Port hub (B-01): one set of listeners per open serial transport, fanned out
 * to all active sessions (connIds) belonging to this hub/generation.
 *
 * A stale hub (e.g. an old handle whose close event arrives after a reconnect
 * created a new hub) is ignored via the `isCurrent` identity/generation check.
 *
 * Pure CJS (no Electron imports) for unit tests.
 */
'use strict';

function detachPortHub(hub) {
  if (!hub || !hub.listeners) return;
  const { transport, listeners } = hub;
  try { transport.off?.('data', listeners.onData); } catch (e) { /* ignore */ }
  try { transport.off?.('error', listeners.onError); } catch (e) { /* ignore */ }
  try { transport.off?.('close', listeners.onClose); } catch (e) { /* ignore */ }
  if (listeners.onState) {
    try { transport.off?.('state', listeners.onState); } catch (e) { /* ignore */ }
  }
  hub.listeners = null;
}

/**
 * options:
 *   portKey, portPath, transport, raw, baudRate, transportKind, generation
 *   isCurrent(hub) -> bool       (registry identity check)
 *   getSessions(hub) -> iterable of [connId, info]  (info.hub / info.generation)
 *   onData(connId, data, info, hub)
 *   onError(connId, error, info, hub)
 *   onState(connId, status, info, hub)   (optional transport state events)
 *   onClose(hub, hadError)       (called after listeners are detached)
 */
function createPortHub(options = {}) {
  const {
    portKey, portPath, transport, raw, baudRate, transportKind = 'local', generation,
    isCurrent, getSessions, onData, onError, onState, onClose,
  } = options;
  if (!transport) throw new Error('serial-hub: transport required');
  const hub = {
    key: portKey,
    portKey,
    portPath,
    transport,
    raw: raw || null,
    baudRate: parseInt(baudRate, 10) || baudRate,
    transportKind,
    generation,
    sessions: new Map(), // connId -> info (main also mirrors this map)
    closed: false,
    listeners: null,
  };
  const isAlive = () => !hub.closed && (typeof isCurrent !== 'function' || isCurrent(hub));
  const activeInfos = () => {
    const out = [];
    const entries = typeof getSessions === 'function' ? getSessions(hub) : [];
    for (const [cid, info] of entries) {
      if (info && info.hub === hub && info.generation === hub.generation) out.push([cid, info]);
    }
    return out;
  };
  const onDataListener = (data) => {
    if (!isAlive()) return;
    for (const [cid, info] of activeInfos()) {
      if (typeof onData === 'function') onData(cid, data, info, hub);
    }
  };
  const onErrorListener = (error) => {
    if (!isAlive()) return;
    for (const [cid, info] of activeInfos()) {
      if (typeof onError === 'function') onError(cid, error, info, hub);
    }
  };
  const onStateListener = (status) => {
    if (!isAlive()) return;
    for (const [cid, info] of activeInfos()) {
      if (typeof onState === 'function') onState(cid, status, info, hub);
    }
  };
  const onCloseListener = (hadError) => {
    if (typeof isCurrent === 'function' && !isCurrent(hub)) return; // stale generation
    hub.closed = true;
    detachPortHub(hub);
    if (typeof onClose === 'function') onClose(hub, !!hadError);
  };
  hub.listeners = { onData: onDataListener, onError: onErrorListener, onClose: onCloseListener };
  if (typeof onState === 'function') {
    hub.listeners.onState = onStateListener;
    if (typeof transport.on === 'function') transport.on('state', onStateListener);
  }
  transport.on('data', onDataListener);
  transport.on('error', onErrorListener);
  transport.on('close', onCloseListener);
  return hub;
}

module.exports = { createPortHub, detachPortHub };
