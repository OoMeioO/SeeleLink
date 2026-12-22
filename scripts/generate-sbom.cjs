#!/usr/bin/env node
/**
 * generate-sbom.cjs — deterministic CycloneDX 1.5 SBOM from package-lock.json
 *
 * Usage:
 *   node scripts/generate-sbom.cjs [--out <path>] [--stdout]
 *
 * Default output: sbom.cdx.json (gitignored; CI/release upload it as an
 * artifact). No network access and no extra dependencies are required.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
}

function packageNameFromKey(key) {
  const idx = key.lastIndexOf('node_modules/');
  if (idx === -1) return key;
  return key.slice(idx + 'node_modules/'.length);
}

function makePurl(name, version) {
  const encoded = name.startsWith('@') ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${encoded}@${encodeURIComponent(version)}`;
}

function hashesFromIntegrity(integrity) {
  if (!integrity) return [];
  const algMap = { sha512: 'SHA-512', sha384: 'SHA-384', sha256: 'SHA-256', sha1: 'SHA-1' };
  const out = [];
  for (const token of String(integrity).trim().split(/\s+/)) {
    const dash = token.indexOf('-');
    if (dash <= 0) continue;
    const alg = algMap[token.slice(0, dash).toLowerCase()];
    if (!alg) continue;
    const b64 = token.slice(dash + 1);
    try {
      const hex = Buffer.from(b64, 'base64').toString('hex');
      if (hex) out.push({ alg, content: hex });
    } catch { /* ignore malformed hash */ }
  }
  return out;
}

function deterministicSerial(seed) {
  const hex = crypto.createHash('sha256').update(seed).digest('hex');
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Deterministic RFC3339 timestamp (R2-08): honor SOURCE_DATE_EPOCH when set,
 * otherwise use the Unix epoch so repeated SBOM generation is byte-identical.
 */
function deterministicTimestamp() {
  const raw = process.env.SOURCE_DATE_EPOCH;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const ms = Number(raw.trim()) * 1000;
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return '1970-01-01T00:00:00.000Z';
}

function main() {
  const args = process.argv.slice(2);
  let outPath = path.join(ROOT, 'sbom.cdx.json');
  let toStdout = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out') outPath = path.resolve(process.cwd(), args[++i]);
    else if (args[i] === '--stdout') toStdout = true;
  }

  const pkg = readJson('package.json');
  const lockRaw = fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8');
  const lock = JSON.parse(lockRaw);
  const packages = lock.packages || {};

  const rootRef = `${pkg.name}@${pkg.version}`;
  const components = [];
  const refByName = new Map();

  for (const [key, entry] of Object.entries(packages)) {
    if (key === '') continue;
    if (!entry.version) continue;
    const name = entry.name || packageNameFromKey(key);
    const ref = `${makePurl(name, entry.version)}`;
    const scope = entry.dev ? 'optional' : entry.optional ? 'optional' : 'required';
    const component = {
      type: 'library',
      'bom-ref': ref,
      name,
      version: entry.version,
      purl: ref,
      scope,
      hashes: hashesFromIntegrity(entry.integrity),
      properties: [
        { name: 'cdx:npm:package:path', value: key },
        ...(entry.resolved ? [{ name: 'seelelink:resolved', value: entry.resolved }] : []),
        { name: 'seelelink:dev', value: String(Boolean(entry.dev)) },
      ],
    };
    if (entry.license) component.licenses = [{ license: { id: entry.license } }];
    components.push(component);
    if (!refByName.has(name)) refByName.set(name, ref);
  }

  // Direct dependency graph from the root application.
  const rootDeps = [];
  for (const name of Object.keys(pkg.dependencies || {})) {
    const entry = packages[`node_modules/${name}`];
    if (entry && entry.version) rootDeps.push(makePurl(name, entry.version));
  }

  const bom = {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: deterministicSerial(lockRaw),
    version: 1,
    metadata: {
      timestamp: deterministicTimestamp(),
      tools: [
        { vendor: 'SeeleLink', name: 'scripts/generate-sbom.cjs', version: '1.0.0' },
      ],
      component: {
        type: 'application',
        'bom-ref': rootRef,
        name: pkg.name,
        version: pkg.version,
        purl: `pkg:npm/${pkg.name}@${encodeURIComponent(pkg.version)}`,
      },
      properties: [
        { name: 'seelelink:lockfileVersion', value: String(lock.lockfileVersion) },
        { name: 'seelelink:registry', value: 'https://registry.npmjs.org/' },
      ],
    },
    components,
    dependencies: [
      { ref: rootRef, dependsOn: rootDeps },
    ],
  };

  const text = JSON.stringify(bom, null, 2) + '\n';
  if (toStdout) {
    process.stdout.write(text);
    return;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, text);
  console.log(`[sbom] wrote ${path.relative(ROOT, outPath)} (${components.length} components)`);
}

main();
