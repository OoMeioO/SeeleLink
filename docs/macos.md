# macOS 支持说明

SeeleLink 已支持 macOS（Apple Silicon + Intel）。本文覆盖安装、权限、构建、已知限制与排障。

## 支持范围

| 项目 | 状态 |
|------|------|
| 架构 | arm64（Apple Silicon）与 x64（Intel），安装包分别产出 |
| 系统版本 | macOS 13 Ventura 及以上（Electron 45 官方支持范围） |
| 窗口 | 原生红绿灯 + 系统菜单栏（`titleBarStyle: hiddenInset`） |
| 终端 | 默认 zsh（`/bin/zsh`），也支持 `/bin/bash` |
| 串口 | `/dev/cu.*` / `/dev/tty.*` |
| SSH / Serial / WebSocket / FTP / Android ADB / IR / 预设 / 日志 | 可用 |
| ADB Bridge | 可用（自动使用系统 `/usr/bin/ssh`） |
| 屏幕截图（应用窗口） | 可用（Electron `capturePage`） |
| 系统级鼠标/键盘自动化 | **未实现**（`features.automation=false`，命令返回明确错误） |
| 自动更新 | 校验 sha256 digest 后下载 `.pkg` 并打开系统安装器（无静默升级） |
| 本地升级（推荐） | `npm run mac:build:upgrade` 出固定签名升级包，`npm run mac:upgrade -- <zip>` 原地替换 `/Applications/SeeleLink.app`，保留 `~/.seelelink` 与钥匙串（升级不丢密码） |
| 代码签名/公证 | 发布工作流已配置 hardened runtime + 公证并要求 secrets；本地升级使用登录钥匙串中的自签固定身份 `SeeleLink Local Signing`（不导出到仓库、不加入信任根） |

## 安装

1. 从 GitHub Releases 下载对应架构的 `SeeleLink-<version>-mac-<arch>.pkg`（或 `.dmg`）。
2. 双击安装；`.pkg` 需要管理员密码，安装到 `/Applications/SeeleLink.app`。
3. 正式 Release 安装包由 CI 使用 Developer ID 签名并公证；本地免签构建首次启动会被 Gatekeeper 拦截：
   - 右键 App → **打开** → “仍要打开”；或
   - `xattr -dr com.apple.quarantine /Applications/SeeleLink.app`
4. 从旧版本升级时，pkg 安装脚本会先结束正在运行的 `SeeleLink.app`。

### 升级（保留已保存密码）

macOS 本地更新不要手工 `rm -rf /Applications/SeeleLink.app` 重装，使用固定签名身份的升级包流程：

```bash
npm run mac:signing:setup       # 每台机器/用户只需一次：在登录钥匙串创建自签代码签名身份
npm run mac:keychain:fix        # 每台机器/用户只需一次：终端交互输入登录钥匙串密码，给 safeStorage 条目加入 req:<DR> 分区
npm run mac:build:upgrade       # 构建 + 固定签名 + 校验 + 打包 release/SeeleLink-*-upgrade.zip
npm run mac:upgrade -- release/SeeleLink-<version>-mac-arm64-upgrade.zip
```

- 固定签名使 designated requirement 稳定为 `identifier "com.seelelink.app" and certificate leaf = H"<证书 SHA-1>"`。注意 macOS 对非 Apple Team ID 签名会用每次构建的 `cdhash` 作为钥匙串 partition；`npm run mac:keychain:fix` 一次性把 `req:<designated requirement>` 加入 `seelelink Safe Storage` 条目的 partition list（不改密钥/密文，需 Owner 在终端输入登录钥匙串密码），之后跨版本升级不再弹窗，`~/.seelelink/config.yaml` 中的 `safe:v1:` 密码/token 不会因升级失效。
- 升级脚本先校验 zip 的 SHA-256 与代码签名，备份旧版到 `~/Library/Application Support/seelelink-backup/`，再同卷原地切换并校验，失败自动回滚；不会改动 `~/.seelelink` 或钥匙串条目。
- 从旧的 ad-hoc 签名版本首次迁移到固定证书时：建议先运行 `npm run mac:keychain:fix`，再启动新版，即不弹窗；若直接启动，会弹一次钥匙串授权，点「始终允许」可解密旧密码，但下次重建仍会再弹（直到运行 `mac:keychain:fix` 或改用 Apple Developer ID Team ID 签名）。若钥匙串条目已丢失或配置来自其它机器/用户，旧密文不可恢复，需要重新输入密码。
- 详细说明与安全取舍见 [RELEASE.md](RELEASE.md#macos-升级式更新固定签名身份不丢密码)。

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
npm ci                      # 按锁文件安装（Node >= 22.12）
npm run electron:install   # 安装/校验 Electron 45.8.2 二进制（checksums.json）
npm run electron:dev        # 开发模式
```

- Node.js >= 22.12.0（CI 使用 Node 24）。
- `npm ci` 后的 `postinstall`（`scripts/fix-node-pty-permissions.cjs`）只校验 node-pty 不需要旧补丁，并为 `node_modules/node-pty/prebuilds/darwin-<arch>/spawn-helper` 补可执行位，不再改写依赖源码。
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
- 已配置 `hardenedRuntime`、`entitlements` / `entitlementsInherit` 与 `notarize`（`build/entitlements.mac.plist`、`build/entitlements.mac.inherit.plist`）；正式发布由 CI 注入 `CSC_LINK` / `CSC_KEY_PASSWORD` 与 Apple 公证凭据，缺失时 Release 工作流会失败。本地免签冒烟可加 `-c.mac.identity=null`。

## 已知限制

1. **桌面自动化**：`DarwinControl.cjs` 是有限实现。截图可用；鼠标/键盘依赖可选的 `cliclick`（`brew install cliclick`）+ 辅助功能权限，但能力位仍为 `automation:false`，主进程会拒绝 `control:mouse:*` / `control:keyboard:*`（**设计如此**）。MCP 键盘工具（`control_keyboard_*`）共用同一个能力门禁，不会绕过 Control API 的拒绝。需要完整自动化时再实现 CGEvent 并打开能力位。
2. **自动更新**：应用内「设置 → 关于与更新 → 软件更新」已改为 OTA 清单流程：读取 `update-manifest.json`（默认 Gitee raw main，可配置自定义更新源）→ 下载 zip → 校验 SHA-256 与固定代码签名 → 原子替换 `/Applications/SeeleLink.app`（失败回滚并保留旧版备份）→ 自动重启；全程保留 `~/.seelelink` 与钥匙串（见 `docs/RELEASE.md`「应用内 OTA 升级」）。命令行 `npm run mac:upgrade -- <zip>` 仍可用于离线/手工升级。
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
