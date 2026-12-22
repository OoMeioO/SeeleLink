# Control API Reference

> **Last updated:** 2026-12-02 (内容与代码有出入,以"与代码对齐说明"为准)
> **Port:** `9380` (TCP JSON, newline-delimited)

## 与代码对齐说明(2026-12-02)

- **权威命令清单**:`docs/generated-api-inventory.md`(由 `node scripts/gen-api-inventory.cjs` 重新生成),覆盖全部 Control API 命令(当前 **133** 个,含本文未写的 `ps:connect/send`、`ssh:connect/send`、`serial:connect/send`、`ws:connect/send`、全部 **18** 条 android、`terminal:output`、`app:show`、`quit` 等)。
- **本文表格是常用命令子集,不是完整清单**;新增命令请以 `generated-api-inventory.md` 为准。
- **args 双形态**:位置数组 `[x,y]` 与对象 `{x,y}` 均可,各命令内部按需读取。
- **响应语义**:命令失败会让外层返回 `{"ok":false,"error":...}`(不再出现"外层 ok:true、内层 ok:false"的双 ok);`ping` 返回字符串 `"pong"`。
- **截图语义修正**:`control:screen:capture/captureRegion/captureWindow` 基于 **应用窗口** `webContents.capturePage()`,返回 `screen:"app"`(不是系统全屏)。
- `window:eval` 仅开发模式可用。
- **安全**:Control API **默认只绑定 `127.0.0.1` 且没有认证**(本机任意进程可调用,这就是无认证边界);绑定非回环地址需要显式设置 `SEELELINK_ALLOW_REMOTE_CONTROL=1`(不推荐,远程暴露等于把整机控制权交给网络)。`serial:release` 为本地专用高风险命令:远程 Control API(`SEELELINK_ALLOW_REMOTE_CONTROL=1` 且非回环连接)与 WebBridge 默认均拒绝。
- **凭据与日志(A-03 / D-01 / D-02)**:连接密码、WebBridge/MCP token、设备 token 使用 Electron `safeStorage` 加密为 `safe:v1:` blob 存入 `config.yaml`(权限 `0600`/目录 `0700`);密钥库不可用时明确报错,不回退明文。`app:getConnections`、`loadConnections`、`webBridge:getConfig`、`mcpApi:getConfig` 等通用查询只返回 `hasPassword/hasToken/tokenSet`,不返回明文;`mcpApi:getCopyConfig` 为显式一次性 reveal 且 TCP 通道拒绝。日志 sink 统一脱敏(URL userinfo/query、Authorization、token/password/私钥等);会话日志默认只记录元数据与字节长度(`log.transcript:false`),显式开启后写入脱敏内容并受 `retentionDays` 限制;`electron.log`/`debug.log`/会话日志权限均为 `0600`。
- **串口共享与仲裁(B-01/B-02)**:同一物理串口(含别名 `COM3`/`com3`、macOS `/dev/cu.X`/`/dev/tty.X`)只挂一套端口级监听器,按活跃 `connId` 分发;断开一个标签只清理其路由/缓冲/日志,最后一个断开才关闭句柄。共享端口**仅允许相同波特率**,不同波特率明确拒绝(`already open at X baud (requested Y)`)。Serial/IR/波特率探测共用进程内租约仲裁 + OS 级独占锁(`serialport lock:true`,POSIX flock / Windows 独占打开)。自动波特率探测与 IR 探测默认不打开/不写入端口,需显式 opt-in:`serial:connect` 传 `allowProbe:true`(或 `settings.serial.autoProbe:true`),IR 列表传 `probe:true`(或 `settings.serial.irProbe:true`);探测前校验端点,网络端点不走本地 `SerialPort` 探测。
- **Device Agent 与 Android 扫描(C-01/F0-06/F0-07/R2-02/R2-04)**:`device_status`/`device_command`/`device_subscribe` 及 MCP `device_*` 工具统一走 tailnet/白名单/配对策略;MagicDNS 解析一次并校验所有解析地址(支持 IPv4 `100.64.0.0/10` + IPv6 ULA `fd7a:115c:a1e0::/48` 双栈)后固定 IP 连接;`settings.netSerial.requirePaired` 默认 `true`(支持 YAML 字符串 `"true"`/`"false"` 严格解析)。既有 LAN DevicePage 需显式 opt-in:`settings.device.allowLocalNetwork: true` 且目标在 `settings.device.lanAllowlist`(或通过设备侧栏“信任此设备/手动添加”写入);仅允许私网 LAN IPv4,loopback/link-local/云元数据/公网始终拒绝。Device Agent 客户端支持 `device.tls` / 请求级 `tls`(https/wss + 证书校验/自定义 CA;连接固定 IP 时用原主机名做 SNI)。`android:scanNetwork` 不再隐式扫描 `/24`:必须提供 `targetIp` 或显式 `allowSubnetScan:true`;单目标拒绝 loopback/link-local/云元数据/组播/广播。
- **网络串口目标策略(C-01)**:`serial:connect` 新增可选 `transport` 字段(默认 `local`,旧 payload 完全兼容);`transport: 'tcp'`(raw TCP 串口桥)或 `transport: 'agent'`(SeeleLink Device Agent,HTTP/WS 默认 9400)时使用 `host` + `tcpPort`(或 `port: 'host:port'`)。目标仅允许 tailnet:IPv4 `100.64.0.0/10` 或 MagicDNS `*.ts.net`;拒绝 loopback(`127.0.0.0/8`/`::1`/`localhost`)、link-local(`169.254.0.0/16`/`fe80::/10`)、云元数据(`169.254.169.254` 等)、组播/广播、私网 LAN 与公网地址;不做隐式网段扫描。可在 `settings.netSerial` 配置 `allowlist` / `requirePaired` + `peers` 进一步收紧;手动配对通过 `netSerial:pair`(本地专用,支持 tailnet IP 或解析一次并固定 IP 的 MagicDNS)。网络串口跳过本地 `SerialPort`/自动波特率探测。
- **Device Agent 传输(phase 2)**:`transport:'agent'` 走修复后的 Device Agent 协议:`GET /api/status` 握手 + WS `/ws`(Authorization: Bearer header,禁止 query token),串口参数 8N1 + 显式 `baudRate`,可选 `device`(默认使用 Agent 上报的第一个 allowlist 串口)。支持 WS ping/pong 心跳、超时、指数退避+抖动重连(默认最多 10 次,`reconnect:false` 可关闭)、二进制帧、单帧/单次写/待确认写/背压上限;状态机 `idle → connecting → ready → reconnecting → closed/error`,通过 `serial:status` / `serial:state` 与事件 `serial:state:<connId>` 暴露。token 从 OS 密钥库读取(或请求内临时提供),绝不写入 URL/日志/响应。默认明文(依赖 tailnet WireGuard);可选 `tls:true`(https/wss,默认校验证书)。`device` 可填 `/dev/serial/by-id/...` 别名:客户端用 Agent 在 `device:serial:open` 返回的真实设备路径(realpath)过滤 RX 数据并暴露为 `device`(原请求路径在 `requestedDevice`),重连仍按请求别名重新打开;`serial:closed` 事件(空闲/TTL 到期、热拔、读线程异常)会触发自动重连并重新 `device:serial:open`,写失败等异步错误会反映到 `serial:send`/`serial:execute` 返回(网络传输走可等待写确认)。
- **Tailnet 配对/发现**:`netSerial:list` 返回当前 `requirePaired/allowlist/peers`;`netSerial:pair` / `netSerial:unpair` 显式增删配对 peer(仅本地 IPC/Control API,WebBridge/远程拒绝);`netSerial:discover` 只读调用本机 `tailscale status --json` 返回候选 peer(CLI 缺失/未登录/畸形 JSON 回退手动输入,不自动连接、不扫描网络;仅本地)。

