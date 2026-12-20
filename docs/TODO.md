# SeeleLink 待办事项

## 高优先级

- [x] Serial 口热插拔检测(2026-11:Serial 页左栏 2s 后台刷新 COM 口,点击 115200 直连)
- [ ] 连接超时自动重连(SSH/WS/Serial 待做;FTP 已完成 30s 保活 + 断线自动重连)
- [x] macOS 适配：平台适配层、zsh、`/dev/cu.*`、arm64+x64 打包、ADB Bridge ssh 发现、原生菜单/红绿灯（2026-12）
- [ ] macOS 真机回归：安装/权限/串口/ADB/FTP/IR/更新（按 [macos.md](macos.md) 清单）
- [ ] **Bash 终端切换清空** — Bash 开启后，切换到 Android/IR 再切换回 Bash，终端显示内容被清空
- [ ] **接口功能验证** — MCP、Control API 各协议功能完整性验证

## 中优先级

- [ ] 终端内搜索功能（Ctrl+F）
- [ ] 连接导入/导出（JSON 格式）
- [ ] 连接分组管理
- [ ] XU 控制

## 低优先级 / 规划中

- [ ] 多语言支持（i18n）
- [ ] 主题自定义
- [ ] 快捷键自定义
- [ ] 插件系统完善

---

## 快捷键平台矩阵(2026-12)

旧版文档假设所有平台共用一套快捷键，`Ctrl+W` / `Ctrl+V` 与终端 readline 冲突。
以下为平台感知后的权威行为，完整说明见 [shortcuts.md](shortcuts.md)。

| 操作 | macOS | Windows / Linux |
|---|---|---|
| 关闭当前终端连接标签(焦点不在终端) | `Cmd+W` | `Ctrl+W` |
| 关闭当前终端连接标签(焦点在终端内) | `Cmd+W` | `Ctrl+Shift+W`(终端外也是别名) |
| 关闭窗口 | `Cmd+Shift+W`(原生菜单) | `Alt+F4` / 窗口按钮 |
| 切换标签 | `Ctrl+Tab` / `Ctrl+Shift+Tab` | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| 聚焦搜索 | `Cmd+F` / `Ctrl+F`(焦点不在终端) | `Ctrl+F`(焦点不在终端) |
| 粘贴到终端 | `Cmd+V`(`Ctrl+V` 为 literal-next) | `Ctrl+V` / `Ctrl+Shift+V` |
| 复制终端选区 | `Cmd+C` / `Ctrl+C` / `Ctrl+Shift+C`(有选区) | `Ctrl+C`(有选区) / `Ctrl+Shift+C` |

- `Ctrl+W` **不会**在所有平台无条件关标签：终端内它留给 shell 的 readline
  delete-word；Windows/Linux 终端内用 `Ctrl+Shift+W`。
- `Ctrl+Tab` / `Ctrl+Shift+Tab` 在捕获阶段处理，焦点在终端内也能连续切换；
  IME 组合期间（`isComposing` / keyCode 229）不处理任何快捷键。
- 关闭标签的作用域是当前终端连接标签；FTP/Android/IR/设备页签由各自页面关闭。
- Windows/Linux 不拦截 `Win+F` / `Win+C` / `Win+V`（交给系统）。

---

## 已完成

### 2026-12 稳定性 / macOS / 安全

