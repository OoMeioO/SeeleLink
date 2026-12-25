# 供应链、CI 与发布完整性

本文件记录 SeeleLink 阶段 0.8（E-01 / E-02 / F-02）落地的依赖治理、测试门禁、发布签名与更新校验策略。

## 1. 依赖来源与锁定

- **官方 registry**：`.npmrc` 固定 `registry=https://registry.npmjs.org/`，并设置 `save-exact=true`（新增依赖写入精确版本）。
- **锁文件完整性**：`package-lock.json` 所有包均来自 `https://registry.npmjs.org`，且每个包都带 `sha512-` integrity（无 git/file/link 依赖）。
- **离线门禁**：`npm run check:deps`（`scripts/verify-dependencies.cjs`）校验 registry、integrity、锁文件与 `package.json` 同步、安装脚本审批以及 `node-pty` 兼容性；CI 在 `npm ci` 后立即执行。
- **镜像策略**：默认只允许官方 registry。若确需经审计镜像，必须把主机名加入 `scripts/verify-dependencies.cjs` 的 `ALLOWED_REGISTRY_HOSTS` 并在此记录审计结论；不得在个人配置里静默切换 registry。
- **安装脚本审批（npm >= 11）**：依赖安装脚本默认被阻止。`package.json#allowScripts` 以 `pkg@version` 精确固定已审查的安装脚本：
  - `@serialport/bindings-cpp@13.0.0`（原生串口绑定）
  - `cpu-features@0.0.10`（ssh2 可选原生加速）
  - `electron-winstaller@5.4.0`（Windows 安装器工具）
  - `esbuild@0.28.2`（Vite 构建二进制校验）
  - `fsevents@2.3.3`（macOS 可选文件监听）
  - `node-pty@1.1.0`（伪终端原生绑定）
  - `ssh2@1.17.0`（ssh2 安装脚本）
  新增/升级带安装脚本的依赖时，先审查其脚本内容，再用 `npm install-scripts approve <pkg>` 生成精确条目；`npm install-scripts prune` 清理过期条目。

## 2. 消除 postinstall 原地 patch

- 已删除旧的 `scripts/patch-node-pty.cjs`（它会直接改写 `node_modules/node-pty/lib/windowsPtyAgent.js`）。
- 核实 `node-pty@1.1.0` 上游包本身已使用 `net.Socket`，不存在需要替换的 `stream.Socket`。
- 新的 `scripts/fix-node-pty-permissions.cjs` 只做两件事：
  1. 断言 `node_modules/node-pty/lib/windowsPtyAgent.js` 不再包含旧的 `stream.Socket` 模式（若未来降级/回归则失败并提示使用经审查的 `patch-package`）；
  2. 在 macOS 上为 `prebuilds/darwin-*/spawn-helper` 补可执行位（npm 包内该文件模式为 0644）。
- 脚本不写入任何 JS 文件内容，`postinstall` 不再修改依赖源码。

## 3. SCA / npm audit

- CI 阻断门禁：`npm run audit`（`npm audit --omit=dev --audit-level=high`）——生产依赖必须无 high/critical。
- CI 额外生成完整审计报告 `audit-report.json`（含 devDependencies）并作为 `supply-chain-evidence` artifact 归档，便于追踪。
- 当前状态（2026-12-22）：
  - 生产依赖（`--omit=dev`）：**0** 个漏洞。
  - 开发依赖：剩余 9 条（5 high、4 moderate），全部位于 `electron-builder@26.18.0` 构建期依赖链（`plist@3.1.0`、`minimatch`、`tar@7.x` 等）。上游当前最新版仍固定这些版本；`plist@5+` 为 ESM-only，强制 override 会破坏 electron-builder。它们不进入运行时安装包，仅影响开发机/CI 打包阶段；如要彻底清零需等待 electron-builder 上游升级或由 Owner 评估替换打包工具。

## 4. SBOM