## Overview

The Control API is a TCP JSON server that allows external programs to fully control SeeleLink. It listens on `127.0.0.1:9380` by default (configurable via Settings).

**Protocol:** JSON over TCP, one JSON object per line (newline-terminated)

**Request format:**
```json
{"cmd":"command:name","args":[arg1,arg2]}
```

**Response format:**
```json
{"ok":true,"result":<value>}   // Success
{"ok":false,"error":"message"} // Error
```

---

## Command Reference

### Session

| Command | Args | Description |
|---------|------|-------------|
| `ping` | — | Test connection, returns `"pong"` |
| `status` | — | Get all connection statuses `{ssh:[...],ps:[...],cmd:[...]}` |
| `health` | — | Health check, returns `{timestamp}` |
| `list` | — | List active connections `[{type,id},...]` |

### Platform Control

| Command | Args | Description |
|---------|------|-------------|
| `control:platform:info` | — | Platform info `{type:"windows\|linux\|darwin",...}` |

### Mouse Control (absolute screen coordinates)

| Command | Args | Description |
|---------|------|-------------|
| `control:mouse:position` | — | Get cursor position `{x,y}` |
| `control:mouse:move` | `[x, y]` | Move cursor to absolute coordinates |
| `control:mouse:click` | `[x, y, button?]` | Click at coordinates (button: `left`\|`right`, default `left`) |
| `control:mouse:doubleClick` | `[x, y]` | Double-click at coordinates |
| `control:mouse:drag` | `[fromX, fromY, toX, toY]` | Drag from one position to another |

