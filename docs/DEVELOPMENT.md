# SeeleLink 开发指南

## 环境要求

| 工具 | 版本 / 说明 |
|------|-------------|
| Node.js | >= 22.12.0（CI 使用 Node 24；Electron 45 内嵌 Node 24.24） |
| npm | >= 11（锁文件完整性、install-scripts 审批） |
| Windows | Visual Studio Build Tools（node-pty 源码编译时需要） |
| macOS | Xcode Command Line Tools（`xcode-select --install`） |
| Linux | `build-essential`、Python 3（node-pty 源码编译时需要） |

> `npm ci` 使用官方 registry 与锁文件 integrity；依赖安装脚本需在 `package.json#allowScripts` 中按版本审批。`postinstall`（`scripts/fix-node-pty-permissions.cjs`）只校验 node-pty 无需旧补丁，并在 macOS 上补 `spawn-helper` 可执行位，不会原地改写依赖源码。Electron 45 的二进制通过 `npm run electron:install`（`scripts/ensure-electron.cjs`）按需安装/校验（使用包内 `checksums.json` 校验，校验 dist 版本与锁文件一致）。详见 [SUPPLY_CHAIN.md](SUPPLY_CHAIN.md)。

---

## 快速启动

```bash
npm install
npm run electron:dev   # 构建 + 启动 Electron
npm run build          # 仅构建 renderer/资源
npm run dist:win       # Windows NSIS 安装包
npm run dist:mac       # macOS pkg + dmg（arm64 + x64）
```

产物统一输出到 `release/`（electron-builder `directories.output`）。

---

## 构建流程

```
npm run build
  ├── tsc --noEmit -p tsconfig.check.json   # 类型检查
  ├── vite build                             # React/TS → dist-electron/
  └── node scripts/copy-assets.js            # xterm/preload/terminal.html → dist-electron/

npm run dist:win / dist:mac
  └── npm run build && electron-builder <platform>
```

---

## 目录结构

```
electron/                 # 主进程（CommonJS）
├── main.cjs              # 入口：窗口/托盘/连接池/IPC/Control API/MCP/WebBridge
├── preload.js            # contextBridge API
├── ftp-ipc.cjs           # FTP 客户端（basic-ftp）
├── adb-bridge.cjs        # ADB 反向隧道
├── adb-tracker.cjs       # adb host:track-devices 推送
├── ir-board.cjs          # USB 红外小板
├── log-session.cjs       # 会话日志/配额/滚动
├── presets.cjs           # 操作预设注册表
├── serial-baud.cjs       # 串口波特率探测
├── scrcpy/               # scrcpy 投屏协议/会话
├── platform/             # 平台适配层
│   ├── index.cjs         # getAdapter() / getCapabilities()
│   ├── adapters/         # win32 / darwin / linux
│   ├── WindowsControl.cjs
│   ├── DarwinControl.cjs # 有限实现（cliclick + AppleScript + screencapture）
│   └── LinuxControl.cjs  # 有限实现（xdotool）
└── presets/              # 内置操作预设 JSON

src/ui/                   # 渲染进程（React + TypeScript）
├── App.tsx               # 工作台外壳/导航/设置
├── components/           # 页面级组件（FTP/Android/IR/日志/预设…）
├── terminal/             # xterm 终端（core/panel/protocols）
├── store/                # zustand stores
└── themes/               # 主题系统

scripts/                  # 构建、脱敏、发布、图标脚本
tests/                    # 单元/离线 e2e/集成测试
docs/                     # 文档（见 docs/README.md）
vendor/scrcpy/            # scrcpy-server（打包进 extraResources）
```

---

## 平台适配层

平台差异统一放在 `electron/platform/`，业务代码不要直接判断 `process.platform`：

- `adapters/<platform>.cjs`：能力描述（`capabilities()`）、窗口参数、shell、adb 路径、串口匹配、打开目录、登录项。
- `index.cjs`：`getAdapter()` / `getCapabilities()` / `createControl()`。
- 后端通过 `app:getCapabilities` 把能力发给渲染层；前端据此决定终端标签、窗口 chrome、GDI 选项等。
- 新增平台 = 新增一个 adapter + 构建 target；`src/ui/platform.ts` 只消费 capabilities。

macOS 的鼠标/键盘自动化依赖 `cliclick` + 辅助功能权限，能力位 `features.automation` 为 `false`；主进程会对相关 IPC/Control API 命令返回“未实现”，屏幕截图仍可用。

---

## 调试

- 渲染进程 DevTools：Windows/Linux `Ctrl+Shift+I`，macOS `Cmd+Option+I`。
- 主进程日志：`~/.seelelink/electron.log`；调试日志：`~/.seelelink/debug.log`。
- Windows 查看日志：`type %USERPROFILE%\.seelelink\electron.log`
- macOS/Linux：`tail -f ~/.seelelink/electron.log`
- 截图黑屏：`npm run electron:dev -- --debug-gpu` 禁用硬件加速。

