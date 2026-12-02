/**
 * macOS Platform Control Implementation
 *
 * macOS 的桌面自动化没有可直接调用的 Win32/GDI 等价物：
 *   - 鼠标移动/点击/拖拽：使用可选的 `cliclick`（brew install cliclick）
 *   - 键盘输入：AppleScript / System Events（需要“辅助功能”权限）
 *   - 屏幕截图：系统自带 `screencapture`（需要“屏幕录制”权限）
 *
 * 因此这里是一个「有限实现」：截图开箱可用；鼠标/键盘要求 cliclick +
 * 辅助功能权限，缺失时返回可读错误。平台能力里 `automation` 仍为 false，
 * 主进程会据此对鼠标/键盘命令做门禁，避免调用半成品实现。
 */

const { execFile, spawn } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 50 * 1024 * 1024;

/** macOS 虚拟键码（System Events `key code`） */
const KEY_CODES = {
  Enter: 36, Return: 36, Escape: 53, Esc: 53, Tab: 48, Backspace: 51, Delete: 117,
  ArrowUp: 126, ArrowDown: 125, ArrowLeft: 123, ArrowRight: 124,
  Home: 115, End: 119, PageUp: 116, PageDown: 121, Space: 49,
  F1: 122, F2: 120, F3: 99, F4: 118, F5: 96, F6: 97,
  F7: 98, F8: 100, F9: 101, F10: 109, F11: 103, F12: 111,
};

const MODIFIERS = {
  ctrl: 'control down', control: 'control down',
  cmd: 'command down', command: 'command down', meta: 'command down',
  alt: 'option down', option: 'option down',
  shift: 'shift down',
};

/** 校验并返回整数坐标（允许负值：多显示器可位于主屏左侧/上方）。 */
function asCoord(value, name) {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('Invalid ' + (name || 'coordinate'));
  return n;
}

/** 校验宽高：必须是正整数。 */
function asSize(value, name) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Invalid ' + (name || 'size'));
  return n;
}

function escapeAppleScriptString(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** 通过 osascript 执行一段 AppleScript（参数化，避免 shell 注入）。 */
async function runAppleScript(script) {
  const { stdout } = await execFileAsync('osascript', ['-e', script], { maxBuffer: MAX_BUFFER });
  return stdout;
}

/** 运行 cliclick；未安装时给出明确提示。 */
async function runCliclick(args) {
  try {
    const { stdout } = await execFileAsync('cliclick', args, { maxBuffer: MAX_BUFFER });
    return stdout;
  } catch (e) {
    if (e && (e.code === 'ENOENT' || /not found|ENOENT/i.test(String(e.message || '')))) {
      throw new Error('需要安装 cliclick（brew install cliclick）才能使用 macOS 鼠标自动化');
    }
    throw e;
  }
}

/** 把文本写入剪贴板（用于非 ASCII 输入）。 */
function writeClipboard(text) {
  return new Promise((resolve, reject) => {
    const p = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => reject(e));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || 'pbcopy failed'))));
    p.stdin.end(String(text));
  });
}

/** 构造一次按键的 AppleScript 片段。keys 形如 ['Ctrl','a'] / ['Enter']。 */
function buildKeyScript(keys) {
  const list = (Array.isArray(keys) ? keys : [keys]).filter((k) => typeof k === 'string' && k.length > 0);
  if (list.length === 0) throw new Error('keys is required');
  const mods = [];
  let key = null;
  for (const item of list) {
    const mod = MODIFIERS[item.toLowerCase()];
    if (mod) mods.push(mod);
    else key = item;
  }
  if (!key) throw new Error('missing non-modifier key');

  const using = mods.length ? ' using {' + mods.join(', ') + '}' : '';
  const code = KEY_CODES[key];
  if (code !== undefined) {
    return 'tell application "System Events" to key code ' + code + using;
  }
  if (key.length === 1) {
    return 'tell application "System Events" to keystroke "' + escapeAppleScriptString(key) + '"' + using;
  }
  throw new Error('Unknown key: ' + key);
}

/**
 * 鼠标控制（cliclick）。
 */
const mouseControl = {
  async getPosition() {
    const out = await runCliclick(['p']);
    const match = String(out).trim().match(/(\d+)\s*,\s*(\d+)/);
    if (!match) throw new Error('无法读取鼠标位置（cliclick 输出异常）');
    return { x: parseInt(match[1], 10), y: parseInt(match[2], 10) };
  },

  async setPosition(x, y) {
    const xn = asCoord(x, 'x');
    const yn = asCoord(y, 'y');
    await runCliclick(['m:' + xn + ',' + yn]);
  },

  async click(x, y, button = 'left') {
    const xn = asCoord(x, 'x');
    const yn = asCoord(y, 'y');
    const prefix = button === 'right' ? 'rc:' : 'c:';
    await runCliclick([prefix + xn + ',' + yn]);
  },

  async doubleClick(x, y) {
    const xn = asCoord(x, 'x');
    const yn = asCoord(y, 'y');
    await runCliclick(['dc:' + xn + ',' + yn]);
  },

  async drag(fromX, fromY, toX, toY) {
    const fx = asCoord(fromX, 'fromX');
    const fy = asCoord(fromY, 'fromY');
    const tx = asCoord(toX, 'toX');
    const ty = asCoord(toY, 'toY');
    await runCliclick(['dd:' + fx + ',' + fy, 'dm:' + tx + ',' + ty, 'du:' + tx + ',' + ty]);
  },
};