- `npm run sbom` 生成 CycloneDX 1.5 JSON（默认 `sbom.cdx.json`，已 gitignore），包含 504 个锁文件组件、purl、SHA-512 哈希、registry 来源与 dev/optional 标记。
- CI `verify` 任务上传 `supply-chain-evidence` artifact；Release 工作流在发布时额外上传 `SeeleLink-<tag>-sbom.cdx.json`。

## 5. CI 与 Actions 固定（当前已禁用）

- 按 Owner 决定暂时不运行 CI：`.github/workflows/ci.yml` 与 `.github/workflows/release.yml` 已移至 `.github/workflows-disabled/`（文件内容保留，`.github/workflows/` 不存在）；需要恢复时移回即可。
- 所有 `uses:` 仍固定到 40 位 commit SHA（`tests/unit/supplyChain.test.ts` 校验 `workflows-disabled/` 存在、`.github/workflows` 不存在且每个 action 均为 40 位 SHA）。
- `ci.yml` 的 `verify` 定义（ubuntu-latest，Node 24）：`npm ci` → `check:deps` → `npm run audit` → `check:public` → `typecheck` → `build` → `test:unit` → `test:offline` → `sbom`。
- `ci.yml` 的 `agent-tests` 定义（ubuntu-latest，Python 3.12 + Node 24）：运行 `scripts/run-agent-tests.cjs`（`python3 -m unittest discover -s tests -v`），覆盖 `agent/tests` 的 Device Agent 用例；目录缺失或没有测试文件时失败，不静默跳过。`release.yml` 的 `verify` 也执行 `npm run test:agent`。
- `ci.yml` 的 `electron-e2e` 定义（macos-latest，Node 24）：`npm ci` → `check:deps` → 缓存 `~/Library/Caches/electron`（`actions/cache`，key 含 `package-lock.json` 哈希）→ `npm run electron:install`（`scripts/ensure-electron.cjs` 校验锁文件版本 45.8.2 与包内 `checksums.json`，缺失时运行 `node_modules/electron/install.js`）→ 构建 → `npm run test:unit:electron` → `npm run test:updater` → `npm run test:electron`。`release.yml` 有同名 `electron-e2e` job 且 `publish` 依赖它。
- 本地 `npm run test:electron` / `npm run test:updater` / `npm run test:unit:electron` 都会先调用 `scripts/ensure-electron.cjs`，clean `npm ci` 后无需手动安装 Electron 二进制。
- `tests/run-all.cjs` 已修复假绿：
  - 默认模式要求 Control API（9380）与 MCP API（9381）在线；未启动时相关用例直接标记 `FAILED` 并以非零退出；
  - 缺测试文件、缺 `node_modules` 均标记失败，不再静默跳过；
  - `npm run test:offline` 只跑离线回环用例（UI smoke、FTP loopback、日志配额/滚动），未选中的在线用例会明确列出但不计通过。

## 6. 签名、公证与产物校验

