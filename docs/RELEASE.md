# 发布与更新

## 产物

| 平台 | 安装包 | 说明 |
|---|---|---|
| Windows | `SeeleLink-Setup-<version>.exe` | NSIS，当前用户安装（`%LOCALAPPDATA%\Programs\SeeleLink`），自动创建桌面 + 开始菜单快捷方式 |
| macOS | `SeeleLink-<version>-mac-arm64.pkg` | Apple Silicon，安装到 `/Applications/SeeleLink.app` |
| macOS | `SeeleLink-<version>-mac-x64.pkg` | Intel Mac，安装到 `/Applications/SeeleLink.app` |
| macOS | `SeeleLink-<version>-mac-<arch>.dmg` | 可选的手动分发格式 |
| Linux | `SeeleLink-<version>-<arch>.AppImage` | Linux 分发（未签名） |

配套清单：Windows 的 `latest.yml` 由 electron-builder 生成并随 Release 上传；每个平台构建后生成 `SHA256SUMS.txt`；Release 同时上传 `SeeleLink-<tag>-sbom.cdx.json`（CycloneDX 1.5 SBOM）。应用内 OTA 的 Gitee 仓库根另有 `update-manifest.json` + `SHA256SUMS`（清单与校验，不含包体，见下文「应用内 OTA 升级」）。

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

2. 本地验证（Node >= 22.12，见 [SUPPLY_CHAIN.md](SUPPLY_CHAIN.md)）：

   ```bash
   npm ci
   npm run check:deps
   npm run audit
   npm run check:public
   npm run build
   npm run test:unit
   npm run test:agent
   npm run test:offline
   npm run electron:install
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

4. **GitHub Actions 已暂时禁用**（按 Owner 决定暂不跑 CI；`.github/workflows/ci.yml`、`release.yml` 已移至 `.github/workflows-disabled/`，内容保留且 Actions 仍固定到 commit SHA，恢复时移回 `.github/workflows/`）：
   - 以下为禁用工作流定义中的门禁内容。推送到 `main` / PR：运行 `verify`（依赖门禁、生产审计、脱敏扫描、类型检查、构建、单测、离线回环、SBOM）、`agent-tests`（Python Device Agent unittest）与 macOS `electron-e2e`（缓存并安装校验 Electron 45.8.2 二进制、Electron 内嵌 Node 单测、updater digest 测试、Electron E2E）。
   - 打 `v*` tag：先跑同样的 `verify`（含 `npm run test:agent`），再在 Windows/macOS/Linux runner 上构建，并执行 macOS `electron-e2e` 发布门禁；**发布任务要求签名/公证 secrets 齐全且依赖 `electron-e2e`，缺失会失败**，不再产出免签 Release。

### 发布所需 Secrets

| Secret | 用途 |
|---|---|
| `MAC_CSC_LINK`（或 `CSC_LINK`） | macOS Developer ID Application 证书（base64 p12 或路径） |
| `MAC_CSC_KEY_PASSWORD`（或 `CSC_KEY_PASSWORD`） | 证书密码 |
| `APPLE_API_KEY` / `APPLE_API_KEY_ID` / `APPLE_API_ISSUER` | App Store Connect API Key 公证（推荐） |
| 或 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` | Apple ID 公证 |
| `WIN_CSC_LINK`（或 `CSC_LINK`） | Windows 代码签名证书 |
| `WIN_CSC_KEY_PASSWORD`（或 `CSC_KEY_PASSWORD`） | 证书密码 |

`package.json` 已配置 `hardenedRuntime: true`、`gatekeeperAssess: false`、`entitlements`/`entitlementsInherit`（`build/entitlements.mac.plist`、`build/entitlements.mac.inherit.plist`）与 `notarize: true`，并移除了 `mac.identity: null`。

## 本地出包

macOS（Apple Silicon 或 Intel）：

