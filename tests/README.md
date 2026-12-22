# SeeleLink 测试说明（含 tailnet 串口模拟器 / mock Device Agent）

本目录下的 `tests/support/` 是**仅测试侧**的模拟器与 fixture，生产代码不得引用。
全部基于 Node 内置模块（`net` / `http` / `crypto`），零新增依赖，默认只绑定
`127.0.0.1`，自动化测试使用 `port: 0`。不需要 Electron GUI、真实 Tailscale
或真实串口设备。

## 快速运行（无 Electron GUI）

```bash
# 需要一次依赖（已有 node_modules 可跳过）
npm ci

# 阶段 2 模拟器 / fixture / 传输契约测试（纯 Node + Vitest，无窗口）
npx vitest run \
  tests/unit/teilnetSimulator.test.ts \
  tests/unit/mockDeviceAgent.test.ts \
  tests/unit/mockDeviceAgentHelper.test.ts \
  tests/unit/tailscaleFixtures.test.ts \
  tests/unit/teilnetTransportContract.test.ts \
  tests/unit/netSerialAgent.test.ts \
  tests/unit/netSerialCrossRuntime.test.ts

# 或跑全部单测（vitest.config.ts 只包含 tests/unit/**）
npm run test:unit
```

不需要运行 `test:electron` / `test:ui` / Control API / MCP 服务，也不启动 Electron。
`tests/unit/teilnetTransportContract.test.ts` 中 Device Agent 契约用例已接入生产
`createAgentSerialTransport` 并运行通过；仅可选 RFC2217 transport 的 2 个用例仍为
skipped（见下文“接口约定与待接线项”）。

## 目录

| 文件 | 作用 |
|---|---|
| `tests/support/serial-profiles.cjs` | 虚拟串口设备 profile：`echo` / `line` / `silent` / `binary` / `flaky` / `modem`（模拟器与 mock Agent 共用） |
| `tests/support/teilnet-simulator.cjs` | 独立实现的回环 TCP / RFC2217 server + CLI + 故障注入 + 统计 |
| `tests/support/mock-device-agent.cjs` | 独立实现的 9400 等价 HTTP/WS mock Device Agent + CLI + 故障注入；含 realpath 别名、空闲/TTL 回收与 `serial:closed`、热拔/读错误、hello 竞态、慢客户端背压 |
| `tests/support/real_agent_pty_bridge.py` | 跨运行时测试辅助：用真实 Python Agent + PTY 模拟 `/dev/serial/by-id` 别名 realpath 与空闲/TTL 回收 |
| `tests/support/tailscale-fixtures.cjs` | mock `tailscale status --json` 文档、peer 归一化、可注入 DNS lookup、fake `execFile` |
| `tests/unit/teilnetSimulator.test.ts` | 驱动生产 `createTcpSerialTransport` 连真实回环模拟器；RFC2217 用独立裸 socket oracle 断言 |
| `tests/unit/mockDeviceAgent.test.ts` | 独立 mock Device Agent 的认证、帧上限、限流/连接上限、串口桥、心跳、故障与真实生命周期行为测试 |
| `tests/unit/mockDeviceAgentHelper.test.ts` | `tests/unit/helpers/mockDeviceAgent.cjs` 的 realpath/过期/热拔/hello 竞态/慢客户端行为测试 |
| `tests/unit/tailscaleFixtures.test.ts` | fixture 自测 + 生产 `tailnet-policy`（`validateTailnetTarget` / `resolveTailnetTarget`）集成测试 |
| `tests/unit/teilnetTransportContract.test.ts` | Device Agent（已接入，运行通过）/ RFC2217（可选，待实现时自动启用）生产 transport 契约测试 |
| `tests/unit/netSerialAgent.test.ts` | 生产 Device Agent transport 单测 + P2-BLK-01/02、热拔/读错误、hello 竞态回归测试 |
| `tests/unit/netSerialCrossRuntime.test.ts` | 真实 Python Agent ↔ 生产 Node transport 跨运行时测试（别名 realpath、idle/TTL 自动重开） |
| `tests/unit/realAgentCrossRuntime.test.ts` | 真实 Python Agent + PTY 跨运行时测试（别名 RX、idle/TTL 重连、热拔恢复；Windows 跳过） |
| `tests/unit/serialTerminalError.test.ts` | 串口终端适配器：写失败（Agent 拒绝 / not connected / IPC 异常）上报到终端错误回调 |

