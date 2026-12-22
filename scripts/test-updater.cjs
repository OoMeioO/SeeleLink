#!/usr/bin/env node
/**
 * test-updater.cjs — 本地联调更新链路（必须用 Electron 运行）
 *
 *   SEELELINK_FORCE_UPDATE=1 \
 *   SEELELINK_UPDATE_API=http://127.0.0.1:9099 \
 *   SEELELINK_GITHUB_REPO=test/repo \
 *   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron scripts/test-updater.cjs
 *
 * 只执行 check + download，不会安装；退出码 0 表示链路通过。
 * 注意：mock Release 的 asset 必须提供 digest: "sha256:<64hex>"（可选 size），
 * 缺失或不匹配会被 updater 拒绝；完整动态校验见 tests/updater-integrity.cjs。
 */
const { app } = require('electron');
const { createUpdater } = require('../electron/updater.cjs');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const updater = createUpdater({
    log: (...args) => console.log('[test-updater]', ...args),
    getWindow: () => null,
    onBeforeInstall: () => {},
    // 直接运行脚本时 app.getVersion() 返回 Electron 版本，这里用 package.json
    currentVersion: require('../package.json').version,
  });

  const checked = await updater.check();
  console.log('[test-updater] check =>', JSON.stringify(checked));
  if (checked.status !== 'available') {
    console.log('[test-updater] ❌ 未进入 available 状态');
    app.exit(2);
    return;
  }

  const downloaded = await updater.download();
  console.log('[test-updater] download =>', JSON.stringify(downloaded));
  if (downloaded.status !== 'downloaded') {
    console.log('[test-updater] ❌ 下载未完成');
    app.exit(3);
    return;
  }

  console.log('[test-updater] ✅ 更新链路通过（check → download）');
  app.exit(0);
});