```bash
# 先确保 Electron 二进制已安装（Electron 45 不再有 npm postinstall 下载脚本）
npm run electron:install

# 若网络无法访问 GitHub Releases，可用经审计镜像；下载仍会用包内 checksums.json 校验 sha256
# export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/

# 出 arm64 + x64 的 pkg + dmg（package.json 已配置双架构）
npx electron-builder --mac pkg dmg -c.electronDist=node_modules/electron/dist
```

> `node-pty` 与 `@serialport/bindings-cpp` 的 darwin-arm64 / darwin-x64 prebuild 已随
> `node_modules` 提供；`npmRebuild:false` 不会重新编译。若你删过 `node_modules` 或只安装了
> 单架构依赖，先在目标架构上 `npm ci` 再打包。

Windows exe（在 macOS 上交叉构建）：

```bash
# 1. 下载 Windows 版 Electron（45.8.2）
curl -L -o /tmp/electron-win.zip \
  https://github.com/electron/electron/releases/download/v45.8.2/electron-v45.8.2-win32-x64.zip
mkdir -p /tmp/electron-win && unzip -q /tmp/electron-win.zip -d /tmp/electron-win

# 2. 构建（electron-builder 26 已不再用 wine 改 exe 资源）
npx electron-builder --win nsis --x64 -c.electronDist=/tmp/electron-win
```

> Apple Silicon 上 NSIS 的 `makensis` 仍是 Intel 二进制，需要 Rosetta：
> `sudo softwareupdate --install-rosetta --agree-to-license`。
> 没有 Rosetta 时，改在 Windows 机器或 CI 上构建。

本地免签打包仅用于开发冒烟，可在命令行临时加 `-c.mac.identity=null`；正式发布必须走签名/公证工作流。

## macOS 升级式更新（固定签名身份，不丢密码）

### 为什么以前每次更新都要重输密码

- 连接密码、WebBridge token、deviceToken 都用 Electron `safeStorage` 加密为 `safe:v1:` 存入 `~/.seelelink/config.yaml`；macOS 上密钥保存在登录钥匙串条目 `seelelink Safe Storage`（account `seelelink Key`）。
- 此前本地构建用 ad-hoc 签名（`codesign --sign -`），designated requirement 是 `cdhash H"..."`，每次重新编译 cdhash 都会变，钥匙串认为是不受信任的新应用：轻则弹授权框，重则解密失败/被标记 `passwordUnavailable`，表现为每次更新都要重新输入密码。
- 现在本地构建固定使用同一个代码签名身份（自签证书 `SeeleLink Local Signing`），designated requirement 稳定为：

  ```
  identifier "com.seelelink.app" and certificate leaf = H"<证书 SHA-1>"
  ```

- **macOS 额外关键点（实测）**：钥匙串条目的 partition list 对非 Apple 签发的 Team ID 签名会回退为 `cdhash:<每次构建的哈希>`（自签证书没有 Team ID，即使把自签证书设为受信任也一样），所以仅固定签名身份仍会在每次重建时弹一次钥匙串授权。macOS 的 partition list 支持 `req:<code requirement>` 条目；因此需要**一次性**把上述稳定 designated requirement 以 `req:` 形式加入 `seelelink Safe Storage` 条目的 partition list（`npm run mac:keychain:fix`）。之后同一证书签名的所有升级都满足该 requirement，不再弹窗，`safe:v1:` 密文继续可用。

### 一次性准备（每台机器/每个用户一次）

```bash
npm run mac:signing:setup
npm run mac:keychain:fix   # 在交互式 Terminal 运行：macOS 会提示输入登录钥匙串密码
```

