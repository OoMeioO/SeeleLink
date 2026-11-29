#!/usr/bin/env node
/**
 * render-icon.cjs — 把 SVG 图标渲染成 PNG（用 Electron 自己的 Chromium，不依赖 ImageMagick）
 *
 * 用法（必须用 Electron 运行，不能用 node）：
 *   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
 *     scripts/render-icon.cjs <input.svg> <output.png> [size]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const [, , input, output, sizeArg] = process.argv;
const size = Number.parseInt(sizeArg || '1024', 10);

if (!input || !output) {
  console.error('用法: electron scripts/render-icon.cjs <input.svg> <output.png> [size]');
  process.exit(2);
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: size,
    height: size,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: false },
  });
  try {
    await win.loadFile(path.resolve(input));
    // 等一帧确保 SVG 渐变/字体已光栅化
    await new Promise((r) => setTimeout(r, 400));
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
    // Retina 屏 capturePage 返回 devicePixel 尺寸，统一缩到目标尺寸再落盘
    const out = image.getSize().width === size ? image : image.resize({ width: size, height: size, quality: 'best' });
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    fs.writeFileSync(path.resolve(output), out.toPNG());
    console.log(`[render-icon] ${input} -> ${output} (${out.getSize().width}x${out.getSize().height})`);
    app.exit(0);
  } catch (err) {
    console.error('[render-icon] 渲染失败:', err.message);
    app.exit(1);
  }
});
