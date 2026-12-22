# Electron 升级评估与记录（30 → 45）

## 结论

阶段 0.8 已将 Electron 从 **30.5.1** 升级到当前受支持主版本 **45.8.2**（2026-12 官方支持窗口内最新稳定版），并在本机完成构建、单测、离线回环、Electron E2E、原生模块加载与 macOS `--dir` 打包冒烟验证。未修改 `electron/main.cjs` 业务代码。

## 版本对比

| 项目 | 升级前 | 升级后 |
|---|---|---|
| Electron | 30.5.1（已超出支持窗口，npm audit 报 40+ 条安全公告） | 45.8.2 |
| 内嵌 Node | 20.16.0 | 24.24.0 |
| Chromium | 124.0.6367.243 | 156.0.8078.159 |
| 模块 ABI | 123 | 150 |
| 支持 macOS | 旧版本（文档写 10.15+） | macOS 13 Ventura 及以上（Electron 官方支持范围） |
| 构建工具 Node 要求 | `>=18` | `>=22.12.0`（Electron 45 npm 包与 Vite 8 要求） |

## 随升级调整的构建/测试项

1. **依赖与工具链**：`electron` → `^45.8.2`；为修复 Vite 严重漏洞并满足 Node 24 工具链，升级 `vite@8.4.5`、`@vitejs/plugin-react@6.3.1`、`vitest@4.1.12`；`vite.config.ts` 用 `import.meta.dirname` 替代 `__dirname`，移除已弃用的 `css.devSourcemap`。
2. **Electron 二进制安装方式**：Electron 45 不再带 npm `postinstall` 下载脚本，改为 `install.js` / 首次 `require('electron')` 触发下载，并用包内 `checksums.json` 校验 sha256。CI 通过 `npm run electron:install`（`scripts/ensure-electron.cjs`）按需安装并校验二进制，并用 `actions/cache` 缓存 Electron 下载缓存。
3. **E2E 隔离**：Electron 45 在 macOS 上 `app.getPath('userData')` 使用 `NSHomeDirectory`（忽略 `HOME` 环境变量），会与正在运行的 SeeleLink 实例的单实例锁冲突。`tests/electron/followup.e2e.cjs` 启动参数增加 `--user-data-dir=<临时目录>`，保证隔离运行。
4. **双运行时测试**：新增 `scripts/run-unit-in-electron.cjs`，通过 `ELECTRON_RUN_AS_NODE=1` 在 Electron 内嵌 Node 24.24.0 下跑完整 Vitest 单测；CI `electron-e2e` 任务执行。

## 本机验证结果（macOS arm64，2026-12-22）

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run build`（Vite 8） | 通过 |
| `npm run test:unit`（host Node 24.22.3） | 24 个测试文件 / 217 用例全部通过 |
| `node scripts/run-unit-in-electron.cjs`（Electron 内嵌 Node 24.24.0） | 24 个测试文件 / 217 用例全部通过 |
| `npm run test:offline` | 3/3 通过（UI smoke、FTP loopback、日志配额/滚动） |
| `npm run test:electron`（Electron 45.8.2） | 40 通过，0 失败，2 项平台/IME 未验证（预期） |
| 原生模块（Electron 45 主进程） | `node-pty` 成功 spawn `/bin/sh` 并回读输出；`serialport` 枚举端口成功 |
| `electron-builder --dir --mac --arm64`（Electron 45，跳过签名） | 成功生成 `release/mac-arm64` |
| `npm run check:deps` | 通过（504 包全部官方 registry + sha512） |
| `npm run audit`（`--omit=dev --audit-level=high`） | 0 漏洞 |
| 完整 `npm audit`（含 dev） | 9 条 dev-only（5 high / 4 moderate），均在 electron-builder 构建期依赖链 |

## 遗留风险

1. **未在 Windows/Linux 实机验证 Electron 45**：CI 新增了 Linux 构建与 macOS E2E；Windows/Linux 的 Electron 运行/打包仍需首次 CI 运行或实机确认。
2. **签名/公证未实际执行**：本机无 Developer ID 证书与公证凭据；配置与 release workflow 已就绪并会强制校验 secrets，但真实签名/公证需 Owner 配置后验证。
3. **Electron 45 的 API 行为差异**：现有 E2E 覆盖窗口/托盘/菜单/剪贴板/快捷键/MCP/Control API/WebBridge 等路径，均通过；未覆盖的冷门 API（如截图、部分平台控制）未做专项回归，建议后续在阶段 3 的 E2E 矩阵中补测。
4. **主进程 `electron/main.cjs` 未改动**（按 lane 边界由其他 lane 负责）；升级过程未发现必须改动主进程的破坏性 API 变更。

## 回滚方案

如发布前发现 Electron 45 在目标平台存在阻塞问题，可仅回退 `package.json` / `package-lock.json` 中 `electron` 版本（以及 Vite 工具链若需），保留本文件记录的验证基线；但 Electron 30 已不受支持且存在高危公告，不应作为发布版本。