- 在登录钥匙串创建自签代码签名证书 `SeeleLink Local Signing`（10 年有效），私钥 ACL 仅允许 Apple 的 `/usr/bin/codesign` 使用（不使用 `-A`，不添加系统/用户信任根，不导出私钥或证书到仓库）。
- `mac:keychain:fix` 只修改现有 `seelelink Safe Storage` 条目的 partition list（设为 `apple-tool:,apple:,req:<designated requirement>`），**不改动条目里的密钥/密文**；`security` 会直接向 Owner 询问登录钥匙串密码，脚本不读取、不打印、不保存该密码。必须在交互式终端由 Owner 运行；自动化/非 TTY 环境会拒绝执行。
- 如果暂时不运行 `mac:keychain:fix`：每次构建后首次启动仍会弹一次钥匙串授权（点「始终允许」只授权当次构建的 cdhash，下次重建还会再弹）；已保存密码在条目存在时可解密，但会重复弹窗。也可以改用 Apple Developer ID（带 Team ID）签名来获得原生稳定的 `teamid:` partition。
- 脚本幂等；重复运行会输出已有身份的 SHA-1/SHA-256。证书/私钥只存在钥匙串中，**绝不写入仓库**（`.gitignore` 也已忽略 `*.pem` / `*.p12` 等）。
- 可用 `SEELELINK_SIGNING_CN` / `SEELELINK_SIGNING_KEYCHAIN` 覆盖身份名与钥匙串路径。
- 安全取舍：本地自签身份 + `req:` partition 只用于本机受控升级，不改变正式发布链路；CI 正式 Release 仍要求 Developer ID 证书 + hardened runtime + Apple 公证。本地自签构建不启用 hardened runtime（自签证书没有 TeamIdentifier，开启后 Electron Framework 会被库校验拒绝），也不做公证。`req:` partition 信任持有该本地证书私钥签出的 `com.seelelink.app` 二进制；私钥保存在登录钥匙串中（受登录密码保护），但同一 macOS 用户下的本地进程可调用 `codesign` 使用该身份——威胁模型与"本机同一用户"一致；需要更强隔离时应改用 Apple Developer ID Team ID 签名。

### 构建升级包

```bash
npm run mac:build:upgrade
# 或指定架构/输出目录
scripts/macos-build-upgrade.sh --arch arm64 --out-dir release
```

流程：`npm run build` → `electron-builder --dir` 生成 `.app` → `scripts/macos-sign-app.cjs` 用固定身份自内向外重签并校验 → 打包 `ditto` zip。产物：

```
release/SeeleLink-<version>-mac-<arch>-upgrade.zip
release/SeeleLink-<version>-mac-<arch>-upgrade.zip.sha256
release/SeeleLink-<version>-mac-<arch>-upgrade.zip.meta.json   # 版本、commit、asar SHA-256、签名身份、designated requirement
```

### 原地升级（替代手工删掉整包重装）

```bash
npm run mac:upgrade -- release/SeeleLink-<version>-mac-<arch>-upgrade.zip
# 等价：scripts/macos-upgrade.sh release/SeeleLink-<version>-mac-<arch>-upgrade.zip
```

脚本会：

1. 校验 zip 的 `.sha256`（或 `--sha256 <hex>`）；拒绝无校验包的输入。
2. 校验新包 `codesign --verify --deep --strict`、bundle id `com.seelelink.app`，并拒绝 ad-hoc 包。
3. 比较新旧 designated requirement：相同则直接升级；旧版是 ad-hoc、新版是固定证书时允许一次性迁移并提示；其它身份变化默认拒绝（可显式 `--allow-identity-change`）。
4. 优雅退出正在运行的 SeeleLink，把旧版完整备份到 `~/Library/Application Support/seelelink-backup/SeeleLink-<old-version>-<asar8>-<timestamp>.app`。
5. 在 `/Applications` 同卷暂存并 `rename` 原地切换 `/Applications/SeeleLink.app`，切换后再次校验签名与 asar SHA-256，失败自动回滚。
6. 全程不碰 `~/.seelelink` 和钥匙串条目；记录并报告升级前后 config.yaml 哈希与 `seelelink Safe Storage` 条目是否存在。
7. 默认重新启动新版；`--no-launch` 可只升级不启动。`--app <path>` 可指定其它安装路径（测试用）。

