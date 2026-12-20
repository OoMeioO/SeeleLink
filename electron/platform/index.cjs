/**
 * Platform Abstraction Layer
 *
 * Provides unified interface for platform-specific functionality:
 * - Mouse Control
 * - Keyboard Control
 * - Screen Capture
 *
 * Usage:
 *   const platform = require('./platform');
 *   const { mouse, keyboard, screen } = platform.createControl();
 */

const path = require('path');
const os = require('os');

const ADAPTER_FILES = {
  win32: './adapters/win32.cjs',
  darwin: './adapters/darwin.cjs',
  linux: './adapters/linux.cjs',
};

/**
 * 获取当前平台的适配器（窗口 / shell / adb / 串口 / 打开目录 / 自启）。
 * 适配器只返回数据与动作，UI 决策由 renderer 根据 capabilities 做。
 * @param {string} [platform] 默认 process.platform，测试时可注入
 */
function getAdapter(platform = process.platform) {
  const file = ADAPTER_FILES[platform];
  if (!file) throw new Error(`Unsupported platform: ${platform}`);
  return require(file);
}

/** 暴露给渲染层的平台能力描述（JSON-safe） */
function getCapabilities(platform = process.platform) {
  return getAdapter(platform).capabilities();
}

/**
 * Detect current platform
 * @returns {'windows' | 'linux' | 'darwin'}
 */
function detectPlatform() {
  const platform = process.platform;
  switch (platform) {
    case 'win32': return 'windows';
    case 'linux': return 'linux';
    case 'darwin': return 'darwin';
    default: return 'unknown';
  }
}

/**
 * Create platform-specific control implementation
 * @param {Object} options
 * @param {Object} options.log - Logger function
 * @returns {Object} Control implementation
 */
function createControl(options = {}) {
  const platform = detectPlatform();
  const log = options.log || ((...args) => console.log('[Platform]', ...args));

  log(`Initializing platform control for: ${platform}`);

  let control;
  switch (platform) {
    case 'windows':
      control = require('./WindowsControl.cjs');
      break;
    case 'linux':
      control = require('./LinuxControl.cjs');
      break;
    case 'darwin':
      control = require('./DarwinControl.cjs');
      break;
    default:
      throw new Error(`Unsupported platform: ${platform}`);
  }

  return control.create(log);
}

/**
 * Get platform info
 * @returns {{ platform: string, arch: string, version: string }}
 */
function getPlatformInfo() {
  return {
    platform: detectPlatform(),
    arch: process.arch,
    version: os.release(),
  };
}

/**
 * Check if current platform supports control features
 * @returns {boolean}
 */
function isControlSupported() {
  const platform = detectPlatform();
  return ['windows', 'linux', 'darwin'].includes(platform);
}

/**
 * Readable error returned by every automation-gated path.
 * Kept in one place so the Control API (TCP), IPC and MCP keyboard tools
 * report exactly the same message.
 */
const AUTOMATION_UNSUPPORTED_ERROR = '当前平台未实现桌面自动化（鼠标/键盘）';

/**
 * Shared capability gate for desktop automation (mouse/keyboard).
 *
 * macOS intentionally declares `features.automation=false` (DarwinControl is a
 * limited AppleScript implementation), so both the Control API and the MCP
 * keyboard tools must deny there. Windows declares it true and allows it;
 * Linux is still a scaffold and currently declares false as well.
 *
 * @param {string} [platform] defaults to process.platform; injectable for tests
 * @returns {boolean}
 */
function isAutomationSupported(platform = process.platform) {
  try {
    return getCapabilities(platform).features.automation === true;
  } catch (e) {
    return false;
  }
}

/**
 * Shared gate result for automation-gated commands.
 * @param {string} [platform]
 * @returns {{ allowed: boolean, error: string | null }}
 */
function automationGate(platform = process.platform) {
  return isAutomationSupported(platform)
    ? { allowed: true, error: null }
    : { allowed: false, error: AUTOMATION_UNSUPPORTED_ERROR };
}

module.exports = {
  detectPlatform,
  createControl,
  getPlatformInfo,
  isControlSupported,
  getAdapter,
  getCapabilities,
  AUTOMATION_UNSUPPORTED_ERROR,
  isAutomationSupported,
  automationGate,
};
