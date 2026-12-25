# SeeleLink 模块详解

## 1. Electron 主进程 (`electron/main.cjs`)

**职责：** 应用生命周期、窗口管理、所有 IPC handler、连接池、Control API、MCP Server、会话日志

### 关键模块

| 模块 | 职责 |
|------|------|
| 密码加密 | AES-256-GCM 加密连接密码（密钥派生：机器信息） |
| 配置管理 | `config.yaml` 读写（Control API、MCP、截图模式、日志、工作区、UI） |
| node-pty 懒加载 | `ensureNodePty()` 首次使用时加载，避免启动开销 |
| 平台控制 | `electron/platform/` 适配层（Windows 完整；macOS/Linux 有限实现） |
| IPC handler | 主进程 + 各模块共约 160 个 `ipcMain.handle/on` 注册 |
| 连接管理 | 7 种协议的连接池（ssh/ps/cmd/serial/ws/android/ftp） |
| 会话日志 | ANSI 脱色，4KB/100ms 缓冲写入 |
| Control API | TCP JSON 服务器（端口 9380，133 条命令） |
| MCP Server | HTTP+SSE 服务器（端口 9381，163 个工具） |
| 设备 Agent 客户端 | `electron/device-ipc.cjs`：UDP 9399 发现、HTTP 9400 命令、WebSocket 事件 |
| 控制面暴露/权限策略 | `electron/control-policy.cjs`：WebBridge/Control API 默认回环、远程 opt-in+强 token、per-action 拒绝表与 WebBridge 连接所有权、`serial:release` 与 `netSerial:pair/unpair/discover` 仅本地 |
| Tailnet 目标策略 | `electron/tailnet-policy.cjs`：仅允许 `100.64.0.0/10` + IPv6 ULA `fd7a:115c:a1e0::/48` 与 MagicDNS `*.ts.net`，拒绝回环/link-local/云元数据/私网/公网；配对/白名单；`resolveTailnetTarget` 解析一次并校验所有解析地址后固定 IP 连接（防 DNS 重绑定，peer 需 `ip`/`addresses` 固定）；默认 `requirePaired:true` |
| LAN Device 策略 | `electron/lan-policy.cjs`：既有 LAN DevicePage 需 `device.allowLocalNetwork:true` + `device.lanAllowlist` 显式信任；仅私网 LAN IPv4，拒绝 loopback/link-local/云元数据/公网；主机名解析后固定 IP |
| 串口传输适配 | `electron/serial-transport.cjs`：统一 transport 接口（local SerialPort / tcp net.Socket / agent Device Agent）+ `serial:connect` payload 规范化（旧 payload 默认 local）；本地 `lock:true` 申请 OS 独占；网络 transport 支持状态机与指数退避重连 |
| Device Agent 串口传输 | `electron/net-serial.cjs`：HTTP/WS 9400 客户端（`Authorization: Bearer` header、ping/pong 心跳、超时、指数退避+抖动重连、二进制帧、帧/写/背压上限、结构化状态/错误与脱敏、`writeAsync` 写确认、按 Agent 返回 realpath 过滤 RX 并处理 `serial:closed` 自动重开）；不把 token 写入 URL/日志/错误/状态 |
| Tailnet 配对/发现 | `electron/net-serial-peers.cjs`（显式配对/解绑 tailnet IP 或 MagicDNS，解析一次并固定 IP）、`electron/tailnet-discovery.cjs`（只读本机 `tailscale status --json` 解析，失败回退手动输入；不扫描/不自动连接） |
| 串口仲裁/共享 | `electron/serial-arbiter.cjs`（端口别名规范化、Serial/IR/probe 租约、不同波特率拒绝）、`electron/serial-hub.cjs`（每端口单套监听器按活跃 connId 分发 + generation 防迟到事件） |
| Android 网络辅助 | `electron/android-network.cjs`：`findLocalIpForTarget` 纯函数（IPC/Control API 共用） |
| OS 密钥库 | `electron/secret-store.cjs`：Electron `safeStorage` 封装（Keychain/DPAPI/libsecret），`safe:v1:` blob，密钥库不可用时抛错不回退明文 |
| 私有文件权限 | `electron/secure-fs.cjs`：敏感目录 `0700`、文件 `0600`（config.yaml/日志/会话转录） |
| 连接凭据 | `electron/connection-store.cjs`：密码加密保存、公共视图去密码仅 `hasPassword`、服务端解析已保存密码 |
| 日志脱敏/会话格式 | `electron/log-redact.cjs`（sink 级 URL/Authorization/token/私钥脱敏）、`electron/session-log-format.cjs`（默认仅元数据+字节长度，显式 `log.transcript` opt-in） |