常用选项：`--app`、`--backup-dir`、`--sha256`、`--keychain-service`、`--allow-identity-change`、`--no-launch`、`--summary-file <json>`。

回滚：`rm -rf /Applications/SeeleLink.app && ditto "<backup>" /Applications/SeeleLink.app`（脚本输出的 `backup=` 路径）。

### 从旧 ad-hoc 安装首次迁移 / 旧密文处理

- **首次迁移**：当前 `/Applications/SeeleLink.app` 是 ad-hoc 签名；升级到固定证书签名后，**第一次启动**会弹一次钥匙串授权（`SeeleLink 想要使用钥匙串中的机密信息 "seelelink Safe Storage"`），点「始终允许」即可。之后同一证书签名的所有升级都不再弹窗，已保存密码继续可用。
- 更推荐：升级后、首次启动前先运行一次 `npm run mac:keychain:fix`（Owner 在交互式 Terminal 输入登录钥匙串密码），把 `req:<designated requirement>` 加入 partition list；这样新版本首次启动也不会弹窗，后续升级同样不弹。
- **旧 `safe:v1:` 密文**：只要本机登录钥匙串条目 `seelelink Safe Storage` 还在，授权一次后旧密文仍可解密（密钥未变，只是 ACL 增加新应用的 designated requirement）。如果钥匙串条目被删除，或 `config.yaml` 来自其它机器/用户，则旧密文不可恢复，只能重新输入密码（应用会标记 `passwordUnavailable` 并提示重新输入）。旧 Windows 的 legacy machine-AES 密文换机后同样不可恢复。
- **升级后新保存的密码**：使用固定证书签名后写入的 `safe:v1:` 密文，后续用同一证书升级均可继续解密，不会再要求重输。

### 应用内 OTA 升级（点「立即升级」自动完成）

macOS 桌面版的应用内「设置 → 关于与更新 → 软件更新」现在直接走 OTA 流程：点「检查更新」→ 显示当前版本、最新版本、更新说明、安装包大小与签名信息 → 点「立即升级」后自动下载、校验 SHA-256 与固定代码签名、解压到 `/Applications` 同卷暂存目录、原子替换 `SeeleLink.app`（保留旧版备份，失败自动回滚）、自动重启到新版本。全程不修改 `~/.seelelink` 与钥匙串条目，密码/Token 继续可解密。

- **最终分发方案（Owner 拍板 2026-12-25）**：
  - **Gitee 只放清单与校验**：仓库根 `update-manifest.json` + `SHA256SUMS`（随 `main` 更新，Gitee raw 可直接读取），不占 Release 附件配额；Gitee Release 不传包体/分卷，也不再需要 `GITEE_TOKEN` 上传。
  - **包体全部走 106 主源 + 177 镜像**：manifest 中资产 `urls` 只指向 `http://10.18.224.106:8088` 与 `http://10.18.224.177:8088`；两台主机各保留最近 **3 个版本**（当前版 + 前 2 版），更旧的包/分卷自动清理。
  - **预留三平台**：`assets` 按平台键组织，预留 `darwin-arm64`、`linux-x64`、`win32-x64`（mac 本机构建、Linux 在 106 构建、Windows 由 Bronya 侧局域网构建后外部交付），同一版本号一套；未产出的平台写入占位/外部交付说明，更新器只选择当前平台键并忽略其它平台。
