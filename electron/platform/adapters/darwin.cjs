/**
 * macOS 平台适配器
 *
 * 原生红绿灯 + 原生菜单栏；本地 shell 用 zsh；串口是 /dev/cu.*。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function resolveShellFile() {
  for (const candidate of ['/bin/zsh', '/bin/bash']) {
    try { if (fs.existsSync(candidate)) return candidate; } catch (e) { /* ignore */ }
  }
  return '/bin/bash';
}

module.exports = {
  id: 'darwin',

  capabilities() {
    return {
      os: 'darwin',
      window: { chrome: 'native-traffic-lights', menu: 'native', modifiers: 'cmd' },
      shells: [
        { id: 'cmd', label: fs.existsSync('/bin/zsh') ? 'Zsh' : 'Bash' },
      ],
      features: {
        powershell: false,
        cmd: false,
        gdiCapture: false,
        adb: true,
        serial: true,
        autoLaunch: true,
        adbBridge: true,
        automation: false,
      },
      serial: { pattern: '/dev/cu.' },
      update: { install: 'installer' },
    };
  },

  windowOptions() {
    return {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 7 },
      scrollBounce: true,
      acceptFirstMouse: true,
      fullscreenable: true,
    };
  },

  adb: {
    name: 'adb',
    finder: 'which adb',
    searchDirs(home = os.homedir()) {
      return [
        process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools') : null,
        process.env.ANDROID_SDK_ROOT ? path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools') : null,
        '/opt/homebrew/bin',
        '/usr/local/bin',
        path.join(home, 'Library', 'Android', 'sdk', 'platform-tools'),
        path.join(home, 'Android', 'Sdk', 'platform-tools'),
      ].filter(Boolean);
    },
  },

  serialAccept(portPath) {
    return typeof portPath === 'string' && /^\/dev\/(cu|tty)\./.test(portPath);
  },

  openFolder(shellApi, dir) {
    if (!dir) return;
    try { shellApi.openPath(dir); } catch (e) { /* ignore */ }
  },

  resolveShell() {
    const file = resolveShellFile();
    return { file, args: ['-l'], env: {}, conpty: false };
  },

  loginItemGet(app) {
    try { return app.getLoginItemSettings().openAtLogin === true; } catch (e) { return false; }
  },
};