### 连接池 Map

```javascript
sshConnections:     Map<connId, ssh2 Client>
psConnections:     Map<connId, node-pty pty>
cmdConnections:    Map<connId, node-pty pty>
serialConnections: Map<connId, SerialPort>
wsConnections:    Map<connId, ws WebSocket>
androidConnections: Map<connId, ADBProcess>
```

### 窗口创建

```javascript
createWindow()
  ├── macOS: 原生红绿灯 (titleBarStyle: 'hiddenInset') + 系统菜单栏
  ├── Windows/Linux: 无边框 (frame: false) + 自绘控制按钮
  ├── 自定义标题栏（通过 div 实现，macOS 左侧预留 84px 给红绿灯）
  ├── macOS 全屏：收起自绘标题栏（enter-full-screen 事件同步到渲染层）
  ├── Windows/Linux 菜单栏（File/Edit/View/Help），macOS 用原生菜单
  └── 拖拽区域（titleBar 上半部分可拖拽）
```

### 平台适配层（跨平台逻辑的唯一入口）

```
electron/platform/
├── index.cjs              # getAdapter() / getCapabilities()
├── menu-template.cjs      # macOS 原生菜单模板（纯函数，可单测）
└── adapters/
    ├── win32.cjs          # 自绘 chrome / PowerShell+Git Bash / COM / explorer
    ├── darwin.cjs         # 原生红绿灯 / zsh / /dev/cu.* / openPath
    └── linux.cjs          # 自绘 chrome / bash / /dev/tty* / openPath
```

- 适配器只负责「这个平台是什么样、怎么跟它打交道」：窗口参数、菜单、shell、adb 路径、串口匹配、打开目录、登录项、自动化能力。
- 后端通过 `app:getCapabilities` 把能力描述发给前端；前端据此决定终端标签、窗口 chrome、GDI 选项等，不再直接判断 `process.platform`。
- 新增平台 = 新增一个 adapter + 构建 target，业务代码与前端无需改动。

---

## 2. Preload 桥接 (`electron/preload.js`)

**职责：** 通过 `contextBridge.exposeInMainWorld` 安全暴露 `window.electronAPI`，renderer 禁止直接访问 `ipcRenderer`。

### 所有暴露的 API（按类别分组）