- [x] 统一弹层原语：`Modal`/`FormDialog`/`ConfirmDialog`/`PromptDialog` + OverlayRoot/焦点陷阱/dirty guard；迁移 NewConnection、Serial 预设、IR 四个表单、日志删除确认、主题画廊、FTP 新建目录
- [x] FTP 同名下载自动 `(1)(2)` 编号、`.part` 落盘后改名、支持随时取消
- [x] FTP/连接弹窗密码框增加显示/隐藏；未设置下载目录时改用原生目录选择器
- [x] Serial 预设按钮改为全局共享（`data.serialPresets.__global__`），旧配置自动迁移，多标签实时同步
- [x] Serial/IR/新建连接弹窗点击遮罩不再关闭，避免输入丢失
- [x] macOS：ADB Bridge 平台感知 ssh 发现、DarwinControl 修复/门禁、MCP shell 走平台适配、macOS 登录项隐藏启动、原生菜单/红绿灯、arm64+x64 打包与权限描述
- [x] 安全：日志/MCP/Control 返回连接时移除明文密码；MCP CORS/非回环 token 限制；Control API 非回环需显式 opt-in；WebBridge deny 绕过修复
- [x] 修复 `disconnectSerial` 未定义、日志清理 `mtimeMs.getTime()`、`loadConfig` 丢失 `update`、浏览器模式双 WebSocket 连接
- [x] Android Control API/MCP 的 adb 调用改为 `spawn(adbPath, args)`，消除 shell 拼接并适配 mac 路径
- [x] 快捷键平台化：macOS `Cmd+W` 关标签（`Ctrl+W` 保留 readline）；Windows/Linux `Ctrl+W` 仅焦点不在终端时关标签、终端内 `Ctrl+Shift+W`；`Ctrl+Tab` / `Ctrl+Shift+Tab` 捕获阶段连续切换；文档统一 `Cmd+V` / `Ctrl+V`（见 [shortcuts.md](shortcuts.md)）
- [x] MCP 键盘工具与 Control API/WebBridge 共用 `features.automation` 门禁（macOS 所有公共路径返回同一可读错误）；Settings → MCP Server 新增「复制配置」按钮：通过专用 IPC 读取**已保存并运行中**的配置（含重启后仍保留的 token），表单有未保存修改、服务未运行、host/port 无效或非回环无 token 时禁用并显示原因；token 相关方法在未认证的 TCP Control API 上被拒绝

### 2026-11 终端复制粘贴 / 文件拖放

- [x] 修复 SSH/PTY 尺寸不同步：首次 fit 早于连接建立，`sshResize` 被丢掉，远端 PTY 停在 80x24；长命令/粘贴时 readline 按 80 列换行会把 `(base)` 提示符覆盖成 `/713e)`。现在连接建立后会再同步一次尺寸（实测 `stty size` 从 `24 80` → `50 176`）

- [x] 终端 Ctrl+C / Ctrl+V（平台感知）：有选中时 Ctrl+C 复制（无选中保持 SIGINT）；粘贴在 macOS 为 `Cmd+V`（`Ctrl+V` 保留 literal-next），Windows/Linux 为 `Ctrl+V`；`Ctrl+Shift+C/V` 为强制别名；粘贴绕过 bracketed paste，150ms 去重防止 xterm 6 双调用粘贴两遍
- [x] Edit 菜单按焦点上下文工作：聚焦输入框/文本域时复制/粘贴到输入框，焦点在终端时作用于终端
- [x] 文件拖放：拖到输入框/文本域 → 在光标处插入本地绝对路径（支持多文件）；拖到终端 → 粘贴路径；数字/密码/文件选择框自动跳过
- [x] `webUtils.getPathForFile` 通过 preload 暴露，Electron 30+ 稳定取路径

### 2026-11 scrcpy 实时投屏

- [x] Android 页实时投屏：scrcpy 4.1 server（733KB，打进 `resources/scrcpy/`）+ WebCodecs 解码 + canvas；点击/拖拽/滚轮/键盘返控；失败自动回退截图轮询；Web UI（浏览器）同样支持
- [x] `android:stream:start/stop/status/bootstrap/control` 接入 IPC、Control API、WebBridge；退出时同步清理 `adb forward`
- [x] 单测 `tests/unit/scrcpyProtocol.test.ts`（15 项：包头/控制消息/SPS codec string）
- [x] 真机验证：Android 12 TV（1080p）视频 + 点击/方向键；Edge Web UI 同样出画面
- [x] 文档 `docs/scrcpy-streaming.md`（架构/协议/排障/限制）

### 2026-11 稳定性 / 体验修复

