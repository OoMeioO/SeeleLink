# 后台模式、系统托盘与开机自启

SeeleLink 支持"窗口关了应用还活着"的后台常驻模式:关闭窗口默认隐藏到系统托盘,所有服务(Control API / WebBridge / Web UI / MCP)继续运行;只有托盘菜单/菜单栏里的"退出"才会真正结束进程。

## 配置项(`~/.seelelink/config.yaml` 的 `settings.startup`)

| 字段 | 默认 | 说明 |
|---|---|---|
| `autoLaunch` | `false` | Windows 开机自启(注册 `HKCU\...\Run` 登录项,启动时带 `--hidden`) |
| `launchHidden` | `true` | 自启时以隐藏模式启动(只进托盘,不显示窗口) |
| `minimizeToTray` | `true` | 点关闭按钮隐藏到托盘而非退出 |

设置界面:Settings → **后台模式 & 开机自启**(三个开关);托盘菜单"显示 SeeleLink"随时把窗口找回来。

## 命令行

- `SeeleLink.exe --hidden` — 隐藏启动(开机自启即用此参数)。
- `--debug-gpu` — 禁用硬件加速(截图黑屏排障用)。

## 相关 API

- Control API:`app:show`(把已运行实例的窗口调到前台,工具类调用它避免重复启动);`window:hide`;`quit`(退出应用)。
- IPC:`startup:getConfig` / `startup:setConfig`(含 `autoLaunch` / `launchHidden` / `minimizeToTray`)。
- 登录项注册:`electron/main.cjs` 的 `applyAutoLaunch()`(经 Electron `app.setLoginItemSettings`)。

## 已知说明

- Electron 30 的 `setLoginItemSettings` 在部分 Windows 环境静默失效;若自启未生效,可直接在注册表
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 添加 `SeeleLink` 条目指向
  `"<安装目录>\SeeleLink.exe" --hidden`。
- 开发模式(packaged 外)下自启条目指向 `electron.exe` 不够稳,推荐用打包后的 exe。