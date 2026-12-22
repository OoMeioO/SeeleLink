# Control API 参考

> **更新时间：** 2026-12-02
> **端口：** `9380`（TCP JSON，换行分隔）
>
> 本文为中文翻译，部分表格可能滞后；**权威命令清单**见 [generated-api-inventory.md](generated-api-inventory.md)（当前 133 条）。
> 截图命令基于应用窗口 `webContents.capturePage()`，返回 `screen:"app"`，不是系统全屏。

## 概述

Control API 是一个 TCP JSON 服务器，允许外部程序完全控制 SeeleLink。默认监听 `127.0.0.1:9380`（可通过设置配置）。

> **安全边界（C-01）**：Control API **无认证**，默认只绑定回环 `127.0.0.1`（本机任意进程均可调用）。绑定非回环地址必须显式设置 `SEELELINK_ALLOW_REMOTE_CONTROL=1`，届时网络上的任意主机都将获得完全控制权，不建议开启。`serial:release` 为本地专用命令，WebBridge 与远程 Control API 默认拒绝。
>
> **Device Agent 与 Android 扫描（C-01/F0-06/F0-07/R2-02/R2-04）**：`device_status`/`device_command`/`device_subscribe` 及 MCP `device_*` 工具统一走 tailnet/白名单/配对策略；MagicDNS 解析一次并校验所有解析地址（支持 IPv4 `100.64.0.0/10` + IPv6 ULA `fd7a:115c:a1e0::/48` 双栈）后固定 IP 连接；`settings.netSerial.requirePaired` 默认 `true`（支持 YAML 字符串 `"true"`/`"false"` 严格解析）。既有 LAN DevicePage 需显式 opt-in：`settings.device.allowLocalNetwork: true` 且目标在 `settings.device.lanAllowlist`（或通过设备侧栏“信任此设备/手动添加”写入）；仅允许私网 LAN IPv4，loopback/link-local/云元数据/公网始终拒绝。Device Agent 客户端支持 `device.tls` / 请求级 `tls`（https/wss + 证书校验/自定义 CA；连接固定 IP 时用原主机名做 SNI）。`android:scanNetwork` 不再隐式扫描 `/24`，必须提供 `targetIp` 或显式 `allowSubnetScan:true`；单目标拒绝 loopback/link-local/云元数据/组播/广播。
>
> **串口共享与仲裁（B-01/B-02）**：同一物理串口（含别名 `COM3`/`com3`、macOS `/dev/cu.X`/`/dev/tty.X`）只挂一套端口级监听器，按活跃 `connId` 分发；断开一个标签只清理其路由/缓冲/日志，最后一个断开才关闭句柄。共享端口仅允许相同波特率，不同波特率明确拒绝。Serial/IR/波特率探测共用进程内租约仲裁 + OS 级独占锁（`serialport lock:true`，POSIX flock / Windows 独占打开）。自动波特率探测与 IR 探测默认不打开/不写入端口，需显式 opt-in（`serial:connect` 的 `allowProbe:true` 或 `settings.serial.autoProbe:true`；IR 列表 `probe:true` 或 `settings.serial.irProbe:true`）；探测前校验端点，网络端点不走本地 `SerialPort` 探测。
>
> **网络串口目标策略**：`serial:connect` 支持可选 `transport`（默认 `local`，旧 payload 兼容）；`transport:'tcp'` 使用 `host` + `tcpPort`（或 `port:'host:port'`），目标仅允许 tailnet（`100.64.0.0/10` 或 MagicDNS `*.ts.net`），拒绝回环/link-local/云元数据/私网 LAN/公网地址；不做隐式网段扫描。可在 `settings.netSerial` 配置 `allowlist` / `requirePaired` + `peers`。
>
> **Device Agent 传输（阶段 2）**：`transport:'agent'` 走修复后的 Device Agent 协议：`GET /api/status` 握手 + WS `/ws`（`Authorization: Bearer` header，禁止 query token），8N1 + 显式 `baudRate`，可选 `device`（默认取 Agent 上报的第一个 allowlist 串口）。支持 WS ping/pong 心跳、超时、指数退避+抖动重连（默认最多 10 次，`reconnect:false` 关闭）、二进制帧、单帧/单次写/待确认写/背压上限；状态机 `idle → connecting → ready → reconnecting → closed/error`，通过 `serial:status` / `serial:state` 与事件 `serial:state:<connId>` 暴露。token 从 OS 密钥库读取（或请求内临时提供），绝不进 URL/日志/响应。默认明文（依赖 tailnet WireGuard）；可选 `tls:true`（https/wss，默认校验证书）。`device` 可填 `/dev/serial/by-id/...` 别名：客户端以 Agent 在 `device:serial:open` 返回的真实设备路径（realpath）过滤 RX 并暴露为 `device`（原请求路径在 `requestedDevice`），重连仍按请求别名重新打开；`serial:closed`（空闲/TTL 到期、热拔、读线程异常）会触发自动重连并重新 `device:serial:open`，异步写失败会反映到 `serial:send`/`serial:execute` 的返回。
>
> **凭据与日志（A-03 / D-01 / D-02）**：连接密码、WebBridge/MCP token、设备 token 由 Electron `safeStorage`（Keychain/DPAPI/libsecret）加密为 `safe:v1:` blob 存入 `config.yaml`（文件 `0600`、目录 `0700`）；密钥库不可用时明确报错，不回退明文。通用配置/连接查询只返回 `hasToken/tokenSet/hasPassword`；`mcpApi:getCopyConfig` 为显式一次性 reveal 且 TCP 拒绝。日志 sink 统一脱敏；会话日志默认只记元数据与字节长度（`log.transcript:false`），显式开启后写脱敏内容并受 `retentionDays` 限制；日志文件 `0600`、目录 `0700`。

