/**
 * patch-node-pty.js
 *
 * Patches node-pty to fix Node.js v20 compatibility issue.
 * The issue: node-pty uses stream.Socket which was removed in Node.js v20.
 * The fix: Replace stream.Socket with net.Socket.
 *
 * This script runs after `npm install` to ensure the patch is applied.
 */

const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '..', 'node_modules', 'node-pty', 'lib', 'windowsPtyAgent.js');

try {
  let content = fs.readFileSync(filePath, 'utf8');

  // Check if already patched
  if (content.includes('stream.Socket') || content.includes('stream_1.Socket')) {
    console.log('[patch-node-pty] Found stream.Socket reference, replacing with net.Socket...');
    content = content.replace(/stream\.Socket/g, 'net.Socket');
    content = content.replace(/stream_1\.Socket/g, 'net_1.Socket');
    fs.writeFileSync(filePath, content);
    console.log('[patch-node-pty] Patch applied successfully');
  } else {
    console.log('[patch-node-pty] Already patched or no stream.Socket reference found');
  }
} catch (e) {
  console.error('[patch-node-pty] Error:', e.message);
}

// macOS: npm 在部分版本会丢失 prebuilds 里 spawn-helper 的可执行位，
// 导致 node-pty 抛 "posix_spawnp failed"。安装后统一补一次权限。
if (process.platform === 'darwin') {
  const helpers = [
    ...['darwin-arm64', 'darwin-x64'].map((arch) =>
      path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds', arch, 'spawn-helper')),
    // Source builds (no prebuild) put the helper under build/Release.
    path.join(__dirname, '..', 'node_modules', 'node-pty', 'build', 'Release', 'spawn-helper'),
  ];
  for (const helper of helpers) {
    try {
      if (fs.existsSync(helper)) {
        fs.chmodSync(helper, 0o755);
        console.log(`[patch-node-pty] chmod +x ${path.relative(path.join(__dirname, '..'), helper)}`);
      }
    } catch (e) {
      console.warn(`[patch-node-pty] chmod ${helper} failed:`, e.message);
    }
  }
}