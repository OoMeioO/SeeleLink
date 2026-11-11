/**
 * presets.cjs — operation preset registry for SeeleLink.
 *
 * A preset describes a device operation (install APK, power off, pull
 * device logs, dump props...) with one or more VARIANT recipes — the same
 * operation executed through different transports (adb / serial / ssh).
 * This keeps "how a vendor does an operation" as data, not code: add a
 * JSON file, get a new operation button.
 *
 * Sources scanned in order (later overrides earlier by id):
 *   1. <app>/electron/presets/*.json            — builtin presets
 *   2. ~/.seelelink/plugins/<plugin>/presets/*.json — user/team plugins
 *
 * The engine that RUNS a preset lives in the renderer (each step maps to an
 * existing electronAPI bridge: execAdb / serialExecute / ftp* / log-session*)
 * so no new transport plumbing is needed here.
 *
 * Preset JSON schema (see electron/presets/_schema.md):
 *   { id, name, description, category, icon,
 *     inputs:  [ { key, label, type: 'text'|'password'|'file'|'device', default? } ],
 *     variants: [ { id, label, transport: 'adb'|'serial'|'ssh',
 *                   requires: { device?: bool, conn?: bool },
 *                   steps: [ Step… ] } ] }
 * Step: { action, name, optional?, ...args } where action is one of:
 *   { action:'adB', args:[…] }                       -> electronAPI.execAdb
 *   { action:'adbKeyevent', code }                   -> keyevent shortcut
 *   { action:'serial', send, expect? }               -> serialExecute + data match
 *   { action:'ssh', cmd }                            -> sshExecute
 *   { action:'wait', ms }                            -> delay
 *   { action:'logSession.start'|'logSession.stop', … } -> log session capture
 *   { action:'prop', tag, … }                        -> getprop key/value
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const BUILTIN_DIR = path.join(__dirname, 'presets');
const PLUGIN_PRESETS_SUBDIR = path.join('presets'); // <plugin>/presets/*.json

function walkSearch(dir, predicate) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      // plugin subdir: <plugin>/presets/
      const presetsDir = path.join(full, PLUGIN_PRESETS_SUBDIR);
      if (fs.existsSync(presetsDir)) {
        try {
          for (const p of fs.readdirSync(presetsDir, { withFileTypes: true })) {
            if (p.isFile() && p.name.toLowerCase().endsWith('.json') && predicate(presetsDir, p.name)) {
              out.push({ dir: presetsDir, file: p.name, root: dir, plugin: ent.name });
            }
          }
        } catch (e) { /* ignore unreadable plugin dir */ }
      }
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.json') && predicate(dir, ent.name)) {
      out.push({ dir, file: ent.name, root: dir });
    }
  }
  return out;
}

function loadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (e) {
    console.error('[presets] parse error', filePath, e.message);
    return null;
  }
}

/** List all presets + a per-id source map. Later sources override same-id. */
function listPresets() {
  const byId = new Map();
  const sources = [];

  const builtin = walkSearch(BUILTIN_DIR, () => true);
  for (const f of builtin) {
    const p = loadJson(path.join(f.dir, f.file));
    if (p && p.id) byId.set(p.id, { ...p, _source: 'builtin', _file: path.join(f.dir, f.file) });
  }
  sources.push({ source: 'builtin', dir: BUILTIN_DIR, count: builtin.length });

  const userRoot = path.join(os.homedir(), '.seelelink', 'plugins');
  const user = walkSearch(userRoot, () => true);
  for (const f of user) {
    const p = loadJson(path.join(f.dir, f.file));
    if (p && p.id) byId.set(p.id, { ...p, _source: 'plugin', _plugin: f.plugin, _file: path.join(f.dir, f.file) });
  }
  sources.push({ source: 'plugins', dir: userRoot, count: user.length });

  return {
    ok: true,
    presets: Array.from(byId.values()),
    sources,
  };
}

/** Raw file content of one preset (for editing/view source). */
function getPreset(id) {
  const all = listPresets();
  return all.presets.find((p) => p.id === id) || null;
}

function createOps(deps) {
  const log = deps.log || ((...a) => console.log('[presets]', ...a));
  return {
    list: () => listPresets(),
    get: (id) => getPreset(id),
  };
}

function registerPresetIpc(deps) {
  if (!deps || !deps.ipcMain) throw new Error('presets: ipcMain is required');
  const ops = createOps(deps);
  const { ipcMain } = deps;
  ipcMain.handle('presets:list', () => ops.list());
  ipcMain.handle('presets:get', (event, id) => ops.get(id));
  return ops;
}

module.exports = { registerPresetIpc, createOps, listPresets };