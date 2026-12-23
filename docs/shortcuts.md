# 快捷键平台矩阵（Shortcuts）

> 最后更新：2026-12-20（快捷键 / 剪贴板缺陷修复 D-1 / D-2 / D-3）
>
> 旧版文档假设所有平台共用一套快捷键，导致 `Ctrl+W` / `Ctrl+V` 与终端
> readline 冲突。下表是平台感知后的权威行为；实现见
> `src/ui/shortcuts.ts` 与 `src/ui/terminal/core/TerminalCore.tsx`。

## 1. 标签 / 搜索

| 操作 | macOS | Windows / Linux |
|---|---|---|
| 关闭当前终端连接标签（焦点不在终端） | `Cmd+W` | `Ctrl+W` |
| 关闭当前终端连接标签（焦点在终端内） | `Cmd+W` | `Ctrl+Shift+W` |
| 关闭窗口 | `Cmd+Shift+W`（原生菜单） | `Alt+F4` / 窗口按钮 |
| 下一个标签 | `Ctrl+Tab` | `Ctrl+Tab` |
| 上一个标签 | `Ctrl+Shift+Tab` | `Ctrl+Shift+Tab` |
| 聚焦搜索 / Omni 命令面板 | `Cmd+F` / `Ctrl+F`（焦点不在终端；Omni 聚焦侧栏搜索，侧栏不可用时打开命令面板） | `Ctrl+F`（焦点不在终端；同上） |
| 新建连接 | `Cmd+N` / `Ctrl+N` | `Ctrl+N` |

关键点：

- **`Ctrl+W` 不会在所有平台无条件关闭标签。** 终端内它必须留给 shell 的
  readline `delete-word`（`0x17`）。
- macOS 用 `Cmd+W` 关闭标签，终端内也生效；`Ctrl+W` 仍然发给 shell。
- Windows/Linux 的 `Ctrl+W` 只在焦点不在终端时关闭标签；终端内用
  `Ctrl+Shift+W`。`Ctrl+Shift+W` 也是焦点在终端外时的别名，行为一致。
- 关闭标签的作用域是**当前终端连接标签**（`activeConnTabId`）；FTP /
  Android / IR / 设备页签由各自页面关闭，不在本快捷键范围内。
- `Cmd+Shift+W` 仍然是 macOS 原生「关闭窗口」菜单项，不用于关标签。
- `Ctrl+Tab` / `Ctrl+Shift+Tab` 在**捕获阶段**处理，焦点在 `.xterm` 内也会
  连续切换；不会把按键交给终端。macOS 的 `Cmd+Tab` 属于系统应用切换器，
  应用不拦截。
- **IME 组合期间不处理任何快捷键**（`KeyboardEvent.isComposing` 或
  keyCode 229）：避免中文/日文输入时 `Ctrl+Tab` 切标签并丢失组合串。
- Windows/Linux 不拦截 `Win+F`；macOS 的 `Cmd+F` 与 `Ctrl+F` 都可聚焦搜索。
  经典布局聚焦左栏搜索框；Omni 布局聚焦侧栏域搜索框（`omni-domain-search`），
  侧栏隐藏/不可用时打开命令面板（⌘K）。

## 2. 终端复制 / 粘贴

| 操作 | macOS | Windows / Linux |
|---|---|---|
| 粘贴 | `Cmd+V` | `Ctrl+V` |
| 强制粘贴别名 | `Cmd+Shift+V` / `Ctrl+Shift+V` | `Ctrl+Shift+V` |
| 复制选区 | `Cmd+C` / `Ctrl+C` / `Ctrl+Shift+C`（有选区） | `Ctrl+C`（有选区）/ `Ctrl+Shift+C` |
| 无选区 `Ctrl+C` | SIGINT | SIGINT |
| `Ctrl+V` | 终端 literal-next（`0x16`），**不是粘贴** | 粘贴 |
| `Win`/`Super` + `C`/`V` | 不适用 | 不拦截，交给系统（如剪贴板历史） |

关键点：

- macOS 文档统一写 `Cmd+V`；`Ctrl+V` 保留为终端的 literal-next，不改成粘贴。
  `Ctrl+C` 在有选区时仍然复制（无选区为 SIGINT）。
- Windows/Linux 的 `Ctrl+V` 和 `Ctrl+Shift+V` 都粘贴；`Win+V` / `Win+C`
  必须放行给系统，不能被当成 `Ctrl+V` / `Ctrl+C`。
- 粘贴直接调用 `window.__terminalPanelInput` 发给后端，绕过 xterm 的
  bracketed paste 包装，因此不会把 `ESC[200~` / `ESC[201~` 泄漏到 shell。
- xterm 6 会对同一次按键触发两次 handler，代码用 150ms 去重保证只粘贴一次。

## 3. 实现位置

| 行为 | 代码 |
|---|---|
| 平台感知快捷键路由（纯函数，可单测） | `src/ui/shortcuts.ts` |
| 捕获阶段键盘监听、IME 守卫、关闭/切换/搜索动作 | `src/ui/App.tsx`（全局快捷键 effect） |
| 终端复制/粘贴修饰键路由（纯函数，可单测） | `src/ui/terminal/core/clipboardShortcuts.ts` |
| 终端复制/粘贴、bracketed-paste 绕过、150ms 去重 | `src/ui/terminal/core/TerminalCore.tsx` |
| macOS 原生菜单（`Command+,`、`Command+Shift+W`） | `electron/platform/menu-template.cjs` |

## 4. 测试

- `tests/unit/shortcutRouting.test.ts`：用注入的 `platform` 覆盖 macOS /
  Windows / Linux 的关闭标签、`Ctrl+Tab` 切换、搜索、modal 与 IME 拦截。
- `tests/unit/terminalClipboardShortcuts.test.ts`：macOS / Windows / Linux 的
  `Cmd+V` / `Ctrl+V` / `Win+V` / `Win+C` 修饰键路由。
- `tests/electron/followup.e2e.cjs`：真实 Electron 验证 Copy Config 重启
  token、MCP/TCP/WebBridge 门禁、连续正向/反向 `Ctrl+Tab` 与切换后输入、
  macOS 粘贴/关闭标签。真实 IME 会话无法通过 Playwright 注入，E2E 只注入
  合成 composing 事件；IME 守卫本身由 `shortcutRouting` 单测覆盖。
- `tests/unit/mcpConfig.test.ts` / `tests/unit/mcpHostParity.test.ts`：
  MCP `mcpServers` 配置片段、可用性与 renderer/main host 校验一致性。
- Windows/Linux 的 Electron 矩阵仍需在对应平台复跑；本机只验证了纯路由单测，
  **不宣称 Windows/Linux 已完整验证**。
