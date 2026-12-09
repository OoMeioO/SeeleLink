#!/usr/bin/env node
/**
 * make-tray-icon.cjs — 从应用图标生成 macOS 菜单栏/Windows 托盘图标
 *
 * 输出 16/32/48/64px 多档（1x/2x/3x/4x），透明背景、轻微圆角。
 * 用法（必须用 Electron 运行）：
 *   Electron scripts/make-tray-icon.cjs <source.png> <out-dir>
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const [, , input, outDir] = process.argv;
if (!input || !outDir) {
  console.error('用法: electron scripts/make-tray-icon.cjs <source.png> <out-dir>');
  process.exit(2);
}
const src = path.resolve(input);
if (!fs.existsSync(src)) {
  console.error('源文件不存在:', src);
  process.exit(2);
}
const srcUrl = pathToFileURL(src).href;

const TARGETS = [
  { size: 16, file: 'tray-icon.png' },
  { size: 32, file: 'tray-icon@2x.png' },
  { size: 48, file: 'tray-icon@3x.png' },
  { size: 64, file: 'tray-icon@4x.png' },
];
const SCALE = 4;
const CANVAS = 64 * SCALE; // 最大渲染画布，复用一个窗口

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: CANVAS, height: CANVAS, show: false, frame: false,
    transparent: true, backgroundColor: '#00000000',
  });

  try {
    for (const target of TARGETS) {
      const size = target.size * SCALE;
      const radius = Math.round(target.size * 0.22 * SCALE);
      const html = `<!doctype html><meta charset="utf-8">
<style>
  html,body{margin:0;padding:0;background:transparent;overflow:hidden}
  img{width:${size}px;height:${size}px;border-radius:${radius}px;display:block}
</style>
<img src="${srcUrl}">`;
      const tmpHtml = path.join(os.tmpdir(), `seelelink-tray-${process.pid}-${target.size}.html`);
      fs.writeFileSync(tmpHtml, html, 'utf8');

      await win.loadFile(tmpHtml);
      await new Promise((r) => setTimeout(r, 250));
      const shot = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
      const out = shot.resize({ width: target.size, height: target.size, quality: 'best' });
      fs.mkdirSync(path.resolve(outDir), { recursive: true });
      fs.writeFileSync(path.join(path.resolve(outDir), target.file), out.toPNG());
      console.log(`[make-tray] ${target.file} (${target.size}x${target.size})`);
      try { fs.rmSync(tmpHtml, { force: true }); } catch (e) { /* ignore */ }
    }
    win.destroy();
    app.exit(0);
  } catch (e) {
    console.error('[make-tray] 失败:', e.message);
    win.destroy();
    app.exit(1);
  }
});
