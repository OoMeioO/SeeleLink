# 扩展功能:ADB Bridge · 操作预设 · 日志会话 · FTP · ADB 实时状态

这些功能此前在文档中缺失,统一补述。相关实现分布在 `electron/adb-bridge.cjs`、`electron/presets.cjs`、`electron/log-session.cjs`、`electron/ftp-ipc.cjs`。

## ADB 实时状态(标题栏徽标)

主进程每 3 秒轮询 `adb devices`,把设备列表广播到 UI(桌面端走主进程 IPC,浏览器端退化为轮询)。标题栏右侧显示已连接设备数。

- Control API:`adb:getStatus`(快照);MCP:`android_devices`。
- 依赖 PATH 中的 `adb`;缺失时仅记录警告,不影响其他功能。

## ADB Bridge(ADB 反向隧道)

`adb-bridge.cjs` 把本机 adb server 经 **SSH 反向隧道**暴露给远程 Linux(调试机/面板机
`adb devices` / Android Studio 直接看到 Windows 上的设备)。UI 在 **Settings → ADB Bridge**。

| 命令 | 说明 |
|---|---|
| `adb-bridge:status` | 本机 adb server 状态 + 设备列表 |
| `adb-bridge:start-server` | 确保 adb server 运行 |
| `adb-bridge:start` | 建立 SSH 反向隧道(`ssh -R bindPort:127.0.0.1:5037`) |
| `adb-bridge:stop` | 停止隧道 |
| `adb-bridge:tunnel-status` | 隧道运行详情 |
| `adb-bridge:list-tunnels` / `save-tunnel` / `delete-tunnel` | 已保存隧道配置(`config.yaml` 的 `data.adbTunnels`,持久化) |

隧道配置(主机/用户/SSH 端口/绑定端口/私钥)与运行态分离:配置对象存
`data.adbTunnels`,应用重启后仍在;运行中的隧道在列表显示绿点,可保存/删除。

## 操作预设(Presets)

`electron/presets.cjs` + `electron/presets/*.json`:把"操作手法"固化为可复用步骤,支持多通道变体(adb/serial/ssh),步骤里可做变量替换,执行时逐条下发并回显。

- Control API:`presets:list` / `presets:get`。
- UI:顶部标签 **操作预设**(左侧预设列表 + 右侧步骤预览/执行输出)。
- 预设可放 `~/.seelelink/plugins/<id>/presets/*.json` 随插件分发。

## 日志会话(Log Sessions)

`electron/log-session.cjs`:SSH/Serial/PS/Bash/WS 自动会话日志,落盘到 `~/.seelelink/logs/<Type>/`。

- 配额:单文件滚动 + 总配额(默认 500MB)LRU 清理;UI LogSessions 页按设备分组、配额进度条超 85% 变红、删除二次确认。
- Control API:`log-session:start/stop/list/cleanup/delete/open/config`;MCP:`log_get_config/log_set_config/log_get_dir/log_open_folder`。
- 日志按连接自动建立(`logId` 与连接绑定);预设里的 logcat 步骤可对 Android 做定向抓取。

## FTP 客户端

`electron/ftp-ipc.cjs`:零依赖内置 FTP 客户端(不支持 TLS)。

- Control API:`ftp:connect/list/pwd/cwd/mkdir/delete/upload/download/disconnect`。
- MCP:`ftp_*` 系列工具。
- UI:页面标签 **FTP**;e2e 测试见 `tests/ftp-e2e.cjs`(自带迷你 FTP 服务器,验证二进制完整性)。