- **更新清单**：`update-manifest.json`（JSON）包含：
  ```json
  {
    "schema": 1,
    "app": "SeeleLink",
    "version": "0.1.1",
    "notes": "更新说明",
    "publishedAt": "2026-12-25T00:00:00.000Z",
    "signing": {
      "bundleId": "com.seelelink.app",
      "identityName": "SeeleLink Local Signing",
      "authority": "SeeleLink Local Signing",
      "certificateSha1": "1a6a9395183e9b97c3f86b07b73fd3a0b730ee2e",
      "designatedRequirement": "identifier \"com.seelelink.app\" and certificate leaf = H\"1a6a9395183e9b97c3f86b07b73fd3a0b730ee2e\""
    },
    "url": "http://10.18.224.106:8088/SeeleLink-0.1.1-mac-arm64-upgrade.zip",
    "urls": [
      "http://10.18.224.106:8088/SeeleLink-0.1.1-mac-arm64-upgrade.zip",
      "http://10.18.224.177:8088/SeeleLink-0.1.1-mac-arm64-upgrade.zip"
    ],
    "sha256": "<zip sha256>",
    "size": 123456,
    "asarSha256": "<app.asar sha256>",
    "assets": {
      "darwin-arm64": {
        "name": "SeeleLink-0.1.1-mac-arm64-upgrade.zip",
        "url": "http://10.18.224.106:8088/SeeleLink-0.1.1-mac-arm64-upgrade.zip",
        "urls": ["http://10.18.224.106:8088/...", "http://10.18.224.177:8088/..."],
        "sha256": "<zip sha256>",
        "size": 123456,
        "asarSha256": "<app.asar sha256>",
        "parts": [
          { "name": "...zip.part1", "size": 95000000, "sha256": "...", "url": "http://10.18.224.106:8088/...", "urls": ["http://10.18.224.106:8088/...", "http://10.18.224.177:8088/..."] }
        ]
      },
      "linux-x64": { "status": "placeholder", "delivery": "external", "note": "Linux x64 安装包预留：..." },
      "win32-x64": { "status": "placeholder", "delivery": "external", "note": "Windows x64 安装包预留：..." }
    }
  }
  ```
  `assets` 按 `platform-arch` 选择当前平台（`darwin-arm64` / `linux-x64` / `win32-x64`）；有 `assets` 但缺少当前平台键时会直接报错（不会回退到其它平台的顶层资产）；占位条目在非当前平台被忽略，当前平台命中占位时给出中文提示。顶层 `url`/`sha256` 仅作旧清单兼容。`npm run mac:build:upgrade` 会在输出目录生成中间清单，正式发布清单由 `publish:ota` 生成。
- **更新源（多源 + 多镜像 + 分卷）**：默认按顺序尝试：
  1. `http://10.18.224.106:8088/update-manifest.json`（106 内网只读静态服务，主源）
  2. `http://10.18.224.177:8088/update-manifest.json`（177 内网镜像）
  3. `https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json`（Gitee raw 公网清单回退；Gitee 只提供清单与 `SHA256SUMS`）
  4. `https://github.com/OoMeioO/SeeleLink/releases/latest/download/update-manifest.json`（GitHub Release 可选末位兜底）

  内网地址连接超时 3 秒、公网 15 秒；清单超时/HTTP 错误/校验失败会自动切到下一个源，全部失败时给出中文错误并列出每个源的失败原因。也可在设置页「更新源」填入自定义 URL（https，或本机回环/内网静态目录 http），或开发/受控环境用 `SEELELINK_UPDATE_MANIFEST_URL`（可用逗号分隔多个源）+ `SEELELINK_ALLOW_UPDATE_OVERRIDE=1` 覆盖。
