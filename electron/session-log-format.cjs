/**
 * Session log formatting policy (D-01).
 *
 * Default: record metadata only (direction + byte length), never terminal /
 * serial payloads. Explicit opt-in (`log.transcript: true`) records redacted
 * content. Pure CJS for unit tests.
 */
'use strict';

const { redactText } = require('./log-redact.cjs');

function formatSessionLogEntry({ direction, data, time, capturePayload = false, stripAnsi } = {}) {
  const raw = data === undefined || data === null ? '' : String(data);
  const clean = typeof stripAnsi === 'function' ? stripAnsi(raw) : raw;
  if (!capturePayload) {
    if (!raw) return null;
    const bytes = Buffer.byteLength(clean, 'utf8');
    const dir = direction === 'send' ? 'send' : (direction === 'receive' ? 'receive' : String(direction || 'log'));
    return `[${time}] [${dir} ${bytes} bytes]\n`;
  }
  const redacted = redactText(clean);
  if (direction === 'send') {
    const cmdLine = redacted.replace(/\r?\n/g, '').trim();
    if (!cmdLine) return null;
    return `[${time}] ${cmdLine}\n`;
  }
  if (!redacted) return null;
  const lines = redacted.split('\n');
  return lines.map((line) => `[${time}] ${line}`).join('\n') + '\n';
}

module.exports = { formatSessionLogEntry };
