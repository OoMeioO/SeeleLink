/**
 * Linux 平台适配器
 *
 * 自绘窗口 + 窗口内菜单；本地 shell 用 bash；串口是 /dev/tty* / /dev/cu.*。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

module.exports = {
  id: 'linux',

  capabilities() {
    return {
      os: 'linux',
      window: { chrome: 'custom', menu: 'in-window', modifiers: 'ctrl' },
      shells: [
        { id: 'cmd', label: 'Bash' },
      ],
      features: {
        powershell: false,
        cmd: false,
        gdiCapture: false,
        adb: true,
        serial: true,
        autoLaunch: false,
        adbBridge: true,
        automation: false,
      },
      serial: { pattern: '/dev/tty' },
      update: { install: 'external' },
    };
  },

  windowOptions() {
    return { frame: false };
  },

  adb: {
    name: 'adb',
    finder: 'which adb',
    searchDirs(home = os.homedir()) {
      return [
        process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools') : null,
        process.env.ANDROID_SDK_ROOT ? path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools') : null,
        '/usr/local/bin',
        '/usr/bin',
        path.join(home, 'Android', 'Sdk', 'platform-tools'),
      ].filter(Boolean);
    },
  },

  serialAccept(portPath) {
    return typeof portPath === 'string' && /^\/dev\/(tty|cu)/.test(portPath);
  },

  openFolder(shellApi, dir) {
    if (!dir) return;
    try { shellApi.openPath(dir); } catch (e) { /* ignore */ }
  },

  resolveShell() {
    return { file: fs.existsSync('/bin/bash') ? '/bin/bash' : 'sh', args: ['-l'], env: {}, conpty: false };
  },

  loginItemGet(app) {
    try { return app.getLoginItemSettings().openAtLogin === true; } catch (e) { return false; }
  },
};
