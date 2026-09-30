# WebBridge 与 Web UI(`:9382` / `:9383`)

WebBridge 是 SeeleLink 的 **WebSocket 控制通道**(默认 `0.0.0.0:9382`),Web UI(`:9383`)本身就是它的一个客户端;浏览器打开 `http://<ip>:9383/?token=<token>` 即可获得与桌面端基本一致的界面,支持多设备同时查看会话。

## 鉴权(必须)

- 启动时自动生成 32 字节 hex token,存于 `~/.seelelink/config.yaml` 的 `settings.webBridge.token`。
- **首条消息必须是** `{"type":"auth","token":"<token>"}`;校验通过服务端回 `{"type":"connected","clientId":N}`,之后才能 invoke。
- token 错误会收到 `{"type":"error","error":"Invalid token"}` 并被断开;无 token 访问 Web UI 显示 Access Denied。
- 旧的 token 失效时,取新地址:`Settings → WebBridge`(或看 `~/.seelelink/config.yaml`)。

## 消息类型

| type | 方向 | 说明 |
|---|---|---|
| `auth` | C→S | 首条鉴权,`{token}` |
| `connected` | S→C | 鉴权成功,`{clientId}` |
| `invoke` | C→S | 执行动作,`{action, data, id}`;响应 `{type:'response', id, result}` |
| `response` | S→C | invoke 结果 |
| `session:create` / `session:join` / `session:leave` | C→S | 会话(连接)多端共享:创建者 owner,加入者 viewer;`session:joined` 确认 |
| `data` | S→C | 终端/串口数据广播(按其 connId 路由) |
| `error` | S→C | 错误 |

## invoke 动作

`invoke` 的 `action` 支持 WebBridge 专属动作(连接管理 `saveConnection/loadConnections/deleteConnection`、`ps:connect`、`ssh:connect`、`serial:connect`、`window_x` 等,见 `src/ui/webAPI.ts` 定义的完整列表);**未匹配的动作会透传给 Control API**(见 `docs/control-api.md`/`docs/generated-api-inventory.md`)。

> ⚠️ 安全:WebBridge 面向局域网,已启用 **限流**(复用 Control API 的限流器),并默认**拒绝**以下高危控制命令:`quit`、`window:eval`、`plugin:uninstall`。token 请勿泄露——持有 token 即可在局域网内全权控制主机。

## Web UI 能力

- 浏览器模式连接状态、会话查看、连接列表同步(多端打开同一 SeeleLink 自动刷新)。
- 浏览器模式不可用功能:系统弹窗(目录选择)、托盘、系统级窗口操作等;Settings 仅 Electron 完整可用。
- 页面不可见时 WebBridge 状态轮询自动暂停(省流量)。

## 参考

- 前端客户端:`src/ui/webAPI.ts`
- 服务端实现:`electron/main.cjs`(`startWebBridgeServer`/`handleWebBridgeMessage`/`handleWebBridgeInvoke`)