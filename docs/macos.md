# macOS 支持说明

SeeleLink 已支持 macOS（Apple Silicon + Intel）。本文覆盖安装、权限、构建、已知限制与排障。

## 支持范围

| 项目 | 状态 |
|------|------|
| 架构 | arm64（Apple Silicon）与 x64（Intel），安装包分别产出 |
| 系统版本 | macOS 11+（Electron 30 要求 10.15+；建议 12+） |
| 窗口 | 原生红绿灯 + 系统菜单栏（`titleBarStyle: hiddenInset`） |
| 终端 | 默认 zsh（`/bin/zsh`），也支持 `/bin/bash` |
| 串口 | `/dev/cu.*` / `/dev/tty.*` |
| SSH / Serial / WebSocket / FTP / Android ADB / IR / 预设 / 日志 | 可用 |
| ADB Bridge | 可用（自动使用系统 `/usr/bin/ssh`） |
| 屏幕截图（应用窗口） | 可用（Electron `capturePage`） |
| 系统级鼠标/键盘自动化 | **未实现**（`features.automation=false`，命令返回明确错误） |
| 自动更新 | 下载 `.pkg` 后打开系统安装器（无静默升级） |
| 代码签名/公证 | **未配置**（免签） |

## 安装

1. 从 GitHub Releases 下载对应架构的 `SeeleLink-<version>-mac-<arch>.pkg`（或 `.dmg`）。
2. 双击安装；`.pkg` 需要管理员密码，安装到 `/Applications/SeeleLink.app`。
3. 免签包首次启动会被 Gatekeeper 拦截：
   - 右键 App → **打开** → “仍要打开”；或
   - `xattr -dr com.apple.quarantine /Applications/SeeleLink.app`
4. 从旧版本升级时，pkg 安装脚本会先结束正在运行的 `SeeleLink.app`。

## 权限

| 功能 | 需要的权限 | 位置 |
|------|-----------|------|
| 屏幕截图 / 截取窗口 | 屏幕录制 | 系统设置 → 隐私与安全性 → 屏幕录制 |
| 鼠标/键盘自动化（当前未启用） | 辅助功能 | 系统设置 → 隐私与安全性 → 辅助功能 |
| AppleScript / System Events | 自动化（Apple Events） | 首次调用时弹窗授权 |
| 局域网发现 / WebBridge / Web UI | 本地网络 | 系统设置 → 隐私与安全性 → 本地网络 |

> 修改权限后需要重启 SeeleLink 才生效。

## 开发环境

```bash
xcode-select --install      # Xcode Command Line Tools
npm install                 # 会执行 patch-node-pty（补 spawn-helper 可执行位）
npm run electron:dev        # 开发模式
```

- Node.js >= 18（CI 使用 20）。
- `npm install` 后 `scripts/patch-node-pty.cjs` 会 chmod `node_modules/node-pty/prebuilds/darwin-*/spawn-helper`。
- 若 `node-pty` 报 `posix_spawnp failed`，重新执行 `npm run postinstall`。

## 构建安装包

```bash
npm run dist:mac
# 或
npx electron-builder --mac pkg dmg
```

产物（`release/`）：

```
SeeleLink-<version>-mac-arm64.pkg
SeeleLink-<version>-mac-x64.pkg
SeeleLink-<version>-mac-arm64.dmg
SeeleLink-<version>-mac-x64.dmg
```

说明：

- `package.json` 已配置 `arch: ["arm64","x64"]`；在 Apple Silicon 上交叉出 x64 包时，`node-pty` / `@serialport/bindings-cpp` 的 darwin-x64 prebuild 会一并打包。
- `npmRebuild:false`，不会在打包时重编译原生模块；如果 `node_modules` 只安装了单架构依赖，请先在目标架构上 `npm ci`。
- 当前免签（`mac.identity: null`）。拿到 Apple Developer ID 后可配置 `CSC_LINK` / `CSC_KEY_PASSWORD`、`mac.notarize` 与 hardened runtime。

## 已知限制

1. **桌面自动化**：`DarwinControl.cjs` 是有限实现。截图可用；鼠标/键盘依赖可选的 `cliclick`（`brew install cliclick`）+ 辅助功能权限，但能力位仍为 `automation:false`，主进程会拒绝 `control:mouse:*` / `control:keyboard:*`（**设计如此**）。MCP 键盘工具（`control_keyboard_*`）共用同一个能力门禁，不会绕过 Control API 的拒绝。需要完整自动化时再实现 CGEvent 并打开能力位。
2. **自动更新**：无签名，不能 Squirrel 静默替换；应用检查 GitHub Release 后下载 `.pkg` 并打开系统安装器，需要用户确认 + 管理员密码。
3. **登录项隐藏启动**：macOS 登录项不支持 `--hidden` 参数；应用用 `wasOpenedAtLogin + launchHidden` 判断是否隐藏启动。macOS 13+ 可能需要在“系统设置 → 通用 → 登录项”允许。
4. **ADB Bridge**：需要系统 SSH 客户端（macOS 自带 `/usr/bin/ssh`）。若 PATH 异常，应用会回退到 `/usr/local/bin/ssh`、`/opt/homebrew/bin/ssh`、`which ssh`。
5. **IR 小板**：macOS 的 `SerialPort.list()` 可能不提供 `pnpId`/`manufacturer`；应用会额外匹配 `friendlyName`、`serialNumber` 和 `/dev/cu.usb*` 路径。
6. **Linux 桌面自动化**同样未实现；macOS/Linux 的 `control:mouse/keyboard` 均返回“未实现”。

## 排障

| 现象 | 处理 |
|------|------|
| 打开 App 提示“无法验证开发者” | 右键 → 打开；或 `xattr -dr com.apple.quarantine /Applications/SeeleLink.app` |
| 截图全黑/失败 | 系统设置 → 隐私与安全性 → 屏幕录制，勾选 SeeleLink；重启应用 |
| 串口打不开（Resource busy） | 关闭占用 `/dev/cu.*` 的其它程序；重新插拔 USB |
| 串口打不开（Permission denied） | 检查设备权限；确认驱动已安装（CH340/PL2303/FTDI 等） |
| 找不到 adb | 安装 Android platform-tools 或 Android Studio；确认 `which adb`；也可设置 `ANDROID_HOME` |
| ADB Bridge 提示找不到 ssh | 确认 `/usr/bin/ssh` 存在；或在终端执行 `which ssh` |
| 终端不是 zsh | 应用优先使用 `/bin/zsh`，不存在时回退 `/bin/bash` |
| 更新检查失败 | 确认能访问 GitHub API；国内网络可配置系统代理（应用走 Electron `net.fetch`，自动使用系统代理） |

## 相关文档

- [RELEASE.md](RELEASE.md)：打包、发布、更新、签名
- [DEVELOPMENT.md](DEVELOPMENT.md)：开发环境与调试
- [features-extended.md](features-extended.md)：ADB Bridge / FTP / 串口预设