- **多镜像与分卷清单字段**：每个 `assets["<platform>-<arch>"]` 支持 `url`（主地址）+ `urls`（按顺序尝试的镜像数组，仅 106/177）；若提供 `parts` 数组，则每卷含 `name`/`size`/`sha256`/`url`/`urls`，updater 逐卷下载（每卷内逐个镜像尝试，超时/404/大小或 SHA-256 不符自动切下一个）、校验后按序合并，再校验整包 `size` 与 `sha256`，任一步失败都会清理临时文件并给出中文错误。与 manifest 同源的镜像会被优先尝试（从 Gitee 清单进入时仍按 106→177 顺序）。分卷 `size` 之和必须等于整包 `size`，否则清单校验直接拒绝。分卷为兼容保留（106/177 不需要分卷，整包直传；其它回退场景可用）。
- **安全校验**：清单的 `signing` 必须匹配内置固定签名身份（bundle id + 证书 SHA-1 + authority + DR）；下载后校验大小与 SHA-256；解压后校验 `codesign --verify --deep --strict`、Identifier、非 ad-hoc、Authority、DR、Info.plist 版本与清单一致、可选 app.asar SHA-256 一致；版本低于当前版本直接拒绝降级。任一失败都会给出中文错误提示并保留旧版。`SHA256SUMS` 用于发布/运维校验（`sha256sum -c` / `shasum -a 256 -c`），安全校验仍以 manifest 内 SHA-256、固定签名与 DR、asar 哈希为准。
- **106/177 保留策略（最近 3 版）**：每台主机只保留最近 3 个版本（当前版 + 前 2 版）的包体/分卷；清单始终只指向最新版；清理时绝不删除当前清单引用的资产，也不动 `update-manifest.json`、`SHA256SUMS` 与服务脚本。`publish:ota` 同步后自动清理（可用 `--keep-versions <n>` 调整，`--no-prune` 关闭）；单独清理命令：
  ```bash
  # 按仓库根当前清单清理 106/177 旧版本（保留最近 3 版 + 清单引用资产；可加 --dry-run 先预览）
  npm run publish:ota -- --prune-only --keep-versions 3
  # 手动查看/清理（示例：仅删除非当前清单引用的旧版本文件前先核对）
  ssh amax-106 'ls -1 ~/seelelink-ota'
  ```
- **发布一次更新（一键脚本）**：

  ```bash
  # 1) 构建固定签名升级包（release/*-upgrade.zip + .sha256 + .meta.json）
  npm run mac:build:upgrade -- --notes "更新说明"
  # 2) 生成清单/分卷/SHA256SUMS → 同步 106/177（原子替换：资产 → 清单 → SHA256SUMS）→ 清理超过 3 版的旧资产
  npm run publish:ota -- --notes "更新说明"
  # 3) 提交并 push 到 Gitee main，更新 Gitee raw 的 update-manifest.json + SHA256SUMS（无需 GITEE_TOKEN）
  git add update-manifest.json SHA256SUMS && git commit -m "release: update OTA manifest + SHA256SUMS" && git push origin main
  ```

  多平台发布（同一版本号一套，预留三平台）：
  ```bash
  # 可一次传多个平台包（meta 默认 <zip>.meta.json）；未产出的平台自动写占位/外部交付说明
  npm run publish:ota -- --package darwin-arm64=release/SeeleLink-0.1.1-mac-arm64-upgrade.zip \
                        --package linux-x64=release/SeeleLink-0.1.1-linux-x64-upgrade.zip
  # 也可用 --platform 过滤/指定平台键，例如单包覆盖：--zip <zip> --platform linux-x64
  ```

  `scripts/publish-ota.cjs` 不再包含 Gitee Release 上传逻辑、不读取 `GITEE_TOKEN`；默认同步主机 `amax-106,dev-177`、远端目录 `~/seelelink-ota`（普通账号 HOME 下），更新仓库根 `update-manifest.json` 与 `SHA256SUMS`。当前仓库根目录的 `update-manifest.json` + `SHA256SUMS` 为 v0.1.1 三平台预留清单与校验。
