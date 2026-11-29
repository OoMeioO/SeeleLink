/**
 * Windows 平台适配器
 *
 * 只描述"这个平台是什么样、怎么跟它打交道"，不做 UI 决策。
 * 新增平台时复制一个文件并实现同样的字段即可。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

/** Git Bash 常见安装位置（`where bash` 失败时的兜底） */
const BASH_CANDIDATES = [
  'C:\\Windows\\System32\\bash.exe',
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
];

function resolveBash() {
  try {
    const out = execSync('where bash', { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      .trim().split(/\r?\n/)[0];
    if (out && fs.existsSync(out.trim())) return out.trim();
  } catch (e) { /* 继续找固定路径 */ }
  for (const p of BASH_CANDIDATES) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* ignore */ }
  }
  return 'bash';
}

module.exports = {
  id: 'win32',

  capabilities() {
    return {
      os: 'win32',
      window: { chrome: 'custom', menu: 'in-window', modifiers: 'ctrl' },
      shells: [
        { id: 'powershell', label: 'PowerShell' },
        { id: 'cmd', label: 'Bash' },
      ],
      features: {
        powershell: true,
        cmd: true,
        gdiCapture: true,
        adb: true,
        serial: true,
        autoLaunch: true,
        adbBridge: true,
        automation: true,
      },
      serial: { pattern: 'COM' },
      update: { install: 'nsis-silent' },
    };
  },

  windowOptions() {
    // 自绘标题栏 + 右侧自绘控制按钮
    return { frame: false };
  },

  adb: {
    name: 'adb.exe',
    finder: 'where adb',
    searchDirs(home = os.homedir()) {
      return [
        process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools') : null,
        process.env.ANDROID_SDK_ROOT ? path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools') : null,
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools') : null,
        path.join(home, 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools'),
        'C:\\Android\\Sdk\\platform-tools',
        'C:\\Program Files\\Android\\android-sdk\\platform-tools',
        'C:\\Program Files (x86)\\Android\\android-sdk\\platform-tools',
      ].filter(Boolean);
    },
  },

  serialAccept(portPath) {
    return typeof portPath === 'string' && /^COM\d+/i.test(portPath);
  },

  openFolder(shellApi, dir) {
    if (!dir) return;
    try { execSync(`explorer "${dir}"`, { windowsHide: true }); } catch (e) { /* ignore */ }
  },

  resolveShell(kind) {
    if (kind === 'powershell') {
      return {
        file: 'powershell.exe',
        args: ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass',
          '-Command', 'try { Remove-Module PSReadLine -Force -ErrorAction SilentlyContinue } catch {}'],
        env: {},
        conpty: true,
      };
    }
    return {
      file: resolveBash(),
      args: ['--login', '-i'],
      env: {
        LC_ALL: 'en_US.UTF-8',
        LANG: 'en_US.UTF-8',
        MSYS: 'enablewjdriver',
        PS1: '\\u@\\h:\\w\\$ ',
      },
      conpty: false,
    };
  },

  loginItemGet(app) {
    // dev 版登录项键名与 app.getName() 不一致，直接扫注册表更可靠
    try {
      const out = execSync('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"', {
        encoding: 'utf8', timeout: 5000, windowsHide: true,
      });
      const exeMarker = path.basename(process.execPath).toLowerCase();
      return out.split('\n').some((line) => {
        if (!line.trim() || !line.includes('REG_SZ')) return false;
        const data = line.split('REG_SZ')[1] || '';
        return data.toLowerCase().includes(exeMarker);
      });
    } catch (e) {
      return false;
    }
  },
};