VSCode 主进程调试：

```json
{
  "type": "node",
  "request": "launch",
  "name": "Electron Main",
  "runtimeExecutable": "${workspaceFolder}/node_modules/.bin/electron",
  "runtimeArgs": ["."],
  "cwd": "${workspaceFolder}"
}
```

---

## 测试

```bash
npm run check:deps     # 依赖来源/完整性/安装脚本门禁（离线）
npm run audit          # 生产依赖 npm audit（high/critical 阻断）
npm run sbom           # 生成 CycloneDX 1.5 SBOM（sbom.cdx.json）
npm run typecheck      # TypeScript 类型检查
npm run test:unit      # vitest 单元测试
npm run test:agent     # Device Agent Python unittest（agent/tests）
npm run test:offline   # 离线门禁：UI smoke + FTP loopback + 日志配额/滚动
npm run electron:install  # 按需安装/校验 Electron 45.8.2 二进制
npm run test:electron  # Electron E2E（Playwright，需已构建 dist-electron；自动 ensure 二进制）
npm run test:updater   # 更新清单/签名/SHA-256 校验动态测试（Electron，本地 mock 更新源）
npm run test:ota       # 应用内 OTA 端到端（需先按 tests/electron/ota-upgrade.e2e.cjs 头注释构建 0.1.0/0.1.1 测试包）
npm run test:unit:electron  # 在 Electron 内嵌 Node 下跑单测
npm test               # 单测 + 在线集成（需先启动 SeeleLink 9380/9381）

# 需要先启动 SeeleLink（Control API 9380 / MCP 9381）
npm run test:integration   # 等价于 node tests/run-all.cjs（服务未启动会失败）
npm run test:control
npm run test:mcp
npm run test:coverage  # Control + MCP 功能覆盖（集成测试）
```

> `tests/run-all.cjs` 不再静默跳过：默认模式下 9380/9381 未启动、测试文件缺失或 `node_modules` 缺失都会标记失败并非零退出；`npm run test:offline` 只跑离线回环用例。
>
> `tests/integration/feature-coverage.test.cjs` 会按平台选择 `where adb` / `which adb`；macOS/Linux 上不再静默跳过 ADB 用例。

---

## 添加新协议

1. `electron/preload.js`：新增 `ipcRenderer.invoke` 通道与 `onXxxData` 监听。
2. `electron/main.cjs`：新增 `ipcMain.handle`，连接对象放入对应 `Map`。
3. `src/ui/types.ts` / `electronAPI.ts`：补类型。
4. `src/ui/terminal/protocols/`：新增 `ProtocolAdapter` 并在 `index.ts` 注册。
5. `App.tsx` 的 `NewConnectionModal`：补表单字段与平台能力判断。

---

## 添加新 Control API 命令

在 `electron/main.cjs` 的 `handleControlCommand(req)` switch 中新增 `case`；命令会自动出现在 `npm run gen:api` 生成的清单里。

```javascript
case 'my:command': {
  return { ok: true, result: await doSomething(args) };
}
```

需要同时暴露给 MCP 时，在 `buildMcpTools()` 加 schema，并在 `startMcpServer` 的 `CallToolRequestSchema` switch 中处理。

---

## 安全注意事项

- 所有 IPC/Control API 参数都要校验类型与范围；坐标用 `Number.isSafeInteger`。
- 外部命令一律用 `spawn`/`execFile` + 参数数组，禁止拼接 shell 字符串。
- 设备 ID 用 `sanitizeDeviceId`，ADB 参数用数组传递。
- 密码使用 AES-256-GCM 加密存储；日志/API 返回时脱敏。
- Control API 默认只绑定 `127.0.0.1`；非回环绑定需要 `SEELELINK_ALLOW_REMOTE_CONTROL=1`。
- MCP 绑定非回环地址时必须配置 token；浏览器 Origin 默认只允许 localhost。
- `contextBridge` 禁止暴露原始 `ipcRenderer`。

---

## 常见问题

**node-pty 加载失败？**

```bash
npm rebuild node-pty
npm run postinstall   # 校验 node-pty 兼容性 / 补 macOS spawn-helper 权限
```

**端口 9380/9381 被占用？**

```bash
# Windows
netstat -ano | findstr "9380"
taskkill /PID <pid> /F
# macOS/Linux
lsof -i :9380
kill <pid>
```

**macOS 安装包被 Gatekeeper 拦截？**

见 [macos.md](macos.md)（签名/公证与本地免签安装、`xattr -dr com.apple.quarantine`、权限设置）。

---