### Keyboard Control (absolute screen coordinates)

| Command | Args | Description |
|---------|------|-------------|
| `control:keyboard:type` | `[text]` | Type text string (max 1000 chars) |
| `control:keyboard:press` | `[key]` | Press a single key (`Enter`, `Escape`, `Tab`, `Backspace`, `Delete`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `PageUp`, `PageDown`) |
| `control:keyboard:pressKeys` | `[[key1,key2,...]]` | Press combination keys (e.g. `["Control","A"]`) |
| `control:keyboard:copy` | — | Send Ctrl+C |
| `control:keyboard:paste` | — | Send Ctrl+V |
| `control:keyboard:cut` | — | Send Ctrl+X |
| `control:keyboard:selectAll` | — | Send Ctrl+A |

> **Platform support (by design):** macOS reports `features.automation=false`, so every `control:keyboard:*` command returns `{ok:false,error:"当前平台未实现桌面自动化（鼠标/键盘）"}`. This is intentional: the macOS implementation is a limited AppleScript adapter and the Control API refuses to run it. MCP keyboard tools use the same shared capability gate (see [mcp.md](mcp.md)); they do not bypass it. Windows supports these commands; Linux is still a scaffold and currently declares `automation=false` too.

### Screen Capture (full system screen)

| Command | Args | Description |
|---------|------|-------------|
| `control:screen:capture` | — | 截取窗口(capturePage):返回 `{base64,width,height,format:"png",timestamp,screen:"app"}`(与代码对齐:按 app 窗口,非整屏) |
| `control:screen:captureRegion` | `[x, y, width, height]` | Capture a screen region |
| `control:screen:captureWindow` | `[{x,y,width,height}]` | Capture a specific window region |
| `control:screen:captureAndSave` | `[path, format?]` | Save capture to file (`format`: `png`\|`jpg`, default `png`) |
| `control:screen:list` | — | List all screens/displays |
| `control:screen:bringToForeground` | — | Bring SeeleLink window to foreground |

### Debug Log

| Command | Args | Description |
|---------|------|-------------|
| `control:debug:getLogs` | `[{level?}]` | Get recent logs (optional filter by `level`) |
| `control:debug:getStats` | — | Get log statistics `{total,counts:{debug,info,warn,error}}` |
| `control:debug:clear` | — | Clear all logs |
| `control:debug:setLevel` | `[level]` | Set log level (`debug`\|`info`\|`warn`\|`error`) |
| `control:debug:export` | `[format?]` | Export logs (`json`\|`text`, default `json`) |

### Window Control (SeeleLink app window)

