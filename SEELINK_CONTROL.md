# SeeleLink Control API 速查

TCP JSON 协议,默认 `127.0.0.1:9380`。每行一个请求 `{"cmd":"<命令>","args":[...]}`;每行一个响应 `{"ok":true,"result":...}` 或 `{"ok":false,"error":"..."}`。

- **args 支持两种形态**:位置数组 `[connId, x]` 或对象 `{connId, x}`(命令内部两者都接受)。
- **失败语义**:命令层面的失败(如 `not connected`)会让外层返回 `{"ok":false,...}`,不要只看内层 `result.ok`。
- 完整命令清单(自动生成):`docs/generated-api-inventory.md`。详细参考:`docs/control-api.md`。

## 常用命令

| 命令 | 说明 |
|---|---|
| `ping` | 返回 `pong` |
| `status` | 各协议**活动**连接(ssh/ps/cmd/serial/ws) |
| `list` | 当前**活动**连接(不是已保存连接;已保存连接用 `app:getConnections`,密码字段已移除) |
| `ps:connect / ps:execute / ps:send / ps:disconnect` | PowerShell 连接/执行/发送/断开(仅 Windows) |
| `cmd:connect / cmd:execute / cmd:ready / cmd:disconnect` | 本地 shell(Windows: Git Bash;macOS: zsh;Linux: bash) |
| `ssh:connect / ssh:execute / ssh:send / ssh:disconnect` | SSH |
| `serial:list / serial:connect / serial:send / serial:execute / serial:disconnect / serial:state / serial:status / serial:detectBaud` | 串口(GBK 自动解码);`serial:connect` 兼容旧 `{connId,port,baudRate}`(默认 `transport:'local'`),可选 `{transport:'tcp',host,tcpPort}`(raw TCP)或 `{transport:'agent',host,tcpPort?,device?,tls?,reconnect?}`(Device Agent,默认 9400)连接 tailnet 目标(`100.64.0.0/10` 或 MagicDNS `*.ts.net`);`serial:status` 返回结构化状态机/重连/最近错误(无 token) |
| `netSerial:list / netSerial:pair / netSerial:unpair / netSerial:discover` | Tailnet 网络串口配对配置/显式配对/解绑/只读 `tailscale status --json` 发现(配对与发现仅本地;不扫描、不自动连接) |
| `serial:release` | 强制释放本地卡住句柄(**仅本地**:WebBridge 与远程 Control API 默认拒绝) |
| `ws:connect / ws:send / ws:disconnect` | WebSocket |
| `terminal:output` | 读某连接最近输出(环形缓冲尾部)——AI 执行命令后取回结果 |
| `android:devices / android:connect / android:tap / swipe / text / key / screenshot / hierarchy / pageinfo / disconnect / getLocalIp / scanNetwork` | Android/ADB |
| `exec:adb` | 执行任意 adb 命令 |
| `control:mouse:position / move / click / drag` | 系统绝对坐标鼠标(仅声明 automation 的平台;macOS 当前返回未实现——设计如此) |
| `control:keyboard:type / press / pressKeys / copy / paste / cut / selectAll` | 系统键盘(同上;MCP 键盘工具共用同一门禁) |
| `control:screen:capture / captureRegion / captureWindow / bringToForeground / list` | 截图——注意:`capture*` 基于**应用窗口** `webContents.capturePage()`(返回 `screen:"app"`),不是系统全屏 |
| `window:capture / click / moveMouse / sendKeys / bounds / minimize / maximize / switchTab / isMaximized / startDebug / stopDebug / eval(dev)` | 应用窗口控制(`window:click/moveMouse` 需要 automation 能力) |
| `app:show / app:getInfo / app:getState / app:getFocus / app:openAndConnect / app:sendText / app:focusTab / app:getConnections` | 应用级 |
| `plugin:list/get/enable/disable/uninstall`、`ir:load/save` | 扩展能力 |
| `quit` | 退出应用 |

> `window:sendKeys` / `window_send_keys` 只通过 `webContents.sendInputEvent` 向 SeeleLink 自己的窗口注入按键,不是 OS 级自动化,不受 `features.automation` 门禁限制;受门禁的是 `control:keyboard:*` / `control_keyboard_*`。

> `log-session:*`、`ftp:*`、`presets:list/get`、`adb-bridge:*` 等是 **WebBridge/IPC** 动作,不属于 Control API;详见 `docs/features-extended.md`。

## 鉴权与方法

- 默认仅监听 `127.0.0.1`,无 token。**绑定非回环地址需要显式设置 `SEELELINK_ALLOW_REMOTE_CONTROL=1`**,否则服务拒绝启动;该模式没有鉴权,请只在可信网络使用。
- 限流:每 socket 500 次/分钟;非本机来源另按 IP 限 5000 次/分钟。
- 凭据与日志:连接密码/WebBridge/MCP/设备 token 存于 OS 密钥库(`safeStorage` 加密 blob);`config.yaml` `0600`/目录 `0700`;通用 API 只返回 `hasPassword/hasToken/tokenSet`;日志 sink 统一脱敏,会话日志默认仅元数据+字节长度(`log.transcript:false`),日志文件 `0600`。
- 客户端示例见 `README.md` 与 `docs/control-api.md`。

> 生成方式:`node scripts/gen-api-inventory.cjs` 重新生成命令清单(当前 128 条)。