## 手动运行模拟器

```bash
# 回环 raw TCP，echo profile，自动分配端口
node tests/support/teilnet-simulator.cjs --mode raw --profile echo --port 0

# RFC2217，多设备（line + modem），固定端口
node tests/support/teilnet-simulator.cjs --mode rfc2217 --profiles line,modem --port 4010

# mock Device Agent（Bearer token；不设 --token 时仅允许回环）
node tests/support/mock-device-agent.cjs --port 9400 --token local-demo --profile echo

node tests/support/teilnet-simulator.cjs --help
node tests/support/mock-device-agent.cjs --help
```

启动后会打印实际监听地址；`Ctrl+C` 关闭并打印残留连接数。模拟器拒绝绑定非回环地址。

### 模拟器 profile

| profile | 行为 |
|---|---|
| `echo` | 原样回写收到的字节（8-bit 透明） |
| `line` | 按 `\n` 分行；`ping`→`PONG\r\n`、`id`→`SIM-LINE\r\n`、其余→`OK:<line>\r\n`（可配置 `commands` / `okPrefix` / `banner`） |
| `silent` | 不主动发送数据（仅计数） |
| `binary` | 收到触发字节后输出确定性 8-bit 序列（`0x00..0xFF` + `0x00 0xFF 0x0D 0x0A 0xFE 0x7F 0x1B 0xFF`）；可 `emitOnConnect` |
| `flaky` | 回显后按 `closeAfterBytes` / `closeAfterMs` 以 FIN 或 RST 关闭（`closeMode`） |
| `modem` | RFC2217 下主动发送 LINESTATE / MODEMSTATE 通知并回显；可用 `device.notifyLinestate()` / `notifyModemstate()` 手动触发 |

### RFC2217 模式

- 协商：`COM-PORT-OPTION (44)`、可选 `BINARY (0)`，双向 `WILL/WONT/DO/DONT`；
  默认由客户端发起，`fault.serverInitiate: true` 可让服务端先发 `WILL 44`。
- 子协商（`IAC SB 44 <sub> <value> IAC SE`，回复码 +100，`0` 表示查询）：
  `SET-BAUDRATE=1`（4 字节网络序，支持 `supportedBauds`，不支持时回写当前实际值并记入 `stats.rejected`）、
  `SET-DATASIZE=2`、`SET-PARITY=3`、`SET-STOPSIZE=4`（1.5 仅 5 数据位）、
  `SET-CONTROL=5`（1–3 流控，4/5 BREAK，6/7 DTR，8/9 RTS，10–12 入站流控）、
  `NOTIFY-LINESTATE=6`、`NOTIFY-MODEMSTATE=7`、`FLOWCONTROL-SUSPEND/RESUME=8/9`、
  `SET-LINESTATE-MASK=10`、`SET-MODEMSTATE-MASK=11`、`PURGE-DATA=12`。
- 数据中的 `0xFF` 双向按 `IAC IAC` 转义；协商字节不进入数据流；SB 内 `0xFF` 同样转义。
- 畸形/超长 SB（`maxSuboptionLength`，默认 1024）会被丢弃并记录到 `stats.protocolErrors`，
  连接仍可恢复；协商洪水不累积无限缓冲。

### 故障注入（设备方法 / options）

