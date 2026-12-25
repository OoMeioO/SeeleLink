#!/usr/bin/env node
/**
 * Sign a built SeeleLink.app with the stable local code-signing identity.
 *
 * electron-builder's normal signing path requires a trusted identity
 * ("security find-identity -v -p codesigning"), but we deliberately do not
 * add our local self-signed certificate as a trust root. Instead we call
 * @electron/osx-sign directly with identityValidation:false and the explicit
 * keychain path, which still produces a normal (non-ad-hoc) signature whose
 * designated requirement is stable across rebuilds:
 *
 *   identifier "com.seelelink.app" and certificate leaf = H"<cert sha1>"
 *
 * The same helper is used by scripts/macos-build-upgrade.sh and tests.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const DEFAULT_CN = 'SeeleLink Local Signing';
const DEFAULT_KEYCHAIN = path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db');

function parseArgs(argv) {
  const args = { app: null, identity: null, keychain: null, json: false, checkOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.json = true;
    else if (a === '--check-identity') args.checkOnly = true;
    else if (a === '--identity') { args.identity = argv[++i]; if (!args.identity) throw new Error('--identity requires a value'); }
    else if (a === '--keychain') { args.keychain = argv[++i]; if (!args.keychain) throw new Error('--keychain requires a value'); }
    else if (a === '-h' || a === '--help') {
      console.log('Usage: node scripts/macos-sign-app.cjs <app> [--identity CN] [--keychain path] [--json]');
      console.log('       node scripts/macos-sign-app.cjs --check-identity [--identity CN] [--keychain path] [--json]');
      process.exit(0);
    } else if (!a.startsWith('-') && !args.app) args.app = a;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

function resolveIdentity({ identity, keychain }) {
  const cn = identity || process.env.SEELELINK_SIGNING_CN || DEFAULT_CN;
  const kc = keychain || process.env.SEELELINK_SIGNING_KEYCHAIN || DEFAULT_KEYCHAIN;
  if (!fs.existsSync(kc)) throw new Error(`keychain not found: ${kc}`);
  let out = '';
  try {
    out = execFileSync('security', ['find-identity', '-p', 'codesigning', kc], { encoding: 'utf8' });
  } catch (e) {
    throw new Error(`security find-identity failed for ${kc}: ${e.message}`);
  }
  const matches = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"(.+?)"/);
    if (m && m[2] === cn) matches.push(m[1].toUpperCase());
  }
  if (matches.length === 0) {
    throw new Error(
      `signing identity "${cn}" not found in ${kc}. Run: npm run mac:signing:setup`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `multiple signing identities named "${cn}" found in ${kc}; remove duplicates or use a unique identity name`,
    );
  }
  return { name: cn, sha1: matches[0], keychain: kc };
}

function signInfo(appPath) {
  const dv = execFileSync('codesign', ['-dv', '--verbose=4', appPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString();
  // codesign writes -dv output to stderr; execFileSync with stdio pipe returns stdout only.
  return dv;
}

function runCapture(cmd, args) {
  const res = require('child_process').spawnSync(cmd, args, { encoding: 'utf8' });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    output: `${res.stdout || ''}${res.stderr || ''}`,
  };
}

function readAppInfo(appPath) {
  const dv = runCapture('codesign', ['-dv', '--verbose=4', appPath]);
  if (dv.status !== 0) throw new Error(`codesign -dv failed: ${dv.output.trim()}`);
  const info = {};
  for (const line of dv.output.split('\n')) {
    const idx = line.indexOf('=');
    if (idx > 0) info[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  const drRun = runCapture('codesign', ['-d', '-r-', appPath]);
  if (drRun.status !== 0) throw new Error(`codesign -d -r- failed: ${drRun.output.trim()}`);
  const drLine = drRun.output.split('\n').find((l) => /^#?\s*designated =>/.test(l.trim()));
  const designatedRequirement = drLine ? drLine.trim().replace(/^#?\s*designated =>\s*/, '') : '';
  if (!designatedRequirement) throw new Error('could not determine designated requirement');
  const asarPath = path.join(appPath, 'Contents', 'Resources', 'app.asar');
  let asarSha256 = null;
  if (fs.existsSync(asarPath)) {
    const crypto = require('crypto');
    asarSha256 = crypto.createHash('sha256').update(fs.readFileSync(asarPath)).digest('hex');
  }
  let version = null;
  try {
    version = execFileSync('/usr/libexec/PlistBuddy', [
      '-c', 'Print :CFBundleShortVersionString',
      path.join(appPath, 'Contents', 'Info.plist'),
    ], { encoding: 'utf8' }).trim();
  } catch (e) { /* optional */ }
  return {
    app: appPath,
    identifier: info.Identifier || null,
    signature: info.Signature || null,
    authority: info.Authority || null,
    teamIdentifier: info.TeamIdentifier || null,
    cdhash: info.CDHash || null,
    designatedRequirement,
    asarSha256,
    version,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const id = resolveIdentity(args);
  if (args.checkOnly) {
    const out = {
      identityName: id.name,
      identitySha1: id.sha1,
      keychain: id.keychain,
    };
    if (args.json) console.log(JSON.stringify(out));
    else {
      console.log(`identity_name=${out.identityName}`);
      console.log(`identity_sha1=${out.identitySha1}`);
      console.log(`keychain=${out.keychain}`);
    }
    return;
  }
  if (!args.app) throw new Error('app path is required');
  const appPath = path.resolve(args.app);
  if (!fs.existsSync(path.join(appPath, 'Contents', 'Info.plist'))) {
    throw new Error(`not an .app bundle: ${appPath}`);
  }
  const { signAsync } = require(path.join(REPO, 'node_modules', '@electron', 'osx-sign'));
  const entitlementsMain = path.join(REPO, 'build', 'entitlements.mac.plist');
  const entitlementsInherit = path.join(REPO, 'build', 'entitlements.mac.inherit.plist');
  // Local self-signed identities have no TeamIdentifier, so hardened runtime
  // library validation would reject Electron Framework; local builds therefore
  // sign without hardened runtime (official CI releases still use Developer ID
  // + hardened runtime + notarization).
  const hardenedRuntime = process.env.SEELELINK_SIGN_HARDENED_RUNTIME === '1';
  await signAsync({
    app: appPath,
    platform: 'darwin',
    identity: id.sha1,
    identityValidation: false,
    keychain: id.keychain,
    preAutoEntitlements: false,
    optionsForFile: (filePath) => ({
      entitlements: filePath === appPath ? entitlementsMain : entitlementsInherit,
      hardenedRuntime,
      timestamp: 'none',
    }),
  });
  const verify = runCapture('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
  if (verify.status !== 0) throw new Error(`codesign verify failed after signing: ${verify.output.trim()}`);
  const info = readAppInfo(appPath);
  if (info.signature === 'adhoc') throw new Error('refusing to accept ad-hoc signature after signing');
  if (info.identifier !== 'com.seelelink.app') {
    throw new Error(`unexpected bundle identifier after signing: ${info.identifier}`);
  }
  const out = {
    ...info,
    identityName: id.name,
    identitySha1: id.sha1,
    keychain: id.keychain,
    hardenedRuntime,
  };
  if (args.json) console.log(JSON.stringify(out));
  else {
    console.log(`app=${out.app}`);
    console.log(`version=${out.version}`);
    console.log(`identifier=${out.identifier}`);
    console.log(`signature=${out.signature || 'cms'}`);
    console.log(`authority=${out.authority || ''}`);
    console.log(`identity_name=${out.identityName}`);
    console.log(`identity_sha1=${out.identitySha1}`);
    console.log(`designated_requirement=${out.designatedRequirement}`);
    console.log(`asar_sha256=${out.asarSha256 || ''}`);
  }
}

main().catch((err) => {
  console.error(`error: ${err && err.message ? err.message : err}`);
  process.exit(1);
});
