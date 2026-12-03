# 发布与更新

## 产物

| 平台 | 安装包 | 说明 |
|---|---|---|
| Windows | `SeeleLink-Setup-<version>.exe` | NSIS，当前用户安装（`%LOCALAPPDATA%\Programs\SeeleLink`），自动创建桌面 + 开始菜单快捷方式 |
| macOS | `SeeleLink-<version>-mac-arm64.pkg` | Apple Silicon，安装到 `/Applications/SeeleLink.app` |
| macOS | `SeeleLink-<version>-mac-x64.pkg` | Intel Mac，安装到 `/Applications/SeeleLink.app` |
| macOS | `SeeleLink-<version>-mac-<arch>.dmg` | 可选的手动分发格式 |

配套清单：Windows 的 `latest.yml` 由 electron-builder 生成并随 Release 上传。

## 图标

- 原始素材：`build/icon-source.png`（1024×1024 方图）。
- 打包图标：`build/icon.png`，由脚本裁成 macOS 规范（824px 主体 + 圆角 + 透明留白）：

  ```bash
  ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
    scripts/make-icon.cjs build/icon-source.png build/icon.png
  ```

- electron-builder 自动生成 `.icns` / `.ico`；换图只需替换 `build/icon-source.png` 后重跑上面的命令。
- 托盘图标：`assets/trayTemplate.png` + `@2x`（macOS 模板图，黑色 + 透明）。

## 版本与发布

1. 改版本号（不创建本地 commit/tag）：

   ```bash
   npm version patch --no-git-tag-version
   ```

2. 本地验证：

   ```bash
   npm run check:public
   npm run build
   ```

3. 推送公开仓库（GitHub 是 Gitee 的脱敏单提交镜像）：

   ```bash
   node scripts/publish-github.cjs              # 预演：扫描 + 统计，不推送
   node scripts/publish-github.cjs --check      # 对比当前工作树与 GitHub main 的差异
   node scripts/publish-github.cjs --push       # 推送单条提交到 GitHub main
   ```

   - **顺序必须是：先提交并 push 到 Gitee `main`，再 publish GitHub**。
   - `--push` 默认要求工作树干净、且本地 `HEAD` 与 Gitee `origin/main` 一致；否则拒绝（`--allow-dirty` / `--allow-unpushed` 可显式覆盖）。
   - 脚本只导出 **git 已跟踪** 的文件；新增文件请先在本地 `git add`。
   - 推送使用 force-push 覆盖 GitHub `main`，不会携带 Gitee 历史。
   - 需要本地已有 GitHub 凭据（`gh auth login` 或 credential helper）。

4. **GitHub Actions 当前是禁用状态**（工作流在 `.github/workflows-disabled/`）。
   因此 `--tag` 不会自动构建/发布安装包；需要自动发布时，先把 `ci.yml` / `release.yml`
   移回 `.github/workflows/` 再打 tag。手动出包见下一节。

## 本地出包

macOS（Apple Silicon 或 Intel）：

```bash
# electron-builder 的 nsis / winCodeSign 等工具走国内镜像
export ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/

# 出 arm64 + x64 的 pkg + dmg（package.json 已配置双架构）
npx electron-builder --mac pkg dmg -c.electronDist=node_modules/electron/dist
```

> `node-pty` 与 `@serialport/bindings-cpp` 的 darwin-arm64 / darwin-x64 prebuild 都已随
> `node_modules` 提供；`npmRebuild:false` 不会重新编译。若你删过 `node_modules` 或只安装了
> 单架构依赖，先在目标架构上 `npm ci` 再打包。

Windows exe（在 macOS 上交叉构建）：

```bash
# 1. 从镜像下载 Windows 版 Electron（103MB）
curl -L -o /tmp/electron-win.zip \
  https://npmmirror.com/mirrors/electron/30.5.1/electron-v30.5.1-win32-x64.zip
mkdir -p /tmp/electron-win && unzip -q /tmp/electron-win.zip -d /tmp/electron-win

# 2. 构建（electron-builder 26 已不再用 wine 改 exe 资源）
npx electron-builder --win nsis --x64 -c.electronDist=/tmp/electron-win
```

> Apple Silicon 上 NSIS 的 `makensis` 仍是 Intel 二进制，需要 Rosetta：
> `sudo softwareupdate --install-rosetta --agree-to-license`。
> 没有 Rosetta 时，改在 Windows 机器或 CI 上构建。

GitHub Actions 工作流目前放在 `.github/workflows-disabled/`（未启用）。
需要启用时移回 `.github/workflows/` 即可。

## 更新机制

- **Windows**：`electron-updater` 读取 Release 里的 `latest.yml`，后台下载 NSIS
  安装包，用户点「安装并重启」后静默覆盖原安装目录。无代码签名时首次安装会有
  SmartScreen 提示，更新过程不受影响。
- **macOS**：无 Apple Developer ID，系统不允许 Squirrel 静默替换应用。因此应用
  通过 GitHub Releases API 检查版本，下载 `.pkg` 后打开系统安装器；安装器会把
  `/Applications/SeeleLink.app` 替换为新版本，Dock/启动台图标自动指向新版本。
  安装时需要管理员密码。
- **Linux**：仅检查版本并提供 Release 页链接。

自动检查：应用启动 15 秒后一次，之后每 6 小时一次；可在 Settings → 软件更新里
关闭。检查与下载都走公开仓库，匿名访问，无需内置 token。

以后若要换更新源（自建静态服务器 / 对象存储）：

- Windows：设置环境变量 `SEELELINK_UPDATE_BASE` 指向含 `latest.yml` 的目录。
- 仓库地址：设置 `SEELELINK_GITHUB_REPO=owner/repo`。

## macOS 免签与 Gatekeeper

当前 macOS 产物是**免签**的，从浏览器/Release 下载后会被 Gatekeeper 标记为“未识别开发者”：

- 右键 App → **打开**，或在“系统设置 → 隐私与安全性”里点“仍要打开”。
- 命令行清除隔离属性：

  ```bash
  xattr -dr com.apple.quarantine /Applications/SeeleLink.app
  ```

- `.pkg` 安装需要管理员密码；安装脚本会先结束正在运行的旧版本。
- 首次使用截图/自动化时，按提示授予“屏幕录制”“辅助功能”“自动化/Apple Events”权限；
  详细步骤见 [macos.md](macos.md)。

## 签名（可选）

当前配置为免签（`mac.identity: null`）。拿到证书后：

- macOS：配置 `CSC_LINK` / `CSC_KEY_PASSWORD`，移除 `mac.identity: null`，
  并在 `mac.target` 中加回 `zip`（electron-updater 的 mac 静默升级需要 zip），
  即可启用 Squirrel 自动替换。启用签名后建议同时配置 `mac.notarize` 和 hardened runtime/entitlements。
- Windows：配置 `CSC_LINK` / `CSC_KEY_PASSWORD`，消除 SmartScreen 提示。