`device.setFault({...})`、`device.setFlap({...})`、`device.pauseReading()`、
`device.resumeReading()`、`device.halfOpen()`、`device.pauseWrites()`、
`device.resumeWrites()`、`device.resetConnections('rst'|'fin')`、
`device.stop()` / `device.start()` / `device.restart({ newPort })`。

常用 `fault` 字段：`handshake`（`normal` / `silent` / `delay` / `reject` / `malformed` / `drop-early`）、
`handshakeDelayMs`、`handshakeDropMs`、`serverInitiate`、`binaryOption`、
`writeChunkSize`、`writeDelayMs`、`coalesce`、`writePaused`、`fragmentInbound`、
`closeOnProtocolError`。`flap: { failFirst, mode }` 让前 K 个连接以 FIN/RST 失败。

`sim.close()` 会关闭所有 server/socket/定时器并返回 `{ residualConnections, stats }`；
`sim.stats()` 汇总连接数、字节数、写入次数、协议错误等。设备级统计在 `device.stats`。

## mock Device Agent（9400 等价）

端点与修复后的 `agent/seelelink_agent` 对齐：

- `GET /api/ping`：无需认证；`GET /api/status`、`GET /api/caps`、`POST /api/command` 需要认证。
- `GET /ws`：WebSocket，连接后发送 `{"type":"hello","result":status}`；文本命令
  `{"id":..., "cmd":..., "args":...}` 返回同 `id` 的回复；串口数据广播为
  `{"type":"serial:data","dev":..., "data":"<base64>"}`。
- 串口命令：`device:serial:list/open/write/close`（`write` 的 `data` 为 base64；
  单会话 + 同设备同波特率 refCount；不同设备/波特率拒绝；WS 断开释放该客户端引用）。
- 认证：`Authorization: Bearer <token>`；query `?token=` 一律 400；配置 token 后
  回环也必须带 header；未配置 token 时仅允许回环（与修复后的 Agent 一致）。
- 限制：`maxConnections`（超出 503）、`maxWsClients`（超出 close 1013）、
  `wsMaxFrameBytes`（超出 close 1009，不分配超长 payload）、`httpMaxBody`（413）、
  chunked 请求体拒绝（400）、可选 HTTP/WS 速率限制、读取超时。
- 心跳：`heartbeatIntervalMs` 发送 WS PING，`heartbeatTimeoutMs` 内无 PONG 则以 1001 关闭。
- 故障：`setFault({ handshake, handshakeDelayMs, responseDelayMs, slowReadDelayMs,
  writeChunkSize, writeDelayMs, writePaused, rstOnConnect })`、
  `setFlap({ failFirst, mode })`、`pauseReading/resumeReading`、`halfOpen()`、
  `pauseWrites/resumeWrites`、`resetConnections('rst'|'fin')`。
- `agent.close()` 清理 socket/WS/定时器并返回 `{ residualConnections, residualWsClients, stats }`。

### 真实 Agent 生命周期模拟（P2-BLK-01 / P2-BLK-02 / P2-MED-01~03）

`tests/support/mock-device-agent.cjs` 与 `tests/unit/helpers/mockDeviceAgent.cjs` 都支持：

- **realpath 别名**：`aliases: { '/dev/serial/by-id/usb-test': '/dev/ttyUSB0' }`
  （helper mock 也接受 `realpaths`）。`device:serial:open` 先解析别名，返回
  `device: <realpath>`，会话与 `serial:data.dev` 均使用 realpath（与真实 Agent 一致）。
- **空闲/TTL 回收**：`serialIdleTimeoutMs` / `serialSessionTtlMs`（也接受真实 Agent
  配置风格的秒值 `serial_idle_timeout` / `serial_session_ttl`）。open/write/设备侧
  数据会刷新空闲计时；TTL 从 open 起算。到期后关闭会话并广播
  `{"type":"serial:closed","dev":"<realpath>","reason":"idle_timeout"|"session_ttl"}`；
  之后 `device:serial:write` 返回 `serial port not open`，可重新 open。
