# WebBridge 与 Web UI(`:9382` / `:9383`)

WebBridge 是 SeeleLink 的 **WebSocket 控制通道**。自 C-01 修复起,WebBridge 与 Web UI 静态服务**默认只绑定 `127.0.0.1`**(`:9382` / `:9383`),不再默认监听 `0.0.0.0`;浏览器打开 `http://localhost:9383/` 并在认证页输入 token 即可获得与桌面端基本一致的界面,支持多设备同时查看会话。

## 暴露范围与远程 opt-in(C-01)

- 默认配置:`webBridge: { enabled: true, host: '127.0.0.1', port: 9382, allowRemote: false }`。
- 需要局域网/远程访问时,必须**同时**满足:
  1. 显式 opt-in:在 `~/.seelelink/config.yaml` 设置 `settings.webBridge.allowRemote: true`,或设置环境变量 `SEELELINK_ALLOW_REMOTE_WEBBRIDGE=1`;
  2. `settings.webBridge.host` 显式改为非回环地址(如 `0.0.0.0` 或具体 LAN IP);
  3. 配置**强 token**(至少 24 个字符;首次自动生成的 64 hex token 满足)。
  4. 建议启用 TLS:配置 `webBridge.tls: { cert: '/path/cert.pem', key: '/path/key.pem' }`(服务端改为 `wss://`),或置于反向代理 / `tailscale serve` 之后。
- 不满足以上条件时服务拒绝启动(日志给出原因,`webBridge:getConfig` 返回 `bindError`),不会静默监听非回环地址。
- Web UI 静态服务(`:9383`)跟随同一策略:WebBridge 仅回环时它也只绑回环。

## 鉴权(必须)

- 启动时自动生成 32 字节 hex token,经 Electron `safeStorage`(macOS Keychain / Windows DPAPI / Linux libsecret)加密后以 `safe:v1:<base64>` 存入 `~/.seelelink/config.yaml` 的 `settings.webBridge.token`;密钥库不可用时拒绝启动/保存并明确报错,不回退明文。
- **配置查询不返回 token**:`webBridge:getConfig` 与 MCP `web_bridge_get_config` 只返回 `hasToken/tokenSet`。重置 token(`webBridge:regenerateToken` / `web_bridge_regenerate_token`)或显式设置时才会一次性返回新 token。
- **token 不进 URL/剪贴板**:WebBridge/Web UI 地址不含 `?token=`;浏览器打开后在认证页手动输入 token。UI 不展示已保存 token。
- `config.yaml` 权限 `0600`、`~/.seelelink` 目录 `0700`;连接密码同样加密存于 OS 密钥库,`loadConnections` 等连接 API 只返回 `hasPassword`。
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
| `state` | S→C | 网络串口结构化状态推送(仅发送给拥有该 connId 的客户端;对应 `onSerialState`) |
| `error` | S→C | 错误 |

## invoke 动作

`invoke` 的 `action` 支持 WebBridge 专属动作(连接管理 `saveConnection/loadConnections/deleteConnection`、`ps:connect`、`ssh:connect`、`serial:connect`、`window_x` 等,见 `src/ui/webAPI.ts` 定义的完整列表);**未匹配的动作会透传给 Control API**(见 `docs/control-api.md`/`docs/generated-api-inventory.md`)。网络串口支持 `serial:status`(仅返回调用方拥有的连接)与 `onSerialState` 状态推送。

> ⚠️ 安全:
> - WebBridge 已启用 **限流**(复用 Control API 的限流器),并默认**拒绝**以下高危/仅本地命令:`quit`、`app:quit`、`window:eval`、`plugin:uninstall`、`serial:release`、`serial:detectBaud`、`netSerial:pair`、`netSerial:unpair`、`netSerial:discover`,以及 **MCP 控制面写/秘密动作**(`mcpApi:getCopyConfig`、`mcpApi:setConfig`、`mcpApi:restart` 及未知 `mcpApi:*`;防止跨通道读取 MCP token 或把 MCP 重新绑定到非回环地址)。只读、无秘密的 `mcpApi:getConfig` / `mcpApi:findAvailablePort` 允许浏览器设置页查看;浏览器模式 MCP 设置页为只读(保存/重启/Copy Config/Token 修改仅桌面端本地 IPC)。
> - **per-action 所有权校验**:连接相关动作(`serial:disconnect/execute/send`、`terminal:output`、`cmd/ps/ssh/ws` 的 execute/send/disconnect/resize 等)只能操作本 WebBridge 客户端自己建立的 connId,越权调用返回 `{ok:false,error:"connection not owned by this client: ..."}`。
> - **connId 冲突与清理**:各 `*:connect` 在覆盖前校验 connId 是否已被其他客户端拥有或已有活动连接;所有断开/关闭/错误路径都会清理 `webBridgeOwnedConnections` 与客户端 `connections` 集合。
> - `serial:connect` 支持可选 `transport`(默认 `local`,兼容旧 payload);`transport:'tcp'` / `'agent'` 的网络目标仅允许 tailnet(`100.64.0.0/10` 或 MagicDNS `*.ts.net`),拒绝回环/link-local/云元数据/公网地址(见 `docs/control-api.md`「网络串口目标策略」)。`transport:'agent'` 的 token 由主进程从 OS 密钥库解析,不在响应中返回。
> - token 请勿泄露;非回环部署请使用强 token + TLS。

## Web UI 能力

- 浏览器模式连接状态、会话查看、连接列表同步(多端打开同一 SeeleLink 自动刷新)。
- 浏览器模式不可用功能:系统弹窗(目录选择)、托盘、系统级窗口操作等;Settings 仅 Electron 完整可用。
- 页面不可见时 WebBridge 状态轮询自动暂停(省流量)。

## 参考

- 前端客户端:`src/ui/webAPI.ts`
- 服务端实现:`electron/main.cjs`(`startWebBridgeServer`/`handleWebBridgeMessage`/`handleWebBridgeInvoke`)