```typescript
// 连接管理
saveConnection / loadConnections / deleteConnection
saveCommands / loadCommands

// 协议 (invoke)
sshConnect / sshDisconnect / sshExecute
psConnect / psDisconnect / psExecute
cmdConnect / cmdDisconnect / cmdExecute
serialList / serialConnect / serialDisconnect / serialExecute
wsConnect / wsDisconnect / wsSend

// 协议 (on — 单次注册)
onSshData / onPsData / onPsError / onCmdData / onSerialData / onWsData / onAndroidData

// Android ADB
androidConnect / androidDisconnect / androidDevices
androidScreenshot / androidHierarchy / androidPageInfo
androidTap / androidSwipe / androidText / androidKey
androidGetLocalIp / androidScanNetwork
execAdb / execAdbScreenshot

// Android 实时投屏(scrcpy 4.1)
androidStreamStart / androidStreamStop / androidStreamStatus / androidStreamBootstrap / androidStreamControl
onAndroidVideo(deviceId, cb)   // H.264 config/data 帧(Uint8Array)

// 窗口自动化 (send — fire-and-forget)
windowCapture / windowClick / windowMoveMouse / windowSendKeys
windowSwitchTab / windowMinimize / windowMaximize / windowClose
windowStartDebug / windowStopDebug

// 窗口事件监听
onDebugMouseClick / onDebugMouseMove / onDebugKeyDown / onWindowSwitchTab

// Control Service (handle 返回 Promise)
controlMousePosition / controlMouseMove / controlMouseClick / controlMouseDoubleClick / controlMouseDrag
controlKeyboardType / controlKeyboardPress / controlKeyboardPressKeys
controlKeyboardCopy / controlKeyboardPaste / controlKeyboardCut / controlKeyboardSelectAll
controlScreenList / controlScreenCapture / controlScreenCaptureRegion / controlScreenCaptureAndSave
controlScreenCaptureWindow / controlScreenBringToForeground
controlDebugGetLogs / controlDebugGetStats / controlDebugClear / controlDebugSetLevel / controlDebugExport
controlPlatformInfo

// 配置
controlApiGetConfig / controlApiSetConfig / controlApiFindAvailablePort
mcpApiGetConfig / mcpApiSetConfig / mcpApiFindAvailablePort
windowCaptureGetConfig / windowCaptureSetConfig
logGetConfig / logSetConfig / logGetDir / logOpenFolder

// 其他
dialogOpenDirectory / appGetInfo / irLoad / irSave / consoleLog
```

---

## 3. 已移除(controlHandlers.cjs 从未被引用,2026-09 已删除)

## 4. 平台控制层 (`electron/platform/`)

跨平台适配，统一接口：

```
electron/platform/
├── index.cjs          平台检测 + createControl()
├── WindowsControl.cjs Win32 GDI + user32
├── LinuxControl.cjs   xdotool（有限实现）
└── DarwinControl.cjs  AppleScript + cliclick + screencapture（有限实现）

接口:
  mouse.getPosition() / setPosition(x, y) / click(x, y, button)
  mouse.doubleClick(x, y) / drag(fromX, fromY, toX, toY)

  keyboard.typeText(text) / pressKey(key) / pressKeys(keys)
  keyboard.copy() / paste() / cut() / selectAll()

  screen.capture() / captureRegion(x, y, w, h)
  screen.captureWindow(bounds) / bringToForeground(hwnd) / list()
```

---

## 5. 终端模块 (`src/ui/terminal/`)

```
terminal/
├── panel/
│   └── TerminalPanel.tsx     Tab 容器，mount-all 架构
├── core/
│   ├── TerminalCore.tsx       xterm.js 封装，forwardRef handle
│   ├── useTerminalTheme.ts    flat theme → xterm ANSI 16 色
│   ├── types.ts              TerminalHandle / ProtocolAdapter 类型
│   └── index.ts
├── protocols/
│   ├── index.ts              createProtocolAdapter 工厂
│   ├── ssh.ts
│   ├── powershell.ts
│   ├── cmd.ts
│   ├── serial.ts
│   └── websocket.ts
└── hooks/
    └── useSessionRegistry.ts   全局 Map<tabId, TerminalSession>
```

### TerminalCore (`core/TerminalCore.tsx`)