- **热拔/读错误**：`hotUnplug(device?)` / `injectReadError(reason?)` 关闭当前会话并
  广播 `serial:closed`（reason `hot_unplug` / `read_error`）；热拔后端口从
  capabilities 移除且 open 返回 `serial device not found`，`replug()` 后恢复。
  helper mock 还支持 `readErrorAfterMs` 选项。
- **hello 竞态**：`helloRace: true` 在 `hello` 之前先发送一帧 `serial:data`；
  `helloDelayMs` 延迟 `hello`（期间广播会先到达）。默认始终先发 `hello`。
- **慢客户端背压**：`maxOutboundBytes` 限制每个 WS 客户端的待发字节数；超限时断开
  慢客户端（support mock 以 close 1008 关闭；helper mock terminate），并计入
  `stats.slowClientDrops` / `counts.slowClientDrops`，不影响其他客户端。support mock
  提供 `pauseClient(target)` / `resumeClient(target)`，helper mock 提供
  `pauseClient(wsOrIndex)` / `resumeClient(wsOrIndex)`。
- 过期/事件记录：support mock 在 `stats.serialClosedEvents` / `stats.idleExpirations` /
  `stats.ttlExpirations`；helper mock 在 `closedEvents` / `counts.idleExpirations` /
  `counts.ttlExpirations`。

CLI 对应选项：`--serial-idle-timeout-ms`、`--serial-session-ttl-ms`、
`--max-outbound-bytes`、`--alias alias=realpath`、`--hello-race`。

`tests/support/real_agent_pty_bridge.py` 在临时 Python 进程内运行真实
`agent/seelelink_agent`（PTY + 虚拟 `/dev/serial/by-id/...` realpath 映射），由
`tests/unit/netSerialCrossRuntime.test.ts` 驱动生产 `createDeviceAgentTransport`；
覆盖别名 RX 往返、idle/TTL 到期后 `serial:closed` 自动重连并重新
`device:serial:open`。测试需要本机 `python3`，Windows 上自动跳过。

## tailscale / DNS fixtures

```js
const {
  FIXTURES, buildTailscaleStatus, tailscalePeers, onlinePeers,
  createMockLookup, createFakeTailscaleExec,
} = require('./tests/support/tailscale-fixtures.cjs');
```

- `FIXTURES.runningStatus()` / `stoppedStatus()` / `needsLoginStatus()` /
  `noMagicDnsStatus()` / `emptyPeersStatus()` / `malformedStatusJson()` 以及对应 `*Json()`。
- `tailscalePeers(status, { onlineOnly, requireAddress })` 输出可供
  `electron/tailnet-policy.cjs` 使用的 `{ ip, addresses, dnsName, hostname, online, ... }`
  （DNSName 去尾点并小写，IP 过滤为 tailnet 段）；`onlinePeers(status)` 仅在
  `BackendState === 'Running'` 时返回在线 peer。
- `createMockLookup(records)` 兼容 `dns.promises.lookup`：支持字符串/数组、
  `{addresses, delayMs}`、`{error, code}`、`{timeout:true}`、`{sequence:[...]}`、
  函数记录，并在 `lookup.calls` 记录调用。
- `createFakeTailscaleExec(spec)` 兼容 `child_process.execFile` 回调风格与 Promise
  风格：支持 `{stdout, stderr, code, error, delayMs}` 或 `{sequence:[...]}`，
  并在 `run.calls` 记录 `{file, args, options}`。

## 接口约定与待接线项

现有统一 transport 接口（`electron/serial-transport.cjs`）：

```
kind, endpoint, isOpen (getter), open(), write(data[, cb]), close([cb]),
on/once/off/removeAllListeners('data' | 'error' | 'close')
```

已接入并被测试驱动：

