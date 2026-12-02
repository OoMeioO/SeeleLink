# 后台模式、系统托盘与开机自启

SeeleLink 支持“窗口关了应用还活着”的后台常驻模式：关闭窗口默认隐藏到系统托盘（macOS 为菜单栏），所有服务（Control API / WebBridge / Web UI / MCP）继续运行；只有托盘/菜单栏里的“退出”才会真正结束进程。

## 配置项（`~/.seelelink/config.yaml` 的 `settings.startup`）

| 字段 | 默认 | 说明 |
|------|------|------|
| `autoLaunch` | `false` | 开机自启。Windows 注册 `HKCU\...\Run`；macOS 注册登录项 |
| `launchHidden` | `true` | 自启时以隐藏模式启动（只进托盘/菜单栏，不显示窗口） |
| `minimizeToTray` | `true` | 点关闭按钮隐藏到托盘/菜单栏而非退出；设为 `false` 时关闭即退出 |

设置界面：Settings → **后台模式 & 开机自启**；托盘/菜单栏菜单“显示 SeeleLink”随时把窗口找回来。

## 命令行

- `SeeleLink --hidden` — 隐藏启动（Windows 开机自启使用此参数）。
- `--debug-gpu` — 禁用硬件加速（截图黑屏排障用）。

## 平台差异

- **Windows**：`app.setLoginItemSettings({ openAtLogin, args: ['--hidden'] })`；托盘图标在右下角。
- **macOS**：登录项不支持 `args`，使用 `openAtLogin + openAsHidden`；启动时用 `wasOpenedAtLogin` 判断是否以隐藏模式进入。托盘图标显示在菜单栏（优先使用 template 图，自动适配深浅色）。
- **Linux**：Electron 不支持登录项，`autoLaunch` 能力为 false，设置页不显示该开关。

## 相关 API

- IPC / WebBridge：`startup:getConfig` / `startup:setConfig`（含 `autoLaunch` / `launchHidden` / `minimizeToTray`）。
- Control API：`app:show`（把已运行实例的窗口调到前台）；`quit`（退出应用）。
- IPC：`window:hide`（隐藏窗口）——注意它不是 Control API 命令。
- 登录项注册：`electron/main.cjs` 的 `applyAutoLaunch()`（经 Electron `app.setLoginItemSettings`）。

## 已知说明

- Electron 30 的 `setLoginItemSettings` 在部分 Windows 环境静默失效；若自启未生效，可直接在注册表
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 添加 `SeeleLink` 条目指向
  `"<安装目录>\SeeleLink.exe" --hidden`。
- 开发模式（packaged 外）下自启条目指向 `electron.exe` 不够稳，推荐用打包后的 exe/app。
- macOS 13+ 的登录项可能需要在“系统设置 → 通用 → 登录项”里手动允许；`openAsHidden` 已被 Apple 标记为 deprecated，但仍可用。