| Command | Args | Description |
|---------|------|-------------|
| `window:capture` | — | Capture SeeleLink window as PNG `{png:"<base64>"}` |
| `window:bounds` | — | Get window bounds `{window:{x,y,width,height},content:{x,y,width,height},titleBarOffset}` |
| `window:click` | `[x, y]` | Click at window-relative coordinates |
| `window:moveMouse` | `[x, y]` | Move cursor to window-relative coordinates |
| `window:sendKeys` | `[[key1,key2,...]]` | Send key(s) to the window |
| `window:switchTab` | `[tabId]` | Switch to tab (`ssh`|`serial`|`powershell`|`cmd`|`websocket`|`android`|`ftp`|`ir`|`presets`|`logs`|`settings`) |
| `window:minimize` | — | Minimize the window |
| `window:maximize` | — | Maximize or restore the window |
| `window:isMaximized` | — | Check if window is maximized `{result:true\|false}` |
| `window:startDebug` | — | Start debug mouse/keyboard mode |
| `window:stopDebug` | — | Stop debug mode |
| `window:getBounds` | — | Get window and content bounds (same as `window:bounds`) |

> **App-scoped note:** `window:sendKeys` injects keys only into SeeleLink's own
> window via `webContents.sendInputEvent`. It is not OS-level desktop automation
> and is not gated by `features.automation`. The OS-level `control:keyboard:*`
> commands are gated (macOS denies them by design; see the keyboard section).

### App State (renderer process)

| Command | Args | Description |
|---------|------|-------------|
| `app:getState` | — | Get app state `{tabCount,tabs,[connection info]}` |
| `app:sendText` | `[text]` | Send text to the focused terminal |
| `app:focusTab` | `[tabId]` | Focus a specific tab |
| `app:getFocus` | — | Get focused element info |
| `app:getConnections` | — | Get all saved connections |
| `app:getInfo` | — | Get app info `{version,platform,electron,...}` |

### Control API Config

| Command | Args | Description |
|---------|------|-------------|
| `controlApi:getConfig` | — | Get Control API server config `{enabled,host,port}` |
| `controlApi:setConfig` | `[{enabled,host,port}]` | Set Control API server config |
| `controlApi:findAvailablePort` | `[host]` | Find an available port on host |

### MCP Config

| Command | Args | Description |
|---------|------|-------------|
| `mcpApi:getConfig` | — | Get MCP server config |
| `mcpApi:setConfig` | `[{enabled,host,port}]` | Set MCP server config |
| `mcpApi:findAvailablePort` | `[host]` | Find an available port |

### Session Log

| Command | Args | Description |
|---------|------|-------------|
| `log:getConfig` | — | Get session log config |
| `log:setConfig` | `[{enabled}]` | Set session log config |
| `log:getDir` | — | Get log directory path |
| `log:openFolder` | — | Open log folder in file explorer |

### Window Capture Config

| Command | Args | Description |
|---------|------|-------------|
| `windowCapture:getConfig` | — | Get window capture config `{mode:"auto"\|"foreground"\|"gdi"}` |
| `windowCapture:setConfig` | `[mode]` | Set window capture mode |

### Serial

| Command | Args | Description |
|---------|------|-------------|
| `serial:list` | — | List available COM ports (local SerialPort.list) |
| `serial:connect` | `[{connId,port,baudRate?,transport?,host?,tcpPort?,device?,tls?,reconnect?,token?}]` 或 `[connId,port,baudRate?]` | Connect local serial (default `transport:'local'`), tailnet TCP serial bridge (`transport:'tcp'`), or tailnet Device Agent (`transport:'agent'`, default port 9400; target policy enforced; token from OS keychain or request, header-only) |
| `serial:execute` | `[{connId,data}]` 或 `[connId,data]` | Send data to serial connection |
| `serial:send` | `[{connId,data}]` 或 `[connId,data]` | Send data to serial connection (alias used by MCP/WebBridge) |
| `serial:disconnect` | `[connId]` 或 `[{connId}]` | Disconnect serial connection |
| `serial:detectBaud` | `[{port,force?,allowProbe?}]` 或 `[port]` | Local baud-rate probe (local paths only; denied over WebBridge; requires explicit opt-in `allowProbe:true` or `settings.serial.autoProbe=true`; takes an exclusive arbitration lease and never opens/writes a busy or invalid port) |
| `serial:state` | — | Serial connection state (includes `transport`, `state`, endpoint/device, reconnect/lastError) |
| `serial:status` | `[connId?]` 或 `[{connId?}]` | Structured connection status (`state` idle/connecting/ready/reconnecting/closed/error, transport, endpoint, device, reconnectAttempt/nextRetryMs, sanitized lastError; no tokens). WebBridge filters to the caller's owned connections |
| `serial:release` | `[{port}]` 或 `[port]` | Force-release a stuck local handle (**local-only**; denied over WebBridge/remote Control API) |
| `serial:presets:get/save` | `[{connId}]` / `[connId]` | Serial preset buttons |
| `netSerial:list` | — | Tailnet serial pairing config (`requirePaired`, `allowlist`, `peers`) |
| `netSerial:pair` | `[{host,port?,name?}]` 或 `[host]` | Explicitly pair a tailnet IP / MagicDNS peer (**local-only**; WebBridge/remote Control API denied) |
| `netSerial:unpair` | `[{host}]` 或 `[host]` | Remove a paired peer (**local-only**) |
| `netSerial:discover` | — | Read-only local `tailscale status --json` peer candidates (falls back to manual input; **local-only**; never scans/auto-connects) |