**协议：** TCP JSON，每行一个 JSON 对象（换行终止）

**请求格式：**
```json
{"cmd":"command:name","args":[arg1,arg2]}
```

**响应格式：**
```json
{"ok":true,"result":<value>}   // 成功
{"ok":false,"error":"message"} // 错误
```

---

## 命令参考

### 会话

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `ping` | — | 测试连接，返回 `"pong"` |
| `status` | — | 获取所有连接状态 `{ssh:[...],ps:[...],cmd:[...]}` |
| `health` | — | 健康检查，返回 `{timestamp}` |
| `list` | — | 列出活动连接 `[{type,id},...]` |

### 平台控制

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `control:platform:info` | — | 平台信息 `{type:"windows\|linux\|darwin",...}` |

### 鼠标控制（绝对屏幕坐标）

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `control:mouse:position` | — | 获取光标位置 `{x,y}` |
| `control:mouse:move` | `[x, y]` | 移动光标到绝对坐标 |
| `control:mouse:click` | `[x, y, button?]` | 在坐标处点击（button: `left`\|`right`，默认 `left`）|
| `control:mouse:doubleClick` | `[x, y]` | 在坐标处双击 |
| `control:mouse:drag` | `[fromX, fromY, toX, toY]` | 从一个位置拖拽到另一个位置 |

### 键盘控制（绝对屏幕坐标）

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `control:keyboard:type` | `[text]` | 输入文本字符串（最多 1000 字符）|
| `control:keyboard:press` | `[key]` | 按下单个键（`Enter`、`Escape`、`Tab`、`Backspace`、`Delete`、`ArrowUp`、`ArrowDown`、`ArrowLeft`、`ArrowRight`、`Home`、`End`、`PageUp`、`PageDown`）|
| `control:keyboard:pressKeys` | `[[key1,key2,...]]` | 按下组合键（如 `["Control","A"]`）|
| `control:keyboard:copy` | — | 发送 Ctrl+C |
| `control:keyboard:paste` | — | 发送 Ctrl+V |
| `control:keyboard:cut` | — | 发送 Ctrl+X |
| `control:keyboard:selectAll` | — | 发送 Ctrl+A |

> **平台支持（设计如此）**：macOS 的 `features.automation=false`，所有 `control:keyboard:*` 命令返回 `{ok:false,error:"当前平台未实现桌面自动化（鼠标/键盘）"}`。这是有意为之：macOS 端只有有限的 AppleScript 实现，Control API 不调用半成品。MCP 键盘工具走同一个共享能力门禁（见 [mcp-zh.md](mcp-zh.md)），不会绕过。Windows 支持这些命令；Linux 仍是脚手架，当前也声明 `automation=false`。

### 屏幕截图（完整系统屏幕）

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `control:screen:capture` | — | 全屏截图，返回 `{base64,width,height,format:"png",timestamp,screen:"primary"}` |
| `control:screen:captureRegion` | `[x, y, width, height]` | 截取屏幕区域 |
| `control:screen:captureWindow` | `[{x,y,width,height}]` | 截取特定窗口区域 |
| `control:screen:captureAndSave` | `[path, format?]` | 保存截图到文件（`format`：`png`\|`jpg`，默认 `png`）|
| `control:screen:list` | — | 列出所有屏幕/显示器 |
| `control:screen:bringToForeground` | — | 将 SeeleLink 窗口置于前台 |