## 弹窗 / 浮层规范

所有弹层必须使用 `src/ui/components/ui/` 的原语，**禁止再手写 `position:fixed` 遮罩**。

| 类型 | 组件 | 遮罩点击 | Esc | 未保存输入 | 焦点 |
|---|---|---|---|---|---|
| 表单弹窗 | `FormDialog` | 不关闭 | 有改动→放弃确认 | 内置 dirty guard | 首个输入框 |
| 确认弹窗 | `ConfirmDialog` | 取消 | 取消 | 不适用 | 默认“取消” |
| 单输入弹窗 | `PromptDialog` | 不关闭 | 有输入→放弃确认 | 内置 | 输入框 |
| 信息/选择弹窗 | `Modal` | 由 `closeOnBackdrop` 决定 | 由 `closeOnEscape` 决定 | 可选 `dirty` | 首个可聚焦 |
| 菜单/右键菜单 | `Popover`/`ContextMenu`（后续） | 外部点击关闭 | 关闭 | 不适用 | 不做 focus trap |
| 内联面板 | `Collapsible`（后续） | 不适用 | 不适用 | 不适用 | 不适用 |

约定：

- `FormDialog` 默认遮罩不关闭、Esc 走 dirty guard；新表单直接用它，不要自己处理关闭逻辑。
- `ConfirmDialog` 的遮罩/Esc 只代表“取消”，绝不执行确认；危险操作使用 `danger`。
- `PromptDialog` 替代 `window.prompt`；有输入时关闭会二次确认。
- 需要即时生效的信息/选择弹窗用 `Modal`，显式传 `closeOnBackdrop`/`closeOnEscape`；有未保存输入时传 `dirty`。
- 菜单、右键菜单、折叠面板不是 Modal：不要加遮罩、focus trap 或 body scroll lock。
- 所有弹窗都通过 `OverlayRoot` 渲染；它位于 App 根容器内，保证 Web UI 的 CSS zoom 下尺寸/位置正确。
- 弹窗打开期间全局快捷键（Ctrl+N、Ctrl+F、Ctrl+Tab，以及平台相关的关闭标签快捷键，见 [shortcuts.md](shortcuts.md)）由 `hasOpenModal()` 拦截。

示例：

```tsx
<FormDialog
  open={open}
  title="新建连接"
  dirty={dirty}
  onClose={() => setOpen(false)}
  onSubmit={handleSave}
  submitLabel="保存"
  error={saveError}
>
  {/* fields */}
</FormDialog>
```

---

## 前端约定（2026-09 工作台统一改造后）

**工作台结构（所有会话型页面统一）：**
- 顶部分两层：TitleBar+MenuBar（标题栏+菜单栏）、NavRow（主导航：SSH/Serial/PS/Bash/WS/Android/FTP/IR/预设/日志/Settings）。
- 全局左栏 = 资源面板：SSH/Serial/PS/Bash/WS/FTP → 连接配置列表；Android → 设备发现（androidStore）；
  IR → 已配置设备 + 发现；Settings/日志/预设 → 全屏无左栏。
- 全局会话标签栏（Editor Tabs）跨类型显示已打开会话（SSH/FTP/Android 设备/IR 遥控器），keep-alive 只翻显隐。
- ADB Bridge 不再占独立导航页，已在 Settings 内嵌（config.yaml `data.adbTunnels`）。

**zustand 必须遵守（踩过坑，白屏级）：**
- `useStore(s => s.xxx)` 的选择器**必须返回稳定引用**。禁止写 `s => s.list.filter(...)` / `.map(...)`——
  `useSyncExternalStore` 会把每次新建的引用当成“已变更”，导致 `Maximum update depth exceeded`（React error #185），
  React 卸载整棵组件树 → 白屏。先取稳定数组再在组件体内过滤，或使用 `useShallow`。

**侧栏样式规格（与 SSH 保持一致的 token）：**
- 标题栏 `{ ...styles.sidebarHeader, padding: '0 16px' }`；正文区块 12px；列表行 `margin: 2px 8px + padding: 8px 10px + borderRadius md`。
- 列表行内长文本（monospace 设备 ID 等）必须给 `min-width: 0` + ellipsis，否则撑破侧栏被裁。

**Control API `window:switchTab`** 依赖渲染进程订阅 `onWindowSwitchTab`（App.tsx 已接），AI/脚本可驱动切页。

**浏览器模式（WebBridge）挂载期 invoke 会失败：**
- App 挂载时 WebSocket 可能还没认证，保底 `irLoad`/`loadConnections` 这类数据加载会失败。
- 已连接的连接列表用 `seelelink:connected` 事件重取；新加的数据源（如 irData）也要挂同一个事件重取，
  否则页面永远显示空（指令库/类型配置空下拉的根因）。