### PowerShell

| Command | Args | Description |
|---------|------|-------------|
| `ps:execute` | `[{connId,cmd}]` | Execute PowerShell command on active session |

### CMD/Bash

| Command | Args | Description |
|---------|------|-------------|
| `cmd:execute` | `[{connId,cmd}]` | Execute CMD/Bash command on active session |
| `cmd:ready` | `[{connId}]` | Check if CMD session is ready |

### SSH

| Command | Args | Description |
|---------|------|-------------|
| `ssh:execute` | `[{connId,cmd}]` | Execute SSH command on active session |

### Android

| Command | Args | Description |
|---------|------|-------------|
| `android:devices` | — | List ADB devices |
| `android:getLocalIp` | — | Get local IP address |
| `android:scanNetwork` | `[{timeout}]` | Scan network for Android devices |
| `android:getLocalIpForTarget` | `[targetIp]` | Get local IP for specific target |

### ADB Execution

| Command | Args | Description |
|---------|------|-------------|
| `exec:adb` | `[[args...]]` | Execute ADB command (e.g. `["devices"]`) |
| `exec:adb:screenshot` | `[deviceId]` | Take screenshot via ADB |

### Plugin

| Command | Args | Description |
|---------|------|-------------|
| `plugin:list` | — | List all plugins `[{id,name,version,type,description,enabled}]` |
| `plugin:get` | `[pluginId]` | Get plugin info by ID |
| `plugin:getDir` | — | Get plugin directory path |
| `plugin:openFolder` | — | Open plugin folder in file explorer |

### IR (Infrared)

| Command | Args | Description |
|---------|------|-------------|
| `ir:load` | — | Load IR configuration |
| `ir:save` | `[data]` | Save IR configuration |

### Dialog

| Command | Args | Description |
|---------|------|-------------|
| `dialog:openDirectory` | — | Open native directory picker (UI interaction) |

---

## Usage Examples

### Node.js

```javascript
const net = require('net');

function sendCommand(cmd, args = []) {
  return new Promise((resolve, reject) => {
    const client = new net.Socket();
    let data = '';
    const timer = setTimeout(() => { client.destroy(); reject(new Error('timeout')); }, 10000);
    client.connect(9380, '127.0.0.1', () => {
      client.write(JSON.stringify({ cmd, args }) + '\n');
    });
    client.on('data', (chunk) => {
      data += chunk.toString();
      const idx = data.indexOf('\n');
      if (idx === -1) return;
      clearTimeout(timer);
      resolve(JSON.parse(data.substring(0, idx)));
    });
    client.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

// Examples:
const r1 = await sendCommand('ping');              // {ok:true, result:"pong"}
const r2 = await sendCommand('control:mouse:position'); // {ok:true, result:{x,y}}
const r3 = await sendCommand('control:screen:capture'); // {ok:true, result:{base64,...}}
const r4 = await sendCommand('plugin:list');       // {ok:true, result:[...]}
```

### PowerShell

```powershell
node -e "const net=require('net');const c=new net.Socket();c.connect(9380,'127.0.0.1',()=>{c.write(JSON.stringify({cmd:'window:bounds'})+'\n');});c.on('data',d=>{console.log(d.toString());c.end();});"
```
