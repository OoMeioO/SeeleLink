#!/usr/bin/env node
/**
 * generate-checksums.cjs — write/verify SHA256SUMS.txt for release artifacts
 *
 * Usage:
 *   node scripts/generate-checksums.cjs <dir> [--out <path>]
 *   node scripts/generate-checksums.cjs <dir> --verify
 *
 * Output format is compatible with `sha256sum -c` and `shasum -a 256 -c`:
 *   <64-hex-sha256>  <filename>
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function main() {
  const args = process.argv.slice(2);
  const dirArg = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--out');
  if (!dirArg) {
    console.error('Usage: node scripts/generate-checksums.cjs <dir> [--out <path>] [--verify]');
    process.exit(2);
  }
  const dir = path.resolve(process.cwd(), dirArg);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error(`[checksums] directory not found: ${dir}`);
    process.exit(1);
  }
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 && args[outIdx + 1]
    ? path.resolve(process.cwd(), args[outIdx + 1])
    : path.join(dir, 'SHA256SUMS.txt');
  const verify = args.includes('--verify');

  if (verify) {
    if (!fs.existsSync(outPath)) {
      console.error(`[checksums] manifest not found: ${outPath}`);
      process.exit(1);
    }
    const lines = fs.readFileSync(outPath, 'utf8').split(/\r?\n/).filter(Boolean);
    let bad = 0;
    for (const line of lines) {
      const m = line.match(/^([0-9a-f]{64}) {2}(.+)$/);
      if (!m) {
        console.error(`[checksums] malformed line: ${line}`);
        bad++;
        continue;
      }
      const file = path.join(dir, m[2]);
      if (!fs.existsSync(file)) {
        console.error(`[checksums] missing file: ${m[2]}`);
        bad++;
        continue;
      }
      const actual = await sha256File(file);
      if (actual !== m[1]) {
        console.error(`[checksums] mismatch: ${m[2]} (expected ${m[1]}, got ${actual})`);
        bad++;
      } else {
        console.log(`[checksums] OK ${m[2]}`);
      }
    }
    if (lines.length === 0) {
      console.error('[checksums] manifest is empty');
      process.exit(1);
    }
    process.exit(bad === 0 ? 0 : 1);
  }

  const files = fs.readdirSync(dir)
    .filter((name) => {
      if (name === path.basename(outPath)) return false;
      if (name.endsWith('.blockmap')) return false;
      if (name.startsWith('builder-')) return false; // electron-builder debug/config metadata
      const full = path.join(dir, name);
      return fs.statSync(full).isFile();
    })
    .sort();
  if (files.length === 0) {
    console.error(`[checksums] no artifacts found in ${dir}`);
    process.exit(1);
  }
  const lines = [];
  for (const name of files) {
    const hash = await sha256File(path.join(dir, name));
    lines.push(`${hash}  ${name}`);
  }
  fs.writeFileSync(outPath, lines.join('\n') + '\n');
  console.log(`[checksums] wrote ${path.relative(process.cwd(), outPath)} (${files.length} files)`);
}

main().catch((err) => {
  console.error('[checksums] error:', err && err.message ? err.message : err);
  process.exit(1);
});
