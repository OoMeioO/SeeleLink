# MCP Server Reference

> **Last updated:** 2026-12-06 (内容与代码有出入,以"与代码对齐说明"为准)
> **Port:** `9381` (HTTP + SSE)
> **Protocol:** JSON-RPC 2.0 over HTTP POST

## 与代码对齐说明(2026-12-06)

- **权威工具清单**:`docs/generated-api-inventory.md`(由 `node scripts/gen-api-inventory.cjs` 重新生成),覆盖全部 MCP 工具(当前 **163** 个)。
- **本文下方表格是旧版常用工具表,不是完整清单**;缺失/改名以 `generated-api-inventory.md` 为准。
- **改名/更正**:串口执行工具实际为 `serial_send`(文档写作 serial_execute);任意 adb 工具为 `exec_adb`(文档写作 android_execute_adb);截图工具为 `android_screenshot` 等。
- **仍未注册**:`window_get_debug_state`、`control_screen_capture_and_save`、`app_get_theme/app_set_theme/app_get_zoom/app_set_zoom/app_get_color_scheme/app_set_color_scheme` 等未注册,调用会返回 `Unknown tool`(不要按本表使用)。
- **新增读输出工具**:`ps_read_output` / `cmd_read_output` / `ssh_read_output` / `serial_read_output` / `ws_read_output`(执行命令后用它们取回终端输出),以及 `window_bounds` / `window_switch_tab` / `android_*` 9 条 / `app_open_and_connect` / `app_debug_iframes`。
- **新增设备 Agent 工具**:`device_list` / `device_status` / `device_command` / `device_display_image` / `device_display_plug` / `device_udisk_mount` / `device_udisk_eject` / `device_serial_list|open|write|close` / `device_ftp_list`。
- **新增 FTP 工具**:`ftp_connect/list/pwd/cwd/mkdir/delete/upload/download/cancel/disconnect`。
- **新增投屏 / IR / ADB Bridge**:`android_stream_start|stop|status|control`、`irboard_list|connect|send|send_raw|disconnect`、`adb_bridge_status|start_server|start|stop|tunnel_status`。
- **新增设置与运维**:`web_bridge_*`、`log_session_*`、`presets_list|get`、`startup_get|set_config`、`update_get_state|check|download|install`、`adb_get_status`、`app_get_capabilities`、`app_save_connection|app_delete_connection`、`control_mouse_double_click`、`control_debug_get_logs|get_stats|clear`、`control_platform_info`、`android_get_local_ip_for_target`、`shell_show_item_in_folder`、`window_is_fullscreen`、`window_hide`。
- **鉴权**:设置 `mcpApi.token` 后,所有请求(除 `/health`)需带 `Authorization: Bearer <token>`;绑定非回环地址时**必须**配置 token。未设置 token 的 MCP 仅允许回环地址,且浏览器 Origin 仅允许 localhost/127.0.0.1。token 经 Electron `safeStorage` 加密存储(`safe:v1:` blob),`mcp_api_get_config` / `mcpApi:getConfig` 只返回 `tokenSet`;`mcpApi:getCopyConfig`(Copy Config)是显式一次性 reveal,在 TCP 无认证通道上拒绝。
- **日志/凭据(A-03 / D-01 / D-02)**:MCP 工具调用日志脱敏 token/password/`data`/`payload`/`command`/`cmd`/`text`/`script`/`query` 等字段,URL 查询参数值统一掩码;连接密码/设备 token 同样存于 OS 密钥库;`config.yaml` `0600`、目录 `0700`;会话日志默认只记录元数据与长度(`log.transcript:false`),显式开启后仅写脱敏内容。
- **Device Agent 工具(C-01 / R2-02 / R2-04)**:`device_*` 工具与网络串口共用 tailnet/白名单/配对策略(默认 `requirePaired:true`,支持双栈 IPv4/IPv6 ULA;MagicDNS 解析后固定已验证 IP,peer 仅配置 `dnsName` 会被拒绝)。既有 LAN Device Agent 需显式 opt-in:`settings.device.allowLocalNetwork:true` + `device.lanAllowlist`(侧栏可手动添加/信任私网设备,仅允许私网 LAN IPv4);Device Agent 客户端支持 `tls`(https/wss + 证书校验/自定义 CA)。`android_scan_network` 默认禁止隐式 `/24` 扫描,需 `targetIp` 或显式 `allowSubnetScan:true`。
- **WebBridge 跨通道**:MCP 工具 `web_bridge_*` 仍受 MCP 自身鉴权保护;反向(WebBridge 客户端调用 `mcpApi:*`)中 `getCopyConfig/setConfig/restart` 已被拒绝,仅只读 `mcpApi:getConfig/findAvailablePort` 允许浏览器设置页展示(只读)。
- **默认关闭**:`mcpApi.enabled` 默认 `false`,需在 Settings → MCP Server 勾选启用(或直接编辑 `~/.seelelink/config.yaml` 的 `settings.mcpApi`)。
- **macOS**:鼠标/键盘自动化工具返回 `当前平台未实现桌面自动化`;这是**设计如此**(`features.automation=false`)。MCP 键盘工具与 Control API 共用同一个能力门禁(D-4),不会绕过。截图类工具仍可用。