- [x] UI 缩放改用 Electron 原生页面缩放（`webContents.setZoomFactor`），修复 80% 底部留空 / 120% 底部被裁
- [x] Android 页面布局：左画面等比完整显示 + 右侧方向键栏，QuickKeys 可折叠
- [x] FTP 页缩放后右侧留空：会话标签容器改 `display:block`，FtpPage 根节点 `width:100%`，任意缩放都撑满主区域
- [x] FTP 地址栏跟随服务器 PWD；粘贴路径（引号/反斜杠/`ftp://` 前缀/重复斜杠）可回车或点「跳转」直接跳转
- [x] FTP 30s 空闲保活 + 断线自动重连（恢复原目录）+ 命令串行队列
- [x] ADB 设备状态改为 adb server `host:track-devices` 推送（即时；断线自动重连，不可用时 1s 轮询兜底）
- [x] ADB 新设备快速发现（侧栏静默刷新）；设备掉线会话立即显示「已断开」并停止刷新，回插自动恢复
- [x] Serial 页左栏后台刷新可用 COM 口，点击直接用 115200 打开会话
- [x] USB 红外小板（PL2303/CH340）自动探测 + 遥控器（方向键/确认/返回/音量等，内置 Android TV/投影仪 键表 + 自定义十六进制帧）
- [x] 页面 keep-alive：FTP/Android/IR/预设/日志改为常驻挂载、只切 `display`（与终端面板一致）。切页不再卸载 FtpPage，FTP 不断线、下载在后台继续、目录/历史/传输记录原样保留；Android 隐藏时暂停截图轮询
- [x] FTP 记住每个会话最后浏览目录，重连/重挂载后自动回到原路径；底部状态栏新增「下载中/上传中」进度指示（点击跳回 FTP 页）
- [x] 进入会话型导航页时自动聚焦最近一个同类会话，避免「页面空白/看起来没了」

### UI/UX

- [x] 多标签页界面
- [x] 深色/浅色主题
- [x] WebSocket 空页面图标居中
- [x] 浅色模式终端黑色边框修复
- [x] Android/IR 按钮文字对比度（白色文字 on 彩色按钮）
- [x] 会话 Tab Bar 高度和 hover 效果优化
- [x] 状态栏（时间、主题、缩放、连接数）
- [x] 窗口截图多模式（auto / foreground / gdi）
- [x] PowerShell/Bash 中文支持（GBK→UTF8 / ConPTY UTF-8）
- [x] 窗口自动化 UI（截图、点击、坐标发现）
- [x] 设计主题系统（Airbnb/Linear/Stripe/Claude 深浅色主题）
- [x] 主题颜色修复（MenuButton/SessionLogSettings/NewConnectionModal/SimpleInput/SimpleSelect/useTerminalTheme）

### 架构

- [x] TerminalPanel mount-all 架构（Tab 切换无闪烁）
- [x] Protocol Adapter 模式（IPC 调用与 React 解耦）
- [x] 主题感知 xterm（CSS `--terminal-bg` 跟随亮/暗主题）
- [x] ControlService 跨平台架构（Windows/Linux/macOS）
- [x] MCP Server（@modelcontextprotocol/sdk）
- [x] node-pty 懒加载优化
- [x] SSH/WebSocket 自动重连
- [x] 连接健康检查和 API 限流
- [x] 会话日志自动保存（ANSI 脱色，缓冲写入）

### 安全

- [x] Control API 模板注入漏洞修复
- [x] ADB 命令注入（改为 `spawn(adbPath, args)` + `sanitizeDeviceId`）
- [x] Android keycode 范围校验（0-255）
- [x] Shell 环境变量最小化（插件子进程只传必要 env）
- [x] 密码 AES-256-GCM 加密存储
- [x] IPC handler 空值校验
- [x] `ELECTRON_RUN_AS_NODE` 启动脚本修复
- [x] IPC 监听器防重复注册（removeAllListeners）

### 核心功能

- [x] SSH 连接
- [x] Serial 串口连接
- [x] PowerShell 连接
- [x] Bash 连接
- [x] WebSocket 连接
- [x] Android ADB 控制（WiFi ADB / USB）
- [x] 红外控制框架（设备/指令/序列）