### 调试日志

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `control:debug:getLogs` | `[{level?}]` | 获取最近日志（可选按 `level` 过滤）|
| `control:debug:getStats` | — | 获取日志统计 `{total,counts:{debug,info,warn,error}}` |
| `control:debug:clear` | — | 清除所有日志 |
| `control:debug:setLevel` | `[level]` | 设置日志级别（`debug`\|`info`\|`warn`\|`error`）|
| `control:debug:export` | `[format?]` | 导出日志（`json`\|`text`，默认 `json`）|

### 窗口控制（SeeleLink 应用窗口）

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `window:capture` | — | 截取 SeeleLink 窗口为 PNG `{png:"<base64>"}` |
| `window:bounds` | — | 获取窗口边界 `{window:{x,y,width,height},content:{x,y,width,height},titleBarOffset}` |
| `window:click` | `[x, y]` | 在窗口相对坐标处点击 |
| `window:moveMouse` | `[x, y]` | 移动光标到窗口相对坐标 |
| `window:sendKeys` | `[[key1,key2,...]]` | 向窗口发送按键 |
| `window:switchTab` | `[tabId]` | 切换到标签页（`ssh`\|`serial`\|`ps`\|`cmd`\|`ws`\|`android`\|`ir`\|`settings`）|
| `window:minimize` | — | 最小化窗口 |
| `window:maximize` | — | 最大化或恢复窗口 |
| `window:isMaximized` | — | 检查窗口是否最大化 `{result:true\|false}` |
| `window:startDebug` | — | 启动调试鼠标/键盘模式 |
| `window:stopDebug` | — | 停止调试模式 |
| `window:getBounds` | — | 获取窗口和内容边界（与 `window:bounds` 相同）|

> **应用内说明**：`window:sendKeys` 只通过 `webContents.sendInputEvent` 向
> SeeleLink 自己的窗口注入按键，不是 OS 级桌面自动化，不受 `features.automation`
> 门禁限制。OS 级的 `control:keyboard:*` 才受门禁（macOS 设计如此，见键盘章节）。

### 应用状态（渲染进程）

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `app:getState` | — | 获取应用状态 `{tabCount,tabs,[connection info]}` |
| `app:sendText` | `[text]` | 向焦点终端发送文本 |
| `app:focusTab` | `[tabId]` | 聚焦特定标签页 |
| `app:getFocus` | — | 获取焦点元素信息 |
| `app:getConnections` | — | 获取所有已保存连接 |
| `app:getInfo` | — | 获取应用信息 `{version,platform,electron,...}` |

### Control API 配置

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `controlApi:getConfig` | — | 获取 Control API 服务器配置 `{enabled,host,port}` |
| `controlApi:setConfig` | `[{enabled,host,port}]` | 设置 Control API 服务器配置 |
| `controlApi:findAvailablePort` | `[host]` | 在主机上查找可用端口 |

### MCP 配置

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `mcpApi:getConfig` | — | 获取 MCP 服务器配置 |
| `mcpApi:setConfig` | `[{enabled,host,port}]` | 设置 MCP 服务器配置 |
| `mcpApi:findAvailablePort` | `[host]` | 查找可用端口 |

### 会话日志

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `log:getConfig` | — | 获取会话日志配置 |
| `log:setConfig` | `[{enabled}]` | 设置会话日志配置 |
| `log:getDir` | — | 获取日志目录路径 |
| `log:openFolder` | — | 在文件资源管理器中打开日志文件夹 |

### 窗口截图配置

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `windowCapture:getConfig` | — | 获取窗口截图配置 `{mode:"auto"\|"foreground"\|"gdi"}` |
| `windowCapture:setConfig` | `[mode]` | 设置窗口截图模式 |

