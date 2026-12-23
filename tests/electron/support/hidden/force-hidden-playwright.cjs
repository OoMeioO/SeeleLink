'use strict';

/**
 * Preload (NODE_OPTIONS=--require) that rewrites playwright `_electron.launch`
 * calls to go through the offscreen wrapper and adds the required hidden /
 * mock-keychain flags. Lets existing Electron E2E scripts run without any
 * visible window or keychain dialog.
 */
const Module = require('module');

const wrapper = process.env.SEELE_HIDDEN_WRAPPER;
const snapshot = process.env.SEELE_HIDDEN_SNAPSHOT;
if (!wrapper || !snapshot) {
  throw new Error('SEELE_HIDDEN_WRAPPER and SEELE_HIDDEN_SNAPSHOT are required');
}

const originalLoad = Module._load;
Module._load = function seeleHiddenPlaywrightLoad(request, parent, isMain) {
  const exported = originalLoad.apply(this, arguments);
  const isPlaywright = request === 'playwright' || request === 'playwright-core'
    || /[/\\]playwright(?:-core)?(?:[/\\]index(?:\.js)?)?$/.test(request);
  if (!isPlaywright || !exported || !exported._electron || exported._electron.__seeleHiddenWrapped) {
    return exported;
  }
  const originalLaunch = exported._electron.launch.bind(exported._electron);
  exported._electron.launch = async function hiddenElectronLaunch(options = {}) {
    const args = [...(options.args || [])];
    const appArgIndex = args.findIndex((arg, index) => index > 0 && (arg === '.' || arg === snapshot));
    if (appArgIndex >= 0) args[appArgIndex] = wrapper;
    else args.push(wrapper);
    for (const flag of ['--hidden', '--use-mock-keychain', '--password-store=basic', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']) {
      if (!args.includes(flag)) args.push(flag);
    }
    const env = {
      ...process.env,
      ...(options.env || {}),
      SEELE_HIDDEN_SNAPSHOT: snapshot,
      SEELE_HIDDEN_WRAPPER: wrapper,
      SEELE_HIDDEN_AUDIT_FILE: process.env.SEELE_HIDDEN_AUDIT_FILE || '',
      SEELE_HIDDEN_BLOCK_PORTS: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    return originalLaunch({ ...options, args, env });
  };
  exported._electron.__seeleHiddenWrapped = true;
  return exported;
};
