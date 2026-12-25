#!/usr/bin/env node
/**
 * Reproducible Android discovery / streaming measurements on a real device.
 *
 * Usage:
 *   env -u ELECTRON_RUN_AS_NODE node scripts/measure-android.cjs \
 *     --serial 192.168.137.87:5555 [--adb /path/to/adb] \
 *     [--discover] [--stream] [--max-size 1280] [--max-fps 30] \
 *     [--bitrate 4000000] [--seconds 5] [--kill-restart]
 *
 * Outputs one JSON line per phase (discovery timing, startup/fps/mode, control).
 */
'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const { execFileSync } = require('child_process');

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf('--' + name);
  if (i === -1) return fallback;
  const next = args[i + 1];
  return next && !next.startsWith('--') ? next : true;
}

function findAdb() {
  const candidates = [
    arg('adb', null),
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'),
    process.env.HOME && path.join(process.env.HOME, 'Library/Android/sdk/platform-tools/adb'),
    '/usr/local/bin/adb',
    '/opt/homebrew/bin/adb',
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (e) { /* ignore */ }
  }
  return 'adb';
}

const adbPath = findAdb();
const serial = String(arg('serial', '') || '');
if (!serial) {
  console.error('usage: node scripts/measure-android.cjs --serial <ip:port> [--adb <path>] [--discover] [--stream]');
  process.exit(2);
}

async function measureDiscovery() {
  const netmod = require(path.join(__dirname, '..', 'electron', 'android-network.cjs'));
  let t0 = Date.now();
  let mdnsMs = -1;
  let mdnsServices = 0;
  try {
    const out = execFileSync(adbPath, ['mdns', 'services'], { encoding: 'utf8', timeout: 5000 });
    mdnsMs = Date.now() - t0;
    mdnsServices = netmod.parseAdbMdnsServices(out).length;
  } catch (e) { /* ignore */ }

  t0 = Date.now();
  const r = await netmod.scanAndroidNetworkCore({
    allowSubnetScan: true,
    timeout: 1000,
    concurrency: 254,
    adbPath,
    interfaces: os.networkInterfaces(),
    log: () => {},
  });
  console.log(JSON.stringify({
    phase: 'discovery',
    mdnsMs,
    mdnsServices,
    scanMs: Date.now() - t0,
    ok: r.ok,
    scanned: r.scanned,
    devices: (r.devices || []).map((d) => ({ id: d.id, status: d.status, model: d.model, source: d.source })),
  }));
}

async function measureStream() {
  const { ScrcpyManager } = require(path.join(__dirname, '..', 'electron', 'scrcpy', 'session.cjs'));
  const serverPath = path.join(__dirname, '..', 'vendor', 'scrcpy', 'scrcpy-server');
  const seconds = Number(arg('seconds', 5)) || 5;
  let frames = 0;
  let keyframes = 0;
  let firstFrameAt = 0;
  let errors = [];
  const t0 = Date.now();
  const manager = new ScrcpyManager({
    getAdbPath: () => adbPath,
    getServerPath: () => serverPath,
    log: () => {},
    onEvent: (_deviceId, ev) => {
      if (ev.type === 'data') {
        if (!firstFrameAt) firstFrameAt = Date.now();
        frames += 1;
        if (ev.keyframe) keyframes += 1;
      } else if (ev.type === 'error') {
        errors.push(ev.error);
      }
    },
  });
  const start = await manager.start(serial, {
    maxSize: Number(arg('max-size', 1280)) || 0,
    maxFps: Number(arg('max-fps', 30)) || 0,
    videoBitRate: Number(arg('bitrate', 4000000)) || 0,
  });
  const startMs = Date.now() - t0;
  const f0 = frames;
  const t1 = Date.now();
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const fps = (frames - f0) / ((Date.now() - t1) / 1000);
  const ctrl = manager.sendControl(serial, { type: 'key', action: 0, keycode: 0, repeat: 0, metaState: 0 });
  manager.sendControl(serial, { type: 'key', action: 1, keycode: 0, repeat: 0, metaState: 0 });
  let restarted = null;
  if (args.includes('--kill-restart')) {
    const before = frames;
    try { execFileSync(adbPath, ['-s', serial, 'shell', 'pkill', '-x', 'screenrecord'], { timeout: 5000 }); } catch (e) { /* ignore */ }
    await new Promise((r) => setTimeout(r, 3000));
    restarted = frames - before;
  }
  console.log(JSON.stringify({
    phase: 'stream',
    ok: start.ok,
    error: start.error,
    mode: start.mode,
    fallbackReason: start.fallbackReason,
    width: start.width,
    height: start.height,
    startMs,
    firstFrameMs: firstFrameAt ? firstFrameAt - t0 : null,
    fps: +fps.toFixed(2),
    frames,
    keyframes,
    control: ctrl,
    restartedFrames: restarted,
    errors,
  }));
  await manager.stop(serial);
}

(async () => {
  const doDiscover = args.includes('--discover') || !args.includes('--stream');
  const doStream = args.includes('--stream') || !args.includes('--discover');
  if (doDiscover) await measureDiscovery();
  if (doStream) await measureStream();
  process.exit(0);
})();
