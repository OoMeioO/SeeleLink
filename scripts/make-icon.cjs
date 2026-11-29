#!/usr/bin/env node
/**
 * make-icon.cjs — 把整幅方图处理成 macOS 风格应用图标
 *
 * 1024 画布内留出边距、圆角裁切、透明背景（系统会再加投影）。
 * 用法（必须用 Electron 运行）：
 *   Electron scripts/make-icon.cjs <source.png> <output.png>
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const [, , input, output] = process.argv;
if (!input || !output) {
  console.error('用法: electron scripts/make-icon.cjs <source.png> <output.png>');
  process.exit(2);
}

const src = path.resolve(input);
if (!fs.existsSync(src)) {
  console.error('源文件不存在:', src);
  process.exit(2);
}

// macOS 图标规范：1024 画布，主体约 824px，圆角约 186px
const CANVAS = 1024;
const BODY = 824;
const RADIUS = 186;

const html = `<!doctype html><meta charset="utf-8">
<style>
  html,body{margin:0;padding:0;background:transparent;overflow:hidden}
  .wrap{width:${CANVAS}px;height:${CANVAS}px;display:flex;align-items:center;justify-content:center}
  img{width:${BODY}px;height:${BODY}px;border-radius:${RADIUS}px;display:block}
</style>
<div class="wrap"><img src="file://${encodeURI(src)}"></div>`;

// data: 页面不能加载 file:// 图片，必须落成本地 HTML 再用 loadFile
const tmpHtml = path.join(require('os').tmpdir(), `seelelink-icon-${process.pid}.html`);
fs.writeFileSync(tmpHtml, html, 'utf8');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: CANVAS, height: CANVAS, show: false, frame: false,
    transparent: true, backgroundColor: '#00000000',
  });
  try {
    await win.loadFile(tmpHtml);
    await new Promise((r) => setTimeout(r, 400));
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: CANVAS, height: CANVAS });
    const out = image.getSize().width === CANVAS ? image : image.resize({ width: CANVAS, height: CANVAS, quality: 'best' });
    fs.writeFileSync(path.resolve(output), out.toPNG());
    console.log(`[make-icon] ${input} -> ${output} (${out.getSize().width}x${out.getSize().height})`);
    app.exit(0);
  } catch (e) {
    console.error('[make-icon] 失败:', e.message);
    app.exit(1);
  }
});