- `package.json` 的 macOS 构建配置已启用 `hardenedRuntime: true`、`gatekeeperAssess: false`、`entitlements` / `entitlementsInherit`（`build/entitlements.mac.plist`、`build/entitlements.mac.inherit.plist`）与 `notarize: true`；已移除 `mac.identity: null`，使 electron-builder 在提供证书时执行签名。
- Release 工作流在打 tag 时要求签名/公证密钥，缺失即失败，不再发布免签安装包：
  - macOS 签名：`MAC_CSC_LINK`/`CSC_LINK` + `MAC_CSC_KEY_PASSWORD`/`CSC_KEY_PASSWORD`（Developer ID Application 证书）；
  - macOS 公证：`APPLE_API_KEY` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER`，或 `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`；
  - Windows 签名：`WIN_CSC_LINK`/`CSC_LINK` + `WIN_CSC_KEY_PASSWORD`/`CSC_KEY_PASSWORD`。
- 每个平台构建后由 `scripts/generate-checksums.cjs` 生成 `SHA256SUMS.txt`；发布任务在上传前再次校验哈希，并随 Release 上传 checksum 文件。
- Linux AppImage 作为第三个平台构建产物一并上传（未签名，需 Owner 决定是否引入签名/仓库分发）。

## 7. 更新包完整性

- 更新策略集中在纯模块 `electron/update-policy.cjs`（有单测 `tests/unit/updatePolicy.test.ts`），由 `electron/updater.cjs` 调用：
  - **环境变量覆盖限制**：`SEELELINK_GITHUB_REPO`、`SEELELINK_UPDATE_API`、`SEELELINK_UPDATE_BASE`、`SEELELINK_FORCE_UPDATE` 在已打包版本中默认忽略；仅在未打包开发环境，或显式设置 `SEELELINK_ALLOW_UPDATE_OVERRIDE=1` 的受控环境生效。
  - **URL 协议**：覆盖 URL 必须为 `https://`；`http://` 仅允许 `localhost` / `127.0.0.1` / `::1` 的本地 mock。
  - **macOS `.pkg`**：必须提供有效的 `sha256:<64hex>` GitHub asset digest，缺失、格式错误、大小不符或哈希不匹配均拒绝下载；安装前再次校验文件哈希，防止下载后被替换。下载地址必须为 https，已打包且未显式允许覆盖时只接受 GitHub 发布域名。
  - **Windows**：`electron-updater` 读取 `latest.yml` 并校验 NSIS 包 sha512；更新源同样受上述 https/覆盖策略限制。
  - **Linux**：只检查版本并打开 Release 页面。
- 本地联调 mock（`scripts/test-updater.cjs`）现在需要 mock Release 的 asset 提供 `digest: "sha256:..."`（以及可选 `size`）。
- 动态测试 `npm run test:updater`（`tests/updater-integrity.cjs`，Electron 下运行）用本地 mock 更新清单验证：签名身份不符/缺 SHA-256/降级拒绝、正确 SHA-256 下载并通过校验、SHA-256 不匹配拒绝、非 app 包安装失败且保留旧版；CI `electron-e2e` 任务执行。

## 8. Electron 二进制与镜像

- Electron 45 起 npm 包不再带 `postinstall` 下载脚本，首次 `require('electron')` 或显式执行 `node node_modules/electron/install.js` 时才下载二进制；下载会使用包内 `checksums.json` 校验 sha256。
- `npm run electron:install`（`scripts/ensure-electron.cjs`）会检查锁文件版本（当前 45.8.2）、`node_modules/electron/path.txt`、`dist/version` 与可执行文件；缺失时自动运行 `install.js` 并在安装后再次校验，失败即非零退出。CI 的 `electron-e2e` 与 Release 构建/测试 job 使用该脚本，`electron-e2e` 还通过 `actions/cache` 缓存 Electron 下载目录以减少重复下载（缓存命中后仍由 `install.js` 按 `checksums.json` 校验并解压）。
- 若网络无法访问 GitHub Releases，可在本地/受控环境设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 等经审计镜像；由于校验值来自 npm 包内 `checksums.json`，镜像内容仍受官方哈希约束。CI 默认使用官方 GitHub Releases。

## 9. 待 Owner 决定 / 遗留风险

1. 配置真实 macOS Developer ID + 公证凭据、Windows 代码签名证书，并在 GitHub Secrets 中设置上述变量，才能跑通签名发布工作流。
2. 是否接受 `electron-builder` 构建期 9 条 dev-only audit 残留（见 §3），或排期替换/等待上游修复。
3. Linux 产物签名与分发渠道（AppImage 目前未签名）。
4. 三个平台的原生模块 ABI 仍需在各自 runner 上验证：本机（macOS arm64）已验证 `node-pty` 与 `serialport` 在 Electron 45 下加载/工作；Windows/Linux 需首次 CI Release 构建确认。
5. `build/pkg-scripts/postinstall` 仍以管理员权限执行 `pkill -f` 结束旧进程（固定路径，无通配符）；如需进一步收敛，可评估改用 launchd/应用内退出机制。