/**
 * 键盘控制（AppleScript / System Events）。
 */
const keyboardControl = {
  async typeText(text) {
    if (typeof text !== 'string' || text.length > 1000) throw new Error('Invalid text');
    // ASCII 单行直接 keystroke；含换行/制表/非 ASCII（中文等）走剪贴板 + Cmd+V
    if (/^[\x20-\x7E]*$/.test(text)) {
      await runAppleScript('tell application "System Events" to keystroke "' + escapeAppleScriptString(text) + '"');
      return;
    }
    await writeClipboard(text);
    await runAppleScript('tell application "System Events" to keystroke "v" using command down');
  },

  async pressKey(key) {
    await runAppleScript(buildKeyScript([key]));
  },

  async pressKeys(keys) {
    await runAppleScript(buildKeyScript(keys));
  },

  async copy() {
    await runAppleScript('tell application "System Events" to keystroke "c" using command down');
  },

  async paste() {
    await runAppleScript('tell application "System Events" to keystroke "v" using command down');
  },

  async cut() {
    await runAppleScript('tell application "System Events" to keystroke "x" using command down');
  },

  async selectAll() {
    await runAppleScript('tell application "System Events" to keystroke "a" using command down');
  },
};

/** 读取 PNG 像素尺寸（sips）。 */
async function imageSize(file) {
  try {
    const { stdout } = await execFileAsync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file], { maxBuffer: 1024 * 1024 });
    const w = /pixelWidth:\s*(\d+)/.exec(stdout);
    const h = /pixelHeight:\s*(\d+)/.exec(stdout);
    if (w && h) return { width: parseInt(w[1], 10), height: parseInt(h[1], 10) };
  } catch (e) { /* fall through */ }
  return { width: 0, height: 0 };
}

async function captureToFile(file, args) {
  try {
    await execFileAsync('screencapture', ['-x', ...args, file], { maxBuffer: MAX_BUFFER });
    const base64 = fs.readFileSync(file).toString('base64');
    const size = await imageSize(file);
    return {
      base64,
      width: size.width,
      height: size.height,
      format: 'png',
      timestamp: Date.now(),
    };
  } finally {
    try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
  }
}

function tempPng(prefix) {
  return path.join(os.tmpdir(), 'seelelink-' + prefix + '-' + process.pid + '-' + Date.now() + '.png');
}

/**
 * 屏幕截图（screencapture）。
 */
const screenControl = {
  async capture() {
    return captureToFile(tempPng('screen'), []);
  },

  async captureRegion(x, y, width, height) {
    const xn = asCoord(x, 'x');
    const yn = asCoord(y, 'y');
    const wn = asSize(width, 'width');
    const hn = asSize(height, 'height');
    return captureToFile(tempPng('region'), ['-R', xn + ',' + yn + ',' + wn + ',' + hn]);
  },

  async captureWindow(bounds) {
    const { x, y, width, height } = bounds || {};
    return this.captureRegion(x, y, width, height);
  },

  async bringToForeground() {
    throw new Error('bringToForeground 在 macOS 上暂未实现（需要按进程名/窗口 ID 激活）');
  },

  async list() {
    try {
      const { stdout } = await execFileAsync('system_profiler', ['SPDisplaysDataType'], { maxBuffer: 10 * 1024 * 1024 });
      const m = /Resolution:\s*(\d+)\s*x\s*(\d+)/.exec(stdout);
      return [{
        name: 'Built-in Display',
        width: m ? parseInt(m[1], 10) : 0,
        height: m ? parseInt(m[2], 10) : 0,
        x: 0, y: 0, primary: true,
      }];
    } catch (e) {
      return [{ name: 'Built-in Display', width: 0, height: 0, x: 0, y: 0, primary: true }];
    }
  },
};

function create(log) {
  log('[Platform:darwin] Control loaded (limited: cliclick + Accessibility required for mouse/keyboard)');
  return {
    mouse: mouseControl,
    keyboard: keyboardControl,
    screen: screenControl,
    debug: {
      getLogs: () => [],
      getStats: () => ({}),
      clear: () => {},
      setLevel: () => false,
      getLevel: () => 'debug',
      export: () => '{}',
      addLog: () => {},
    },
  };
}

module.exports = {
  create,
  // 供单测使用的纯函数
  _test: { KEY_CODES, MODIFIERS, asCoord, asSize, escapeAppleScriptString, buildKeyScript },
};