- **106/177 自建只读静态服务**：普通账号在 `~/seelelink-ota/` 放 `update-manifest.json`、`SHA256SUMS`、升级 zip 与分卷；`scripts/ota-static-server.py`（Python 3.6+，GET/HEAD、禁用目录列表、无鉴权/无上传）监听 `0.0.0.0:8088`。启动命令：

  ```bash
  cd ~/seelelink-ota && setsid nohup /usr/bin/python3 ota-static-server.py 8088 >> server.log 2>&1 < /dev/null &
  # 或 scripts/ota-static-server-start.sh（幂等；已加入 crontab @reboot + */5 看护）
  ```

  访问地址：`http://10.18.224.106:8088/update-manifest.json`、`http://10.18.224.177:8088/update-manifest.json`。
- **验证**：单测 `tests/unit/updatePolicy.test.ts`（默认源顺序 106→177→Gitee、三平台 assets 选择/占位/缺平台拒绝）、`tests/unit/otaSource.test.ts`（多源/镜像/分卷回退）、`tests/unit/publishOta.test.ts`（清单三平台结构、106/177-only URL、SHA256SUMS、3 版保留清理计划、CLI）；Electron 动态校验 `npm run test:updater`（`tests/updater-integrity.cjs`）；应用内 OTA 端到端 `tests/electron/ota-upgrade.e2e.cjs`（旧版 App 内点击升级 → 新版自动重启 → 隔离钥匙串假密码仍可解密，需先用 `macos-build-upgrade.sh` 构建 0.1.0 与 0.1.1 两个测试包，详见脚本头注释）。

## 更新机制

- **Windows**：`electron-updater` 读取 Release 里的 `latest.yml`（含 NSIS 包 sha512），后台下载
  安装包，用户点「安装并重启」后静默覆盖原安装目录。签名后首次安装不再触发 SmartScreen。
- **macOS**：应用读取 `update-manifest.json` 检查版本，要求清单带固定签名信息与 `sha256`，
  应用内下载 zip、校验 SHA-256/代码签名后原子替换 `/Applications/SeeleLink.app` 并自动重启；
  缺少校验或签名不符会直接拒绝并保留旧版（详见上文「应用内 OTA 升级」）。
- **Linux**：仅检查版本并提供 Release 页链接。

自动检查：应用启动 15 秒后一次，之后每 6 小时一次；可在 Settings → 软件更新里
关闭。检查与下载都走公开仓库，匿名访问，无需内置 token。

### 更新源覆盖（仅开发 / 受控环境）

已打包版本默认忽略以下环境变量，防止被外部环境静默改到恶意更新源：

- `SEELELINK_GITHUB_REPO=owner/repo`
- `SEELELINK_UPDATE_API=https://...`（仅 https；http 只允许 localhost/127.0.0.1/::1 mock）
- `SEELELINK_UPDATE_BASE=https://...`（Windows `latest.yml` feed）
- `SEELELINK_UPDATE_MANIFEST_URL=https://...`（macOS OTA 清单；http 仅允许回环/内网）
- `SEELELINK_FORCE_UPDATE=1`（仅未打包开发运行生效）

受控测试环境确实需要覆盖时，必须显式设置 `SEELELINK_ALLOW_UPDATE_OVERRIDE=1`；本地 mock 联调
（`scripts/test-updater.cjs`）的 Release asset 需提供 `digest: "sha256:..."`。策略实现与单测见
`electron/update-policy.cjs`、`tests/unit/updatePolicy.test.ts`。

## 签名与公证

- 正式发布工作流强制要求签名/公证 secrets（见上表），缺失直接失败。
- 本地无证书时 electron-builder 会跳过签名（CI 中由 `CSC_IDENTITY_AUTO_DISCOVERY=false` 控制自动查找）；本地冒烟可用 `-c.mac.identity=null`。
- macOS 最低支持版本随 Electron 45 提升为 **macOS 13 Ventura**（见 [ELECTRON_UPGRADE.md](ELECTRON_UPGRADE.md)）。
- `build/pkg-scripts/postinstall` 仍会以管理员权限结束正在运行的旧版本（固定路径 `pkill -f`），安装时需要管理员密码。