## Overview

SeeleLink acts as an MCP (Model Context Protocol) server, allowing AI tools like OpenClaw and Claude Desktop to call its tools via MCP.

**Endpoint:** `http://127.0.0.1:9381/mcp` (Streamable HTTP; canonical client URL).
The server also accepts JSON-RPC POSTs on `/` for legacy clients.
**Health:** `http://127.0.0.1:9381/health`

## Configuration

### Enable MCP Server

1. 打开 SeeleLink → Settings → MCP Server
2. 勾选「启用」,填写 host / port(默认 `127.0.0.1:9381`)与可选 token
3. 点「保存」(保存即重启生效,另有「重启服务」按钮)
4. 也可直接编辑 `~/.seelelink/config.yaml` 的 `settings.mcpApi`

### OpenClaw Configuration

Add to `~/.openclaw/config.json`:

```json
{
  "mcpServers": {
    "SeeleLink": {
      "url": "http://127.0.0.1:9381/mcp"
    }
  }
}
```

If the MCP server has a token configured, add an `Authorization` header:

```json
{
  "mcpServers": {
    "SeeleLink": {
      "url": "http://127.0.0.1:9381/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Or use **Settings → MCP Server → 复制配置** (Copy Config) to copy the
persisted/running server config as a ready-to-paste `mcpServers` snippet. The
control is disabled with a visible reason when:

- MCP is not enabled;
- the MCP server is not currently listening (for example after a failed restart);
- the editable form has unsaved changes (save first so the JSON matches the
  running server);
- the host is invalid or the port is not an integer in 1-65535; or
- the host is non-loopback and no token is configured (the server refuses to
  bind non-loopback without a token).

The snippet includes `Authorization: Bearer <token>` when a token is persisted;
the token is never returned by the broad `mcpApi:getConfig` path and is not
exposed over the unauthenticated TCP Control API. MCP tool-call logs redact
token/password-like fields, so `mcp_api_set_config` never writes the token to
`electron.log`/`debug.log` or stdout.

Saving validates the host/port before applying. Port `0` is rejected (it is not
silently replaced with 9381). If an enabled server fails to bind (for example
the port is already in use), Save returns an error and the server is reported
as not listening; Copy Config stays disabled until a restart succeeds.

---

## MCP Tools (96 total)

Tools use `snake_case` naming. Arguments are passed as an object.

### Session / Connection Management

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `list_connections` | — | `[{type,id},...]` | List active connections |
| `ps_connect` | `{id:string}` | — | Connect PowerShell session |
| `ps_execute` | `{id,command}` | string | Execute PowerShell command |
| `ps_disconnect` | `{id}` | — | Disconnect PowerShell |
| `cmd_connect` | `{id}` | — | Connect CMD/Bash session |
| `cmd_execute` | `{id,command}` | string | Execute CMD/Bash command |
| `cmd_disconnect` | `{id}` | — | Disconnect CMD/Bash |
| `ssh_connect` | `{id,host,username,password}` | — | Connect SSH |
| `ssh_execute` | `{id,command}` | string | Execute SSH command |
| `ssh_disconnect` | `{id}` | — | Disconnect SSH |
| `serial_connect` | `{id,port?,baudRate?,allowProbe?,transport?,host?,tcpPort?,device?,tls?,reconnect?}` | — | Connect local serial (default `transport:'local'`, legacy `port` payload unchanged), tailnet TCP bridge (`transport:'tcp'`), or tailnet Device Agent (`transport:'agent'`, default port 9400; `device` optional, token from OS keychain via Authorization header). Only `100.64.0.0/10` / MagicDNS `*.ts.net`, rejects loopback/link-local/cloud-metadata/public. Shared ports require the same baud; auto baud probing requires `allowProbe:true` (or `settings.serial.autoProbe=true`) |
| `serial_status` | `{id?}` | JSON | Structured serial connection status (`state` idle/connecting/ready/reconnecting/closed/error, transport, endpoint, device, reconnectAttempt/nextRetryMs, sanitized lastError; never includes tokens) |
| `serial_send` | `{id,data,newline?}` | string | Send data to serial (also works for `transport:'tcp'` / `'agent'`) |
| `serial_disconnect` | `{id}` | — | Disconnect serial |
| `serial_list` | — | `string[]` | List local COM ports |
| `ws_connect` | `{id,url}` | — | Connect WebSocket |
| `ws_send` | `{id,data}` | — | Send to WebSocket |
| `ws_disconnect` | `{id}` | — | Disconnect WebSocket |

### Window Control (SeeleLink app)

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `window_minimize` | — | — | Minimize window |
| `window_maximize` | — | — | Maximize/restore window |
| `window_close` | — | — | Close window (closes app) |
| `window_is_maximized` | — | `boolean` | Check if maximized |
| `window_start_debug` | — | — | Start debug mode |
| `window_stop_debug` | — | — | Stop debug mode |
| `window_get_debug_state` | — | object | Get debug state |
| `window_capture` | — | `{png}` | Capture window as PNG |
| `window_click` | `{x,y,button?}` | `{absX,absY}` | Click at window-relative coords |
| `window_move_mouse` | `{x,y}` | `{absX,absY}` | Move cursor to window-relative coords |
| `window_send_keys` | `{keys:string[]}` | — | Send keys (e.g. `["Ctrl","a"]`) |
| `window_capture_get_config` | — | `{mode}` | Get capture config |
| `window_capture_set_config` | `{mode}` | — | Set capture mode |

> **App-scoped note:** `window_send_keys` injects keys only into SeeleLink's own
> window via `webContents.sendInputEvent`. It is not OS-level automation and is
> not gated by `features.automation` (unlike `control_keyboard_*`).

### Mouse Control (absolute screen coordinates)

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `control_mouse_position` | — | `{x,y}` | Get cursor position |
| `control_mouse_move` | `{x,y}` | — | Move cursor to absolute coords |
| `control_mouse_click` | `{x,y,button?}` | — | Click at absolute coords |
| `control_mouse_doubleclick` | `{x,y}` | — | Double-click |
| `control_mouse_drag` | `{fromX,fromY,toX,toY}` | — | Drag operation |

### Keyboard Control (absolute screen coordinates)

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `control_keyboard_type` | `{text}` | — | Type text |
| `control_keyboard_press` | `{key}` | — | Press single key |
| `control_keyboard_press_keys` | `{keys}` | — | Press key combination |
| `control_keyboard_copy` | — | — | Send Ctrl+C |
| `control_keyboard_paste` | — | — | Send Ctrl+V |
| `control_keyboard_cut` | — | — | Send Ctrl+X |
| `control_keyboard_select_all` | — | — | Send Ctrl+A |

> **Shared gate:** all `control_keyboard_*` tools use the same `features.automation` capability gate as the Control API. On macOS both paths return the readable `当前平台未实现桌面自动化（鼠标/键盘）` error; on Windows both allow the commands. Linux is still a scaffold and currently declares `automation=false`, so it denies them too.

### Screen Capture (full system screen)

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `control_screen_capture` | — | `{base64,width,height,...}` | Full screen capture |
| `control_screen_capture_region` | `{x,y,width,height}` | `{base64,...}` | Capture region |
| `control_screen_capture_window` | `{bounds:{x,y,w,h}}` | `{base64,...}` | Capture window region |
| `control_screen_capture_and_save` | `{path,format?}` | — | Save to file |
| `control_screen_list` | — | `Screen[]` | List all screens |
| `control_screen_bring_to_foreground` | — | — | Bring window to front |

### Debug Log

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `control_debug_get_logs` | `{filter?}` | `Log[]` | Get recent logs |
| `control_debug_get_stats` | — | `{total,counts}` | Get log stats |
| `control_debug_clear` | — | — | Clear logs |
| `control_debug_set_level` | `{level}` | — | Set log level |
| `control_debug_export` | `{format?}` | string | Export logs |

### Android

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `android_devices` | — | `{devices:[],error?}` | List ADB devices |
| `android_scan_network` | `{timeout?}` | `Device[]` | Scan for Android devices |
| `android_get_local_ip` | — | string | Get local IP address |
| `android_get_local_ip_for_target` | `{targetIp}` | string | Get local IP for target |
| `android_execute_adb` | `{args}` | string | Execute ADB command |
| `android_adb_screenshot` | `{deviceId?}` | `{base64}` | Take ADB screenshot |

### App State

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `app_get_state` | — | object | Get app state |
| `app_get_info` | — | object | Get app metadata |
| `app_get_connections` | — | `SavedConn[]` | Get saved connections |
| `app_send_text` | `{text}` | — | Send text to focused terminal |
| `app_focus_tab` | `{tabId}` | — | Focus a tab |
| `app_get_focus` | — | object | Get focus info |
| `app_get_theme` | — | string | Get current theme |
| `app_set_theme` | `{theme}` | — | Set theme (`dark`\|`light`) |
| `app_get_zoom` | — | number | Get zoom level |
| `app_set_zoom` | `{zoom}` | — | Set zoom (percent) |
| `app_get_color_scheme` | — | string | Get color scheme |
| `app_set_color_scheme` | `{scheme}` | — | Set color scheme |
| `app_save_connection` | `{connection}` | — | Save a connection |
| `app_delete_connection` | `{id}` | — | Delete a connection |

### Config

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `control_api_get_config` | — | object | Get Control API config |
| `control_api_set_config` | `{config}` | — | Set Control API config |
| `control_api_find_available_port` | `{host}` | `{port}` | Find available port |
| `mcp_api_get_config` | — | object | Get MCP config |
| `mcp_api_set_config` | `{config}` | — | Set MCP config |
| `mcp_api_find_available_port` | `{host}` | `{port}` | Find available port |

### Session Log

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `log_get_config` | — | object | Get log config |
| `log_set_config` | `{enabled?,path?}` | — | Set log config |
| `log_get_dir` | — | string | Get log directory |
| `log_open_folder` | — | — | Open log folder |

### Plugin

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `plugin_list` | — | `Plugin[]` | List all plugins |
| `plugin_get` | `{pluginId}` | `Plugin\|null` | Get plugin info |
| `plugin_enable` | `{pluginId}` | — | Enable a plugin |
| `plugin_disable` | `{pluginId}` | — | Disable a plugin |
| `plugin_uninstall` | `{pluginId}` | — | Uninstall a plugin |
| `plugin_open_folder` | — | — | Open plugin folder |

### Dialog

| Tool | Arguments | Returns | Description |
|------|-----------|--------|------------|
| `dialog_open_directory` | — | `string\|null` | Open directory picker |

---

## JSON-RPC 2.0 Format

### Request (POST)

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "window_get_bounds",
    "arguments": {}
  }
}
```

### Response

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [{ "type": "text", "text": "..." }]
  }
}
```

### Error

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "error": { "code": -32600, "message": "Invalid request" }
}
```

---

## Health Check

```bash
curl http://127.0.0.1:9381/health
# -> {"status":"ok"}
```

---

## cURL Examples

```bash
# Health check
curl http://127.0.0.1:9381/health

# List tools
curl -X POST http://127.0.0.1:9381/ \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# Call a tool
curl -X POST http://127.0.0.1:9381/ \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"window_is_maximized","arguments":{}}}'
```

---

## OpenClaw Usage

```javascript
// Window control
const bounds = await mcpSeeleLink.window_get_bounds();
await mcpSeeleLink.window_click({ x: 80, y: 50 });

// Mouse automation
await mcpSeeleLink.control_mouse_click({ x: 100, y: 100 });

// SSH
await mcpSeeleLink.ssh_connect({ id: 'prod', host: '192.0.2.10', username: 'admin', password: '<password>' });
const result = await mcpSeeleLink.ssh_execute({ id: 'prod', command: 'ls -la' });
```
