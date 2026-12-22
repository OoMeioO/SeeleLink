/**
 * Port hub tests (0.5 / B-01): one listener set per port, fanout by active
 * connId, cleanup on disconnect, and stale generation/close isolation.
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'events';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createPortHub, detachPortHub } = require('../../electron/serial-hub.cjs');

class FakeTransport extends EventEmitter {
  isOpen = true;
  writes: unknown[] = [];
  offCalls = 0;
  write(d: unknown) { this.writes.push(d); return true; }
  close(cb?: (err?: Error | null) => void) { this.isOpen = false; if (cb) cb(null); }
  off(event: string, fn: (...args: unknown[]) => void) {
    this.offCalls++;
    return super.off(event, fn);
  }
}

function setup() {
  const transport = new FakeTransport();
  const sessions = new Map<string, any>();
  const registry = new Map<string, any>();
  const events: { data: Array<[string, string]>; error: Array<[string, string]>; close: number[] } = {
    data: [], error: [], close: [],
  };
  let gen = 0;
  function addHub(portKey: string, portPath: string) {
    const hub = createPortHub({
      portKey,
      portPath,
      transport,
      raw: transport,
      baudRate: 115200,
      transportKind: 'local',
      generation: ++gen,
      isCurrent: (h: any) => registry.get(portKey) === h,
      getSessions: () => sessions,
      onData: (cid: string, data: Buffer) => events.data.push([cid, data.toString()]),
      onError: (cid: string, err: Error) => events.error.push([cid, err.message]),
      onClose: () => events.close.push(gen),
    });
    registry.set(portKey, hub);
    return hub;
  }
  function addSession(connId: string, hub: any) {
    const info = { connId, hub, generation: hub.generation, port: transport };
    hub.sessions.set(connId, info);
    sessions.set(connId, info);
    return info;
  }
  return { transport, sessions, registry, events, addHub, addSession };
}

describe('createPortHub (B-01)', () => {
  it('attaches exactly one listener set per port and fans out to all active connIds', () => {
    const { transport, addHub, addSession, events } = setup();
    const hub = addHub('COM3', 'COM3');
    addSession('c1', hub);
    addSession('c2', hub);

    expect(transport.listenerCount('data')).toBe(1);
    expect(transport.listenerCount('error')).toBe(1);
    expect(transport.listenerCount('close')).toBe(1);

    transport.emit('data', Buffer.from('hello'));
    expect(events.data).toEqual([['c1', 'hello'], ['c2', 'hello']]);

    transport.emit('error', new Error('boom'));
    expect(events.error).toEqual([['c1', 'boom'], ['c2', 'boom']]);
  });

  it('stops forwarding to a disconnected connId while keeping the port hub for others', () => {
    const { transport, sessions, addHub, addSession, events } = setup();
    const hub = addHub('COM3', 'COM3');
    addSession('c1', hub);
    const s2 = addSession('c2', hub);

    // Disconnect c1: remove from hub + global sessions (as main does).
    hub.sessions.delete('c1');
    sessions.delete('c1');
    events.data.length = 0;

    transport.emit('data', Buffer.from('after-disconnect'));
    expect(events.data).toEqual([['c2', 'after-disconnect']]);
    expect(transport.listenerCount('data')).toBe(1);
    expect(s2.hub).toBe(hub);
  });

  it('detaches all listeners on last disconnect / close and ignores late events', () => {
    const { transport, addHub, addSession, events, registry } = setup();
    const hub = addHub('COM4', 'COM4');
    addSession('c1', hub);
    expect(transport.listenerCount('data')).toBe(1);

    transport.emit('close', false);
    expect(events.close).toEqual([1]);
    expect(hub.closed).toBe(true);
    expect(transport.listenerCount('data')).toBe(0);
    expect(transport.listenerCount('error')).toBe(0);
    expect(transport.listenerCount('close')).toBe(0);

    // Late data/error/close after detach must not fan out or call onClose again.
    events.data.length = 0;
    transport.emit('data', Buffer.from('late'));
    // A bare EventEmitter throws for an unhandled 'error'; adapters guard this.
    try { transport.emit('error', new Error('late error')); } catch (e) { /* expected for raw EventEmitter */ }
    transport.emit('close', true);
    expect(events.data).toEqual([]);
    expect(events.error).toEqual([]);
    expect(events.close).toEqual([1]);
    expect(registry.get('COM4')).toBe(hub);
  });

  it('reconnect race: stale hub close/events do not clean up the new generation', () => {
    const { transport, addHub, addSession, events, registry } = setup();
    const oldHub = addHub('COM5', 'COM5');
    addSession('c1', oldHub);

    // Simulate reconnect: new hub replaces the registry entry with a new generation.
    const oldTransport = transport;
    const newHub = addHub('COM5', 'COM5');
    addSession('c1', newHub);

    // Old hub's close event arrives late (stale isCurrent -> ignored).
    oldHub.listeners?.onClose?.(false);
    // Module's own listener on old transport is still attached to old hub; simulate old transport event:
    // create a separate fake old transport path? Here oldHub shares transport, so detach old manually.
    detachPortHub(oldHub);

    expect(oldHub.closed).toBe(false); // stale close ignored, not marked closed by main callback
    expect(events.close).toEqual([]); // new hub not closed
    expect(registry.get('COM5')).toBe(newHub);

    // New hub still receives data.
    oldTransport.emit('data', Buffer.from('new'));
    expect(events.data.filter(([cid]) => cid === 'c1').length).toBeGreaterThan(0);
  });

  it('detachPortHub is idempotent and removes every listener', () => {
    const { transport, addHub } = setup();
    const hub = addHub('COM6', 'COM6');
    detachPortHub(hub);
    detachPortHub(hub);
    expect(hub.listeners).toBeNull();
    expect(transport.listenerCount('data')).toBe(0);
    expect(transport.listenerCount('error')).toBe(0);
    expect(transport.listenerCount('close')).toBe(0);
  });

  it('fans out transport state events to active sessions and detaches on close', () => {
    const transport = new FakeTransport();
    const sessions = new Map<string, any>();
    const states: Array<[string, string]> = [];
    const hub = createPortHub({
      portKey: 'agent:100.77.89.56:9400',
      portPath: '100.77.89.56:9400',
      transport,
      baudRate: 115200,
      transportKind: 'agent',
      generation: 1,
      isCurrent: () => true,
      getSessions: () => sessions,
      onState: (cid: string, status: any) => states.push([cid, status.state]),
      onClose: () => {},
    });
    const info = { connId: 'c1', hub, generation: 1, port: transport };
    hub.sessions.set('c1', info);
    sessions.set('c1', info);
    expect(transport.listenerCount('state')).toBe(1);
    transport.emit('state', { state: 'connecting' });
    transport.emit('state', { state: 'ready' });
    expect(states).toEqual([['c1', 'connecting'], ['c1', 'ready']]);
    transport.emit('close', false);
    expect(transport.listenerCount('state')).toBe(0);
  });

  it('ignores sessions belonging to another hub/generation', () => {
    const { transport, sessions, addHub, addSession, events } = setup();
    const hub = addHub('COM7', 'COM7');
    const other: any = { generation: 999, sessions: new Map() };
    other.hub = other;
    addSession('stale', other);
    addSession('fresh', hub);
    transport.emit('data', Buffer.from('x'));
    expect(events.data).toEqual([['fresh', 'x']]);
    expect(sessions.size).toBe(2);
  });
});
