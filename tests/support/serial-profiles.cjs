/**
 * Deterministic virtual serial device profiles shared by the test-side
 * loopback TCP/RFC2217 simulator and the mock Device Agent.
 *
 * Test-only support code: production modules must never require this file.
 * Pure Node built-ins, no third-party dependencies.
 *
 * A profile instance is created per connection/session and receives an `io`
 * sink:
 *   io.write(buffer)            send bytes toward the peer
 *   io.notify(kind, value)      RFC2217 notification (linestate/modemstate)
 *   io.close(mode)              close the connection ('fin' | 'rst')
 *   io.options                  simulator/agent options (unused by default)
 *
 * Profiles: echo, line, silent, binary, flaky, modem.
 */
'use strict';

const PROFILE_NAMES = Object.freeze(['echo', 'line', 'silent', 'binary', 'flaky', 'modem']);

/** Deterministic 8-bit pattern: 0x00..0xFF plus edge-case bytes. */
function deterministicPattern() {
  const edge = [0x00, 0xff, 0x0d, 0x0a, 0xfe, 0x7f, 0x1b, 0xff];
  const buf = Buffer.alloc(256 + edge.length);
  for (let i = 0; i < 256; i++) buf[i] = i;
  Buffer.from(edge).copy(buf, 256);
  return buf;
}

function toBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8');
  return Buffer.alloc(0);
}

function createSerialProfile(name, options = {}) {
  const profileName = String(name || 'echo').toLowerCase();
  if (!PROFILE_NAMES.includes(profileName)) {
    throw new Error(`unknown serial profile: ${name}`);
  }
  const io = options.io || {
    write() {},
    notify() {},
    close() {},
  };
  const opts = options.options || options;
  const timers = new Set();
  let disposed = false;
  let received = 0;

  function schedule(fn, ms) {
    if (disposed) return null;
    const delay = Math.max(0, Number(ms) || 0);
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!disposed) fn();
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    timers.add(timer);
    return timer;
  }

  const state = {
    name: profileName,
    received: 0,
    sent: 0,
    lines: [],
    lineBuffer: Buffer.alloc(0),
    closeAfterBytes: Number.isFinite(opts.closeAfterBytes) ? opts.closeAfterBytes : null,
    closeAfterMs: Number.isFinite(opts.closeAfterMs) ? opts.closeAfterMs : null,
    closeMode: opts.closeMode === 'rst' ? 'rst' : 'fin',
    closedByProfile: false,
  };

  function write(buf) {
    if (disposed || !buf || buf.length === 0) return;
    state.sent += buf.length;
    io.write(buf);
  }

  function maybeCloseAfterBytes() {
    if (state.closedByProfile) return;
    if (state.closeAfterBytes !== null && state.received >= state.closeAfterBytes) {
      state.closedByProfile = true;
      io.close(state.closeMode);
    }
  }

  const api = {
    name: profileName,
    state,
    get received() { return state.received; },
    get disposed() { return disposed; },
    onConnect() {
      if (disposed) return;
      if (profileName === 'line' && opts.banner) {
        write(Buffer.from(String(opts.banner), 'utf8'));
      }
      if (profileName === 'binary' && opts.emitOnConnect) {
        const pattern = opts.pattern ? toBuffer(opts.pattern) : deterministicPattern();
        write(opts.bytesPerTrigger ? pattern.subarray(0, opts.bytesPerTrigger) : pattern);
      }
      if (profileName === 'modem' && opts.notifyOnConnect !== false) {
        const initial = Array.isArray(opts.initialNotifications)
          ? opts.initialNotifications
          : [
            { kind: 'linestate', value: 0 },
            { kind: 'modemstate', value: 0x01 },
          ];
        for (const item of initial) {
          if (item && typeof item.kind === 'string') {
            io.notify(item.kind, Number.isInteger(item.value) ? item.value : 0);
          }
        }
        if (Number.isFinite(opts.modemClearAfterMs)) {
          schedule(() => io.notify('modemstate', 0x00), opts.modemClearAfterMs);
        }
      }
      if (profileName === 'flaky' && state.closeAfterMs !== null) {
        schedule(() => {
          if (state.closedByProfile) return;
          state.closedByProfile = true;
          io.close(state.closeMode);
        }, state.closeAfterMs);
      }
    },
    onData(chunk) {
      if (disposed) return;
      const buf = toBuffer(chunk);
      if (buf.length === 0) return;
      state.received += buf.length;
      received += buf.length;

      switch (profileName) {
        case 'echo':
          write(buf);
          break;

        case 'line': {
          state.lineBuffer = Buffer.concat([state.lineBuffer, buf]);
          const maxLine = Number.isFinite(opts.maxLineLength) ? Math.max(1, opts.maxLineLength) : 4096;
          while (true) {
            const nl = state.lineBuffer.indexOf(0x0a);
            if (nl === -1) break;
            let lineBuf = state.lineBuffer.subarray(0, nl);
            state.lineBuffer = state.lineBuffer.subarray(nl + 1);
            if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d) {
              lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
            }
            const line = lineBuf.toString('utf8');
            state.lines.push(line);
            const commands = opts.commands || { ping: 'PONG', id: 'SIM-LINE' };
            let response;
            if (Object.prototype.hasOwnProperty.call(commands, line)) {
              response = commands[line];
            } else {
              response = `${opts.okPrefix || 'OK:'}${line}`;
            }
            write(Buffer.from(String(response) + '\r\n', 'utf8'));
          }
          if (state.lineBuffer.length > maxLine) {
            state.lineBuffer = state.lineBuffer.subarray(state.lineBuffer.length - maxLine);
          }
          break;
        }

        case 'silent':
          break;

        case 'binary': {
          const pattern = opts.pattern ? toBuffer(opts.pattern) : deterministicPattern();
          const out = Number.isFinite(opts.bytesPerTrigger) && opts.bytesPerTrigger > 0
            ? pattern.subarray(0, Math.min(pattern.length, opts.bytesPerTrigger))
            : pattern;
          write(out);
          break;
        }

        case 'flaky':
          if (opts.echo !== false) write(buf);
          break;

        case 'modem':
          if (opts.echo !== false) write(buf);
          if (opts.notifyOnData) {
            state.toggle = state.toggle === 0x01 ? 0x00 : 0x01;
            io.notify('modemstate', state.toggle);
          }
          break;

        default:
          break;
      }
      maybeCloseAfterBytes();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };

  // Allow the flaky profile to schedule closeAfterMs even when no data flows.
  if (profileName === 'flaky' && state.closeAfterMs !== null) {
    // Scheduled in onConnect so dispose() before connect leaves no timers.
  }

  return api;
}

module.exports = {
  PROFILE_NAMES,
  deterministicPattern,
  createSerialProfile,
};