- `new XTerminal({ theme: xtermTheme })` + FitAddon
- ResizeObserver 自动 fit（窗口大小变化时重新计算）
- `forwardRef` + `useImperativeHandle` 暴露完整 `TerminalHandle`
- ConPTY 焦点转义序列过滤（避免 Alt+Tab 切换后光标显示异常）
- 键盘输入通过 `window.__terminalPanelInput` 路由到 Panel
- **Ctrl+C / Ctrl+V**（`attachCustomKeyEventHandler`，平台感知，路由在 `core/clipboardShortcuts.ts`）：
  - 有选中文本 → Ctrl+C 复制并清选区（不发 SIGINT）；无选中 → 保持 SIGINT
  - 粘贴：macOS 为 `Cmd+V`（`Ctrl+V` 保留为终端 literal-next）；Windows/Linux 为 `Ctrl+V`；`Ctrl+Shift+V` 为强制粘贴别名
  - Windows/Linux 不拦截 `Win`/`Super` + `C`/`V`，交给系统（剪贴板历史等）
  - 粘贴 → 读剪贴板后直接发后端（绕过 xterm bracketed paste，避免部分 shell 打印 `ESC[200~`）
  - xterm 6 会对同一次按键调用两次 handler，用 150ms 去重防止粘贴两遍
- **拖放文件**：拖到终端 → 把路径粘贴到当前终端（`pasteText`）；拖到输入框/文本域 → 插入本地路径（全局 drop handler，见 App.tsx）

### TerminalPanel (`panel/TerminalPanel.tsx`)

- 所有 TerminalCore 同时挂载，CSS `display:none` 切换可见性
- 为每个 tab 注册 typed IPC 监听器（`onSshData`、`onSerialData` 等）
- 维护 `handleMapRef`（tabId → handle）、`adapterMapRef`（tabId → send/disconnect）
- `handleOnReady` 中调用 `electronAPI.*Connect` 建立连接
- **连接建立后再同步一次 PTY 尺寸**（`adapter.resize`）：首次 fit 可能早于连接，`sshResize` 会被丢掉，导致远端 PTY 停在 80x24，长命令/粘贴时 readline 按 80 列换行覆盖提示符
- `connTabsRef` 避免 stale closure

### TerminalHandle 接口

```typescript
interface TerminalHandle {
  write(data: string): void;
  clear(): void; focus(): void;
  resize(cols: number, rows: number): void;
  getAllText(): string; getVisibleText(): string;
  hasSelection(): boolean; getSelection(): string;
  copySelection(): void; paste(text: string): void;
  selectAll(): void; clearSelection(): void;
  getSize(): { cols: number; rows: number };
  scrollToBottom(): void;
}
```

---

## 6. React UI (`src/ui/App.tsx`)

### 状态管理

```typescript
activeTab: TabType         // ssh | serial | powershell | cmd | websocket | android | ftp | ir | presets | logs | settings
connTabs: TerminalPanelTab[] // 打开的连接 Tab 列表
activeConnTabId: string | null // 当前活跃连接 Tab
savedConns: SavedConn[]    // 持久化连接配置
showModal: boolean         // 新建连接弹窗
themeName: 'dark' | 'light' // 当前主题
currentTime: string         // 状态栏时间（30s 刷新）
```

### 布局结构

```
Container (flex column, height: 100vh)
├── TitleBar (36px) — Logo + 菜单栏 + 窗口控制按钮
├── NavRow (38px) — 协议/页面主导航(SSH/Serial/PS/Bash/WS/Android/FTP/IR/预设/日志/Settings)
├── Content (flex: 1)
│   ├── Sidebar (260px, 仅会话型/资源型页面) — 按类型渲染资源列表:
│   │   ssh/serial/ps/cmd/ws/ftp → 连接配置列表 + 搜索
│   │   android → AndroidDeviceSidebar(设备发现/USB/LAN/手动IP/自动扫描)
│   │   ir → IRDeviceSidebar(视图导航 + 已配置设备 + 设备发现)
│   │   adb-bridge → AdbBridgeSidebar(已保存隧道列表)
│   └── MainArea (flex: 1)
│       ├── 全局会话标签栏(Editor Tabs,跨类型:SSH/FTP/Android 设备/IR 遥控器)
│       ├── TerminalPanel (始终挂载,display:none 保活)
│       └── AndroidPage / FtpPage / IRPage / AdbBridgePage / Settings (条件显示)
└── StatusBar (22px)
```

> 全屏页(Settings / 日志 / 预设)无左栏无标签;会话页切换只翻显隐不重建(keep-alive)。

