# SeeleLink Control API 速查

TCP JSON 协议,默认 `127.0.0.1:9380`。每行一个请求 `{"cmd":"<命令>","args":[...]}`;每行一个响应 `{"ok":true,"result":...}` 或 `{"ok":false,"error":"..."}`。

- **args 支持两种形态**:位置数组 `[connId, x]` 或对象 `{connId, x}`(命令内部两者都接受)。
- **失败语义**:命令层面的失败(如 `not connected`)会让外层返回 `{"ok":false,...}`,不要只看内层 `result.ok`。
- 完整命令清单(自动生成):`docs/generated-api-inventory.md`。详细参考:`docs/control-api.md`。

## 常用命令

| 命令 | 说明 |
|---|---|
| `ping` | 返回 `pong` |
| `status` | 各协议活动连接(ssh/ps/cmd/serial/ws) |
| `list` | 已保存连接 |
| `ps:connect / ps:execute / ps:send / ps:disconnect` | PowerShell 连接/执行/发送/断开 |
| `cmd:connect / cmd:execute / cmd:ready / cmd:disconnect` | Bash(Windows) |
| `ssh:connect / ssh:execute / ssh:send / ssh:disconnect` | SSH |
| `serial:list / serial:connect / serial:send / serial:execute / serial:disconnect` | 串口(GBK 自动解码) |
| `ws:connect / ws:send / ws:disconnect` | WebSocket |
| `terminal:output` | 读某连接最近输出(环形缓冲尾部)——AI 执行命令后取回结果 |
| `android:devices / android:connect / android:tap / swipe / text / key / screenshot / hierarchy / pageinfo / disconnect / getLocalIp / scanNetwork` | Android/ADB |
| `exec:adb` | 执行任意 adb 命令 |
| `control:mouse:position / move / click / drag` | 系统绝对坐标鼠标 |
| `control:keyboard:type / press / pressKeys / copy / paste / cut / selectAll` | 系统键盘 |
| `control:screen:capture / captureRegion / captureWindow / bringToForeground / list` | 截图——注意:`capture*` 基于**应用窗口** `webContents.capturePage()`(返回 `screen:"app"`),不是系统全屏 |
| `window:capture / click / moveMouse / sendKeys / bounds / minimize / maximize / close / switchTab / isMaximized / startDebug / stopDebug / eval(dev)` | 应用窗口控制 |
| `app:show / app:getInfo / app:getState / app:getFocus / app:openAndConnect / app:sendText / app:focusTab / app:getConnections` | 应用级 |
| `log-session:*`、`ftp:*`、`presets:list/get`、`plugin:list/get/enable/disable/uninstall`、`ir:load/save` | 扩展能力 |
| `quit` | 退出应用 |

## 鉴权与方法

- 默认仅监听 `127.0.0.1`,无 token;改绑 `0.0.0.0` 前务必确认本机防火墙与信任网络(仅限流,不设白名单)。
- 限流:每 socket 500 次/分钟;非本机来源另按 IP 限 5000 次/分钟。
- 客户端示例见 `README.md` 与 `docs/control-api.md`。

> 生成方式:`node scripts/gen-api-inventory.cjs` 重新生成命令清单。