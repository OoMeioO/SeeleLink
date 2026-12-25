#!/usr/bin/env node
/**
 * Read-only preflight audit for ~/.seelelink/config.yaml secrets.
 *
 * Reports field paths, lengths and format categories only — never values.
 * Useful before copying config.yaml between machines: safe:v1 blobs are bound
 * to the OS keychain/user/machine and app signature, and legacy
 * iv:tag:cipher blobs are derived from the original machine's
 * homedir+hostname+platform, so neither survives a plain file copy.
 *
 * Usage:
 *   node scripts/check-config-secrets.cjs [config.yaml] [--json] [--strict]
 *   --strict exits 1 when any non-empty secret field is present.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const yaml = require('js-yaml');

const SAFE_PREFIX = 'safe:v1:';
const LEGACY_AES_RE = /^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]+$/i;

/** Classify a stored secret without retaining/returning its value. */
function classifySecret(value) {
  if (value === undefined || value === null) return { category: 'missing', length: 0, portable: true };
  if (typeof value !== 'string') return { category: 'invalid-type', length: 0, portable: false };
  if (value === '') return { category: 'empty', length: 0, portable: true };
  if (/^\*+$/.test(value)) return { category: 'mask-stars', length: value.length, portable: false };
  if (value.startsWith(SAFE_PREFIX)) {
    const b64 = value.slice(SAFE_PREFIX.length);
    return {
      category: 'safe:v1-keychain',
      length: value.length,
      base64Length: b64.length,
      validBase64: /^[A-Za-z0-9+/]+={0,2}$/.test(b64),
      portable: false,
    };
  }
  if (LEGACY_AES_RE.test(value)) {
    const parts = value.split(':');
    return {
      category: 'legacy-machine-aes',
      length: value.length,
      ivHexLength: parts[0].length,
      tagHexLength: parts[1].length,
      cipherHexLength: parts[2].length,
      portable: false,
    };
  }
  return { category: 'plaintext', length: value.length, portable: false };
}

/** Audit a parsed config document; output contains no secret values. */
function auditConfigDoc(doc) {
  const fields = [];
  const add = (fieldPath, value, note) => {
    const info = classifySecret(value);
    fields.push({ path: fieldPath, ...info, ...(note ? { note } : {}) });
  };
  const settings = (doc && typeof doc.settings === 'object' && doc.settings) || {};
  add('settings.webBridge.token', settings.webBridge && settings.webBridge.token,
    settings.webBridge && settings.webBridge.tokenUnavailable ? 'tokenUnavailable=true' : undefined);
  add('settings.mcpApi.token', settings.mcpApi && settings.mcpApi.token,
    settings.mcpApi && settings.mcpApi.tokenUnavailable ? 'tokenUnavailable=true' : undefined);
  add('settings.deviceToken', settings.deviceToken,
    settings.deviceTokenUnavailable ? 'deviceTokenUnavailable=true' : undefined);
  const connections = Array.isArray(doc && doc.connections) ? doc.connections : [];
  connections.forEach((conn, index) => {
    if (!conn || typeof conn !== 'object') return;
    add(`connections[${index}].password`, conn.password,
      conn.passwordUnavailable ? 'passwordUnavailable=true' : undefined);
  });

  const summary = { total: fields.length, byCategory: {} };
  for (const field of fields) {
    summary.byCategory[field.category] = (summary.byCategory[field.category] || 0) + 1;
  }
  const warnings = [];
  if (summary.byCategory['safe:v1-keychain']) {
    warnings.push('safe:v1 blobs are bound to the current OS keychain/user/machine and app signature; they will not decrypt after copying config.yaml to another machine/user.');
  }
  if (summary.byCategory['legacy-machine-aes']) {
    warnings.push('legacy machine-AES blobs are derived from homedir+hostname+platform of the original machine; they cannot be decrypted on a different machine.');
  }
  if (summary.byCategory.plaintext) {
    warnings.push('plaintext secrets found in config; migrate to the OS keychain before copying/sharing.');
  }
  if (summary.byCategory['mask-stars']) {
    warnings.push('masked placeholder values found; they are not usable credentials.');
  }
  return { fields, summary, warnings };
}

function formatReport(report, configPath) {
  const counts = Object.entries(report.summary.byCategory).map(([k, v]) => `${k}=${v}`).join(' ');
  const lines = [
    `config-secret-audit: ${configPath}`,
    `summary: total=${report.summary.total}${counts ? ' ' + counts : ''}`,
  ];
  for (const field of report.fields) {
    const extra = [];
    if (field.base64Length !== undefined) extra.push(`b64Len=${field.base64Length}`);
    if (field.cipherHexLength !== undefined) extra.push(`cipherHexLen=${field.cipherHexLength}`);
    if (field.note) extra.push(field.note);
    lines.push(`- ${field.path}: category=${field.category} len=${field.length}${extra.length ? ' ' + extra.join(' ') : ''}`);
  }
  for (const warning of report.warnings) lines.push(`WARNING: ${warning}`);
  return lines.join('\n');
}

function main(argv) {
  const args = argv.slice(2);
  const strict = args.includes('--strict');
  const json = args.includes('--json');
  const fileArg = args.find((a) => !a.startsWith('--'));
  const configPath = fileArg || path.join(os.homedir(), '.seelelink', 'config.yaml');
  let doc;
  try {
    doc = yaml.load(fs.readFileSync(configPath, 'utf8')) || {};
  } catch (e) {
    console.error(`config-secret-audit: failed to read/parse ${configPath}: ${e.message}`);
    return 2;
  }
  const report = auditConfigDoc(doc);
  if (json) console.log(JSON.stringify({ configPath, ...report }, null, 2));
  else console.log(formatReport(report, configPath));
  const nonPortable = report.fields.filter((f) => f.category !== 'empty' && f.category !== 'missing').length;
  return strict && nonPortable > 0 ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv);

module.exports = { classifySecret, auditConfigDoc, formatReport };
