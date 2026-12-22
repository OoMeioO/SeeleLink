# SeeleLink 架构文档

## 1. 系统架构总览

```
┌─────────────────────────────────────────────────────────────────────┐
│                          用户空间                                     │
│                    Electron Renderer Process                          │
│                  (React 18 + TypeScript + Vite)                     │
│                                                                     │
│  ┌──────────────┐  ┌─────────────────────────┐  ┌─────────────────┐  │
│  │   App.tsx    │  │  TerminalPanel + Core  │  │ AndroidPage    │  │
│  │  (主组件)    │  │  + xterm.js            │  │ IRPage         │  │
│  └──────┬───────┘  └──────────┬────────────┘  └───────┬────────┘  │
│         │                       │                        │            │
│         └─────────── window.electronAPI ─────────────────┘            │
│                            │ contextBridge (preload.js)              │
└────────────────────────────┼──────────────────────────────────────────┘
                             │ IPC (invoke / send / on)
┌────────────────────────────┼──────────────────────────────────────────┐
│                            │ Electron Main Process                    │
│  ┌─────────────────────────┴─────────────────────────────────────┐  │
│  │              main.cjs — IPC Router + 连接池                     │  │
│  │  sshConnections / psConnections / cmdConnections /            │  │
│  │  serialConnections / wsConnections / androidConnections        │  │
│  └────────────────────────┬────────────────────────────────────────┘  │
│                           │                                          │
│  ┌────────────────────────┴─────────────────────────────────────┐  │
│  │              Protocol Adapters (main process)                    │  │
│  │  ssh2 / node-pty / serialport / ws / adb (spawn)              │  │
│  └────────────────────────┬─────────────────────────────────────┘  │
│                           │                                          │
│  ┌────────────────────────┴──────────────────────────────┐         │
│  │  electron/platform/ — 平台控制层                        │         │
│  │  WindowsControl.cjs (Win32 GDI/user32)                │         │
│  │  LinuxControl.cjs (xdotool, 有限实现)                  │         │
│  │  DarwinControl.cjs (AppleScript/cliclick/screencapture)│         │
│  └────────────────────────────────────────────────────────┘         │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │  Control API Server (TCP JSON)  ← 端口 9380               │    │
│  │  MCP Server (HTTP+SSE)          ← 端口 9381               │    │
│  └─────────────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────────────┘
```

## 2. IPC 通信模型

```
用户键盘输入
      │
      ▼
TerminalCore (xterm.js)
      │ __terminalPanelInput(tabId, data)
      ▼
TerminalPanel ──► adapter.send(data)
      │                   │
      ▼                   ▼
window.electronAPI ◄── ipcRenderer.invoke
      │
      ▼
preload.js ────────────► ipcMain.handle
      │
      ▼
main.cjs ──────────────► ssh2 stream.write / node-pty write / serialport write / ws.send
      │
      │  stream.on('data')
      │  webContents.send(channel, data)
      │
      ▼
preload.js ────────────► onSshData callback
      │
      ▼
TerminalPanel ──► handle.write(data)
      │
      ▼
TerminalCore ──► xterm.js 渲染
```

## 2.1 Renderer 弹层原语（`src/ui/components/ui/`）

```
OverlayRoot（App 根容器内，兼容 Web UI 的 CSS zoom）
  └── Modal（portal / 遮罩 / 焦点陷阱 / ARIA / z-index 栈 / scroll lock）
        ├── FormDialog      表单：遮罩不关闭，dirty 时 Esc/X/Cancel 二次确认
        ├── ConfirmDialog   确认：遮罩/Esc = 取消，默认焦点“取消”
        ├── PromptDialog    单输入：替代 window.prompt
        └── Modal           信息/选择：显式 closeOnBackdrop / closeOnEscape
```

- 菜单/右键菜单/折叠面板不属于 Modal，不加 focus trap。
- 所有弹窗通过 `OverlayRoot` 渲染，禁止在组件内手写 `position:fixed` 遮罩。
- 全局快捷键（Ctrl+N、Ctrl+F、Ctrl+Tab，以及平台相关的关闭标签快捷键，见 [shortcuts.md](shortcuts.md)）在弹窗打开时由 `hasOpenModal()` 拦截。

## 3. 终端 Tab 渲染架构（Mount-All）

```
TerminalPanel (始终挂载，display:none 切换可见性)
│
├── handleMapRef    Map<tabId, TerminalHandle>
├── adapterMapRef  Map<tabId, ProtocolAdapter>
└── ipcReadyRef    Set<connId>

TerminalCore (tab-1) ── visible: true  ← 当前活跃 Tab
TerminalCore (tab-2) ── visible: false (display:none)
TerminalCore (tab-3) ── visible: false (display:none)
```

> **设计原则：** 所有 TerminalCore 实例同时挂载，通过 CSS `display:none` 切换可见性，避免重复创建/销毁 xterm 实例导致的闪烁和性能开销。

## 4. Protocol Adapter 模式

```
protocols/index.ts — createProtocolAdapter 工厂

interface ProtocolAdapter {
  send(data: string): void;
  disconnect(): void;
}

ssh.ts      ──► ipcRenderer.invoke('ssh:execute', { connId, cmd })
powershell.ts ──► ipcRenderer.invoke('ps:execute', { connId, cmd })
cmd.ts      ──► ipcRenderer.invoke('cmd:execute', { connId, cmd })  # Bash
serial.ts   ──► ipcRenderer.invoke('serial:execute', { connId, data })
websocket.ts ──► ipcRenderer.invoke('ws:send', { connId, data })
```