### Serial

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `serial:list` | — | 列出本机可用 COM/设备端口 |
| `serial:connect` | `[{connId,port,baudRate?,transport?,host?,tcpPort?,device?,tls?,reconnect?,token?}]` 或 `[connId,port,baudRate?]` | 连接本地串口（默认 `transport:'local'`）、tailnet TCP 串口桥（`transport:'tcp'`）或 tailnet Device Agent（`transport:'agent'`，默认端口 9400；受目标策略约束；token 来自 OS 密钥库或请求，仅 header） |
| `serial:execute` | `[{connId,data}]` 或 `[connId,data]` | 向串口连接发送数据 |
| `serial:send` | `[{connId,data}]` 或 `[connId,data]` | 向串口连接发送数据（MCP/WebBridge 共用） |
| `serial:disconnect` | `[connId]` 或 `[{connId}]` | 断开串口 |
| `serial:detectBaud` | `[{port,force?,allowProbe?}]` 或 `[port]` | 本地波特率探测（仅本地路径；WebBridge 拒绝；需显式 opt-in `allowProbe:true` 或 `settings.serial.autoProbe=true`；占用仲裁租约，不打开/写入繁忙或非法端口） |
| `serial:state` | — | 串口连接状态（含 `transport`、`state`、endpoint/device、重连/最近错误） |
| `serial:status` | `[connId?]` 或 `[{connId?}]` | 结构化连接状态（`state` idle/connecting/ready/reconnecting/closed/error、transport、endpoint、device、reconnectAttempt/nextRetryMs、脱敏 lastError；不含 token）。WebBridge 仅返回调用方拥有的连接 |
| `serial:release` | `[{port}]` 或 `[port]` | 强制释放卡住的本地句柄（**仅本地**；WebBridge/远程 Control API 拒绝） |
| `serial:presets:get/save` | `[{connId}]` / `[connId]` | 串口预设按钮 |
| `netSerial:list` | — | Tailnet 串口配对配置（`requirePaired`、`allowlist`、`peers`） |
| `netSerial:pair` | `[{host,port?,name?}]` 或 `[host]` | 显式配对 tailnet IP / MagicDNS peer（**仅本地**；WebBridge/远程 Control API 拒绝） |
| `netSerial:unpair` | `[{host}]` 或 `[host]` | 移除配对 peer（**仅本地**） |
| `netSerial:discover` | — | 只读调用本机 `tailscale status --json` 返回候选 peer（失败回退手动输入；**仅本地**；不扫描/不自动连接） |

### PowerShell

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `ps:execute` | `[{connId,cmd}]` | 在活动会话上执行 PowerShell 命令 |

### CMD/Bash

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `cmd:execute` | `[{connId,cmd}]` | 在活动会话上执行 CMD/Bash 命令 |
| `cmd:ready` | `[{connId}]` | 检查 CMD 会话是否就绪 |

### SSH

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `ssh:execute` | `[{connId,cmd}]` | 在活动会话上执行 SSH 命令 |

### Android

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `android:devices` | — | 列出 ADB 设备 |
| `android:getLocalIp` | — | 获取本机 IP 地址 |
| `android:scanNetwork` | `[{timeout}]` | 扫描网络上的 Android 设备 |
| `android:getLocalIpForTarget` | `[targetIp]` | 获取特定目标的本机 IP |

### ADB 执行

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `exec:adb` | `[[args...]]` | 执行 ADB 命令（如 `["devices"]`）|
| `exec:adb:screenshot` | `[deviceId]` | 通过 ADB 截图 |

### 插件

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `plugin:list` | — | 列出所有插件 `[{id,name,version,type,description,enabled}]` |
| `plugin:get` | `[pluginId]` | 通过 ID 获取插件信息 |
| `plugin:getDir` | — | 获取插件目录路径 |
| `plugin:openFolder` | — | 在文件资源管理器中打开插件文件夹 |

### IR（红外）

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `ir:load` | — | 加载 IR 配置 |
| `ir:save` | `[data]` | 保存 IR 配置 |

### 对话框

| 命令 | 参数 | 说明 |
|---------|------|-------------|
| `dialog:openDirectory` | — | 打开本机目录选择器（UI 交互）|

---

## 使用示例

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

// 示例：
const r1 = await sendCommand('ping');              // {ok:true, result:"pong"}
const r2 = await sendCommand('control:mouse:position'); // {ok:true, result:{x,y}}
const r3 = await sendCommand('control:screen:capture'); // {ok:true, result:{base64,...}}
const r4 = await sendCommand('plugin:list');       // {ok:true, result:[...]}
```

### PowerShell

```powershell
node -e "const net=require('net');const c=new net.Socket();c.connect(9380,'127.0.0.1',()=>{c.write(JSON.stringify({cmd:'window:bounds'})+'\n');});c.on('data',d=>{console.log(d.toString());c.end();});"
```