- `createTcpSerialTransport`（raw TCP）：测试通过注入 `connect` 把已通过 tailnet
  策略校验的 `100.64.0.0/10` 目标映射到 `127.0.0.1:<simPort>`，不削弱生产策略；
  覆盖连接/断开、FIN/RST、flap、半开、背压、暂停/分片/合包写、重启/端口变化、
  多设备隔离、20 次连接/断开清理。
- `validateTailnetTarget` / `resolveTailnetTarget`：使用 fixture peers + mock lookup
  覆盖配对/离线、MagicDNS 解析钉扎、DNS 重绑定、回环/公网解析结果拒绝、DNS 错误。

接线状态（phase 2 integration）：

1. **Device Agent transport（已接线）**
   - 生产导出：`electron/serial-transport.cjs` 的 `createAgentSerialTransport`
     （`createDeviceAgentTransport` 别名，实现位于 `electron/net-serial.cjs`）。
   - 选项：`{ host, port, token, device, baudRate, policy, lookup, timeoutMs,
     timeouts?, httpRequest?, wsFactory? }`（`timeoutMs` 为 connect/request
     超时简写，显式 `timeouts` 优先）。
   - `kind: 'agent'`；构造/打开前必须走 tailnet 目标策略（拒绝 loopback/link-local/
     metadata/公网，且不调用任何注入 hook）；token 只放 `Authorization: Bearer`
     header，不进 URL/错误消息；`serial:data` base64 解码为 Buffer 发 `data` 事件。
   - 回环测试注入契约（不削弱生产策略，仅允许测试把已校验的 tailnet 目标路由到
     127.0.0.1 mock）：
     - `httpRequest({host, connectHost, port, tls, token, path, method, timeoutMs, ...})`
       → `Promise<{statusCode, body?, json}>`（token 通过 `token` 字段传入，由 hook
       放入 `Authorization: Bearer` header）
     - `wsFactory(url, options)`（`options.headers` 携带 Authorization）
       → `ws` 兼容 WebSocket 实例
   - 当前状态：`tests/unit/teilnetTransportContract.test.ts` 中 3 个 Device Agent
     契约用例运行并通过。

2. **RFC2217 transport（可选，尚未实现）**
   - 期望导出：`createRfc2217SerialTransport`（`electron/serial-transport.cjs` 或
     `electron/rfc2217-transport.cjs` / `electron/telnet-transport.cjs`）。
   - 选项：`{ host, port, policy, lookup, timeoutMs, baudRate, dataBits,
     parity: 'none'|'odd'|'even'|'mark'|'space', stopBits: 1|1.5|2,
     flowControl: 'none'|'xonxoff'|'hardware', connect? }`；`connect` 与
     `createTcpSerialTransport` 相同（便于回环测试）。
   - `kind: 'rfc2217'`；`open()` 完成 `COM-PORT-OPTION` 协商并下发全部 UART 参数，
     `data` 事件为反转义后的 8-bit Buffer。工厂未导出时 2 个用例自动 skipped。

3. **tailnet 发现 provider（已实现并断言）**
   - 生产模块：`electron/tailnet-discovery.cjs`（`parseTailscaleStatus` /
     `discoverTailnetPeers`，只读 `tailscale status --json`，CLI 缺失/超时/畸形
     JSON 回退手动输入）。
   - `tests/unit/tailscaleFixtures.test.ts` 与 `tests/unit/netSerialDiscovery.test.ts`
     已用 `FIXTURES`、`createMockLookup`、`createFakeTailscaleExec` 驱动生产 provider
     与 `pairNetSerialTarget`（配对记录持久化 `port`）。

## 边界

- 模拟器/mock Agent 不复用生产 codec；RFC2217 测试客户端在测试里手工构造字节，
  保持独立 oracle。
- 生产代码不引用 `tests/support/`；测试仅通过真实回环 socket 或显式注入 hook 驱动
  生产模块，不 mock 掉整个 transport。
- 默认不绑定 `0.0.0.0`，不做广播/扫描；不依赖真实 Tailscale、真实串口或网络。