> **设计原则：** Protocol Adapter 是纯 JS 对象，不依赖 React，通过 IPC 与主进程通信。数据路由由 TerminalPanel 统一管理。

## 5. 主题系统

```
ThemeProvider ──► useTheme() ──► { theme, styles, designTheme, setDesignTheme, availableDesignThemes }
                                        │
                                        ▼
                                  theme: { name, colors: {...}, spacing, radius, font }
                                  colors: { bg, bgSecondary, text, primary, border, success, error, ... }
                                        │
                                        ▼
                                  createStyles(colors) ──► styles object
                                        │
                                        ▼
                                  CSS Variables (generateCSSVariables)
                                        │
                                        ▼
                                  --terminal-bg ──► xterm.js theme (useTerminalTheme)

设计主题 (DesignTheme):
  - 内置主题: Airbnb (dark/light), Linear (dark/light), Stripe (dark/light), Claude (dark/light)
  - 每主题包含 tokens: { colors: {...}, spacing, radius, font }
  - 主题色映射到 theme.colors.primary 等
```

## 6. ControlService 跨平台架构

```
electron/platform/index.cjs ──► createControl({ log })
  │
  ├── MouseControl (move / click / drag / doubleClick)
  ├── KeyboardControl (type / press / pressKeys / copy / paste)
  ├── ScreenCapture (capture / captureRegion / captureWindow)
  └── DebugService (logs / stats / clear / export)

electron/platform/
  │
  ├── WindowsControl.cjs ──► Win32 API (user32.dll, gdi32.dll)
  ├── LinuxControl.cjs ──► xdotool（有限实现，未在 Linux 实测）
  └── DarwinControl.cjs ──► AppleScript + cliclick + screencapture（有限实现）

能力位 features.automation 决定主进程是否放行 control:mouse/keyboard;
macOS 当前为 false，相关命令统一返回“未实现”，屏幕截图仍可用。
IPC 层: main.cjs initControlIPC() ──► ipcMain.handle('control:*')
```

## 7. 插件系统架构

```
~/.seelelink/plugins/<id>/
  ├── plugin.json   (manifest: id, name, version, type, entry)
  └── index.js      (插件入口)

main.cjs 内的插件管理
  │
  ├── 插件发现 (scan ~/.seelelink/plugins/)
  ├── 插件加载 (动态 import 执行 onLoad/onActivate)
  ├── 插件启用/禁用 (config.yaml data.plugins)
  └── 子进程: spawn(process.execPath, [entry], { env: { ELECTRON_RUN_AS_NODE: '1' } })
```

> 注意：当前插件生命周期回调仍在主进程内执行；子进程用于插件运行期任务。
> 打包版没有独立 `node` 二进制，因此子进程必须复用 Electron 可执行文件。

## 8. 数据存储架构

```
~/.seelelink/
  │
  ├── config.yaml        统一配置(settings + connections + data),应用更新不动它
  │     └── connections     连接配置 (AES-256-GCM 加密密码)
  │     └── data.commands   快捷命令
  │     └── data.ir         IR 红外数据(设备/指令/序列)
  │     └── data.adbTunnels ADB Bridge 已保存隧道
  │     └── data.plugins    插件启用/配置
  │
  ├── plugins/<id>/       插件目录
  │     └── plugin-config/
  │
  ├── workspace/          统一工作区(logs / ftp / tmp / screenshots)
  │
  └── logs/<Type>/
        └── <connId>_<timestamp>.log   ANSI 脱色，会话缓冲写入

(旧 config.json / connections.json / commands.json / ir-data.json 仅首次运行时一次性迁移)

内存 (main.cjs)
  │
  ├── sshConnections      Map<connId, ssh2 Client>
  ├── psConnections       Map<connId, node-pty pty>
  ├── cmdConnections      Map<connId, node-pty pty>
  ├── serialConnections   Map<connId, SerialPort>
  └── wsConnections       Map<connId, ws WebSocket>
```

## 9. MCP Server + Control API 外部访问

```
外部客户端 (OpenClaw / Claude Desktop / 脚本)
        │
        ├── TCP ────────────► Control API Server (9380)
        │                        └── JSON 命令路由 (main.cjs handleControlCommand)
        │
        └── HTTP POST/SSE ──► MCP Server (9381)
                                 └── @modelcontextprotocol/sdk
                                       │
                                       ▼
                                 94 工具
                                   │
                                   ├── 连接: ssh/ps/cmd/serial/ws/android
                                   ├── 窗口: capture/click/move/sendKeys
                                   └── 控制: mouse/keyboard/screen
```

## 10. WebBridge + Web UI 多端同步

```
┌─────────────────┐     WebSocket      ┌─────────────────┐
│  浏览器 Web UI   │ ◄───────────────►  │  WebBridge (:9382) │
│  http://:9383   │                    │  (Electron Main)   │
└─────────────────┘                    └────────┬────────┘
                                                │
                                                │ IPC
                                       ┌────────▼────────┐
                                       │  config.yaml      │
                                       │  (共享连接存储)   │
                                       └─────────────────┘

多端同步机制:
1. 连接变更时 → broadcastConnectionsChanged() 通知所有 WebBridge 客户端
2. Web UI 刷新时 → seelelink:connected 事件触发自动重载连接
3. 连接变更通知 → seelelink:connections-changed 事件同步状态
```

| Port | Service | Description |
|------|---------|-------------|
| 9382 | WebBridge | WebSocket relay, browser remote access (default binds `127.0.0.1`; non-loopback requires explicit opt-in + strong token/TLS) |
| 9383 | Web UI | HTTP server, browser UI access |