### 全局快捷键(平台感知)

路由逻辑抽到纯函数 `src/ui/shortcuts.ts`，App 用**捕获阶段** `keydown` 监听，
在 `.xterm` 守卫之前处理需要跨终端生效的按键：

- `Ctrl+Tab` / `Ctrl+Shift+Tab`：所有平台、焦点在终端内也连续切换。
- 关闭标签：macOS `Cmd+W`（终端内也生效，`Ctrl+W` 留给 readline）；
  Windows/Linux 焦点不在终端时 `Ctrl+W`，终端内用 `Ctrl+Shift+W`
  （`Ctrl+Shift+W` 在终端外也是别名）。作用域是当前终端连接标签。
- `Cmd+Shift+W` 仍是 macOS 原生「关闭窗口」。
- `Ctrl/Cmd+F` 仅在焦点不在终端时聚焦搜索；Windows/Linux 不拦截 `Win+F`。
- IME 组合期间（`isComposing` / keyCode 229）不处理任何快捷键。

完整矩阵见 [shortcuts.md](shortcuts.md)。

### 主题颜色 token

```typescript
// light
bg: '#FFFFFF', bgSecondary: '#F5F5F5', bgTertiary: '#F0F0F0'
primary: '#4A9EFF', success: '#4CAF50', error: '#E53935'
text: '#1C1C1E', textSecondary: '#666666'
border: '#D0D0D0', borderLight: '#E0E0E0'

// dark
bg: '#1C1C1E', bgSecondary: '#252526', bgTertiary: '#333333'
primary: '#4A9EFF', success: '#4CAF50', error: '#E53935'
text: '#E5E5E5', textSecondary: '#ABABAB'
border: '#3C3C3C', borderLight: '#2D2D2D'
```

---

## 7. Android 页面 (`store/androidStore.ts` + `components/AndroidDeviceSidebar.tsx` / `AndroidPage.tsx`)

**职责：** ADB 设备发现、连接、截图、控制。

状态收口到 `androidStore`(zustand,唯一数据源),左栏 `AndroidDeviceSidebar` 负责
设备发现/列表/连接,右区 `AndroidPage` 只渲染活动会话(工具栏/截图/方向键/QuickKeys),
会话标签在全局标签栏(workspaceStore 镜像,kind='android')——不再有页面内自绘双栏。

| 功能 | 说明 |
|------|------|
| 设备扫描 | adb server `host:track-devices` 推送(即时);不可用时 1s 轮询兜底;左栏收到变化后静默重扫 |
| LAN 设备发现 | 私有 LAN 网段扫描 5555 端口 + `adb mdns services` 发现 Android 11+ 无线调试(`_adb-tls-connect._tcp` 随机端口);仅扫 Wi-Fi/以太网私网接口(忽略 utun/VPN/link-local),按 netmask 计算范围(大网段封顶 /24);Omni 与经典布局均自动扫描(无设备 5s / 有设备 30s),失败/权限问题在面板显示诊断提示 |
| 实时投屏 | scrcpy 4.1 视频流(WebCodecs → canvas)+ 控制 socket;默认开启,失败自动回退截图轮询。详见 `docs/scrcpy-streaming.md` |
| 设备截图 | 兜底/Agent 用:自动刷新(默认 1s,可选 0/1s/3s/5s/10s);投屏中暂停轮询,「保存截图」现取一张 |
| 掉线处理 | 设备消失 / offline / unauthorized → 会话标记「已断开」、清截图、停刷新/停投屏、按钮置灰;回插自动恢复 |
| 触摸控制 | 投屏中:鼠标/触摸 → INJECT_TOUCH;截图模式:点击、滑动、按键 |
| D-pad 控制 | 上/下/左/右/确认(投屏中走控制 socket,否则 adb input) |
| 保存截图 | 写入统一工作区 screenshots 目录 |

### 设备状态

```typescript
type AndroidDeviceStatus = 'connected' | 'disconnected' | 'connecting' | 'discovering' | 'unauthorized' | 'offline' | 'discovered'
```

---

## 8. IR 页面 (`components/IRDeviceSidebar.tsx` + `IRPage.tsx`)

**职责：** 红外设备管理、指令库、序列下发。

左栏 `IRDeviceSidebar` = 视图导航(遥控器/指令库/序列/类型配置)+ 已配置设备列表
(点击即打开该设备的遥控器会话标签)+ 设备发现(ADB/串口/局域网)。右区 `IRPage`
'remote' 视图渲染当前激活 IR 会话的命令按钮网格,管理视图保留原 CRUD。设备可同时
接入多个,各占一个全局标签(kind='ir')。

```typescript
IRData = {
  deviceTypes: IRDeviceType[]   // 设备类型（空调/电视/风扇）
  commands: IRCommandDef[]      // 指令定义
  devices: IRDevice[]           // 已配置设备（USB/网络/ADB）
  sequences: IRSequence[]        // 序列（多指令+延时组合）
}
```

---

## 8b. ADB Bridge(`components/AdbBridgeSettings.tsx` 嵌入 Settings)

**职责：** 把本机 adb server 经 SSH 反向隧道暴露给远程 Linux。

原独立导航页迁入 Settings(占用单独页面不划算),以区块形式内嵌:左侧
`AdbBridgeSidebar` = 已保存隧道列表(`data.adbTunnels`,config.yaml 持久化,
运行中绿点);右侧 `AdbBridgePage` = 选中隧道详情(本机 adb server 状态 + 设备
列表 + Linux 用法 + SSH 隧道表单 + 建立/断开 + 保存配置)。配置对象与运行态分离。

---

## 9. 插件系统（main.cjs 内联）

**职责：** 插件发现、加载、启用/禁用、隔离子进程管理

```
~/.seelelink/plugins/<id>/
├── plugin.json   // id, name, version, type, entry
└── index.js     // 插件入口

main.cjs 插件管理 {
  plugins: Map<id, LoadedPlugin>
  pluginProcesses: Map<id, ChildProcess>
  enabledPlugins: Set<id>
  discover()      // 扫描插件目录
  load(id)        // 主进程动态 import + 子进程运行
  enable(id)      // 写入 config.yaml data.plugins
  disable(id)     // 从 config.yaml data.plugins 移除
}
```

> 子进程使用 `spawn(process.execPath, [entry], { env: { ELECTRON_RUN_AS_NODE: '1' } })`，
> 因为打包版不附带独立 `node` 二进制。

---

## 10. CLI

当前仓库**没有** `src/cli/`，也没有 `uc` 命令；`package.json` 未声明 `bin`。
如需 CLI，建议单独新增 `scripts/cli.cjs` 并通过 WebBridge/Control API 连接运行中的 SeeleLink。

---

## 11. 配置文件路径

> 2026-09 起配置收口到单一 `config.yaml`(设置 + 连接 + 用户数据都在一个文件,应用更新不动它)。
> 旧的 `config.json` / `connections.json` / `commands.json` / `ir-data.json` 仅首次运行时一次性迁移,之后不再读写。

| 键 | 路径 |
|----|------|
| 配置目录 | `~/.seelelink/` |
| **统一配置** | `~/.seelelink/config.yaml` — `settings`(应用设置)+ `connections`(连接,密码 AES-256-GCM 加密)+ `data`(`commands` / `ir` / `plugins` / `adbTunnels` / `serialPresets` 命名空间) |
| electron.log | `~/.seelelink/electron.log` |
| debug.log | `~/.seelelink/debug.log` |
| 会话日志 | `~/.seelelink/logs/<Type>/` |
| 统一工作区 | `~/.seelelink/workspace/`(logs / ftp / tmp / screenshots 子目录,可独立配置) |
| 插件目录 | `~/.seelelink/plugins/<id>/` |
