# SeeleLink Device Agent

把一台 Linux 设备变成 SeeleLink 的「被控端」：桌面版 SeeleLink 发现它后，
可以远程控制它的 **显示输出 / USB 设备模拟（U 盘、串口、摄像头）/ 串口 / 文件传输**。
默认只绑定回环地址 `127.0.0.1`；跨主机使用请绑定 tailnet IP（WireGuard + ACL + header token）
或启用 TLS，详见下方「安全与部署」。

Agent 是纯 Python 3 标准库实现，无强制第三方依赖，可直接跑在开发板、迷你主机或普通 PC 上。
Pillow 与 ffmpeg/GStreamer 是可选加速/推流依赖，缺失时会自动回退或给出明确提示。

---

## 设计原则

1. **核心与硬件解耦**：`core/` 只负责发现、HTTP/WS、鉴权、命令路由，不知道硬件长什么样。
2. **能力按后端聚合**：每个后端（display / usb / serial / ftp）是一个能力命名空间，
   启动时自动探测，探测不到就不上报，PC 端不会出现「点了没反应」的按钮。
3. **协议复用桌面端 Control API**：命令统一为 `device:<namespace>:<action>`，
   PC 端可以直接复用现有分发逻辑。

```
agent/
├── seelelink_agent/
│   ├── core/            config / auth / ws / server / discovery / registry
│   └── backends/
│       ├── display/     x3_fb.py（X3 SDB） · x11_fullscreen.py（通用 Ubuntu）
│       ├── usb/         configfs.py（U盘 / ACM 串口 / UVC 摄像头）
│       ├── serial/      tty_bridge.py（本地串口 ↔ LAN）
│       └── ftp/         server.py（PASV FTP + JSON 目录列表）
├── systemd/seelelink-agent.service
└── install.sh
```

---

## 安装

```bash
sudo ./install.sh                                          # 默认 127.0.0.1:9400，自动生成 token
sudo ./install.sh --name x3-sdb
sudo ./install.sh --bind 100.64.0.10 --allow-plaintext     # 仅 tailnet IP 可显式启用明文
sudo ./install.sh --token-file /root/agent.token           # 从 0600 文件读取 token（推荐）
sudo ./install.sh --uninstall
```

安装后：

```
/opt/seelelink-agent/            程序（root:root）
/etc/seelelink-agent/            配置目录（seelelink:seelelink, 0700）
/etc/seelelink-agent/config.json 配置（seelelink:seelelink, 0600，含 token）
/var/lib/seelelink-agent/        状态目录（seelelink:seelelink, 0700）
systemctl status seelelink-agent
```

- Agent 以专用低权限用户 `seelelink` 运行（`install.sh` 自动创建并加入 `dialout`/`video`/`i2c`/`plugdev`/`gpio` 中存在的设备组），
  不再以 root 运行；systemd 单元带 `NoNewPrivileges`、空 `CapabilityBoundingSet`、`ProtectSystem=strict` 等加固。
  若某些硬件后端（如 configfs USB gadget、i2c）需要额外权限，请通过 udev 规则/设备组授权，而不是改回 root。
  确实需要 root 时必须显式设置 `allow_root: true` 或传 `--allow-root`。
- 安装脚本不打印 token / FTP 密码，也不输出带 token 的 URL；配置与状态目录为 0600/0700（脚本 `umask 077`，systemd 单元 `UMask=0077`）。
  请用 `sudo cat /etc/seelelink-agent/config.json` 或你自己的密钥库查看/保存 token。
- 安装脚本不再接受 `--token`（命令行参数会进入 shell 历史/进程列表）；请使用 `--token-file`（要求文件权限 0600/0400）或环境变量 `SEELELINK_AGENT_TOKEN`。
  启动 Agent 同样推荐 `--token-file` 或环境变量，不再提供 `--token` 命令行参数。

---

## 安全与部署

### 认证与传输

- token 只能放在 `Authorization: Bearer <token>` 请求头；`?token=` 查询参数会被直接拒绝（HTTP 400）。
- 未配置 token 时默认只允许回环访问；`allow_remote_without_token` 默认 `false`。
  缺 token 且绑定非回环地址会在启动时被拒绝（退出码 2），不会静默开放到局域网。
- 默认绑定 `127.0.0.1`。推荐部署：
  - **tailnet 内**：绑定 Tailscale tailnet 地址（`100.64.0.0/10` 或 `fd7a:115c:a1e0::/48`），
    设置 `token` 与 `allow_insecure_plaintext: true`；传输加密由 WireGuard 提供，ACL 限制来源节点。
  - **非 tailnet 远程**：启用 TLS（`tls_enabled: true` + `tls_cert`/`tls_key`，可选 `tls_client_ca` 要求客户端证书），
    或仅绑定 `127.0.0.1` 并通过 SSH/VPN 隧道访问。
  - 明文绑定 `0.0.0.0` 或普通 LAN 地址会被拒绝（即使设置了 `allow_insecure_plaintext`）。
- 所有日志/错误输出都会脱敏 token，请求日志丢弃查询串。
- `--print-caps` 同样执行非 root 与安全配置校验，只调用各后端的只读 `probe()` 探测能力，不实例化后端、不启动 FTP 等网络后端、不触发 USB 角色切换等硬件副作用；stdout 仅输出可解析的 JSON，诊断日志走 stderr。
- UDP 9399 发现广播默认关闭（`discovery: false`）；即使显式开启，绑定回环地址时也不会广播。
- TLS 握手在每连接线程中执行并受 `tls_handshake_timeout`（默认 5s）限制，慢/静默 TCP 连接不会阻塞 accept 循环。
- 配置中的布尔值严格解析：只接受 JSON `true`/`false` 或字符串 `"true"`/`"false"`，其他值（`1`/`"yes"`/`null` 等）启动时报错。
- FTP 默认关闭（`ftp_enabled: false`）、默认绑定 `127.0.0.1`、默认根目录 `/var/lib/seelelink-agent/ftp`，且不再有默认密码；
  启用时必须显式设置强 `ftp_password`、专用 `ftp_root`（不能是 `/`），非回环绑定仍需 `allow_insecure_plaintext` + tailnet 地址。
- 串口引用按客户端绑定：不同客户端打开同一设备各自持有 refs，非所有者不能关闭/写入；WebSocket 断开自动释放其 refs；
  会话受 `serial_session_ttl`（默认 3600s）与 `serial_idle_timeout`（默认 300s）限制并自动回收（`_op_lock` 竞争时读线程会等待重试，不会丢弃回收）。
- 串口 glob allowlist 的 realpath 目标必须仍匹配模式所在目录/文件名语义；`TIOCEXCL` 失败时打开串口直接失败（fail closed）。

### 资源与连接限制（可在 `config.json` 覆盖）

| 配置项 | 默认 | 说明 |
|---|---|---|
| `max_connections` | 32 | 并发 TCP 连接/处理线程上限，超出返回 503 |
| `max_ws_clients` | 8 | 并发 WebSocket 客户端上限 |
| `http_read_timeout` | 15 | HTTP 读超时（秒） |
| `ws_idle_timeout` | 60 | WebSocket 空闲超时（秒） |
| `ws_max_duration` | 3600 | 单 WebSocket 连接最长时长（秒） |
| `max_connection_seconds` | 3600 | 单 HTTP 连接最长时长（秒） |
| `ws_max_frame_bytes` | 1 MiB | WebSocket 单帧上限，超限以 1009 关闭且不分配载荷 |
| `ws_send_queue_max` / `ws_send_queue_max_bytes` | 256 / 1 MiB | 每 WS 客户端有界发送队列；队列满断开慢客户端，串口读线程不阻塞在 sendall |
| `http_max_body` | 32 MiB | HTTP 请求体上限，超限返回 413 |
| `rate_limit_per_second` / `rate_limit_burst` | 20 / 60 | 每客户端 HTTP/WS 握手令牌桶 |
| `ws_rate_limit_per_second` / `ws_rate_limit_burst` | 50 / 100 | 每客户端 WebSocket 消息速率 |
| `tls_handshake_timeout` | 5 | 每连接 TLS 握手超时（秒） |
| `serial_session_ttl` | 3600 | 串口会话最长存活时间（秒） |
| `serial_idle_timeout` | 300 | 串口会话空闲回收时间（秒） |

### 串口白名单与独占

- `serial_allow` 支持精确路径或 glob；打开前对设备做 `realpath` 规范化并严格匹配 allowlist，
  同时校验字符设备类型与 tty 主次设备号，拒绝路径穿越、非 allowlist 路径和非 tty 设备。
- 同一时间只允许一个串口会话：同一设备重复打开只增加 `refs` 引用计数（默认上限 `serial_max_refs: 16`），
  不同设备并发打开会被拒绝；打开时设置 `TIOCEXCL`。
- 关闭时 join 读线程并关闭 fd，使用 generation 标记防止旧读线程复活或发布旧数据；写入在生命周期锁内完成。
- 空闲/TTL 到期、热拔（EOF/EIO）、读线程 `select`/`read` 异常统一清理 session + 关闭 fd 并发布 `serial:closed`（带 `dev` 与 `reason`）；WebSocket 连接先入队 `hello` 再加入广播集合。
- 旧的 `serial:data` 广播语义保留（事件带 `dev`），桌面端仍通过 `device:serial:*` 使用。

---

## API

所有请求走 `http://<host>:9400`（TLS 时为 `https://` / `wss://`），必须带
`Authorization: Bearer <token>`；不接受 `?token=` 查询参数。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/status` | 设备状态 + 能力表 |
| GET | `/api/caps` | 仅能力表 |
| POST | `/api/command` | `{"cmd": "...", "args": {...}}` |
| GET | `/ws` | WebSocket：命令上行、事件下行（握手同样用 `Authorization` 头） |

### 命令一览

```
device:status
device:caps

# 显示
device:display:status
device:display:mode       {"width":1280,"height":720}
device:display:image      {"format":"png","data":"<base64>","fit":"contain"}
device:display:image      {"format":"raw","width":W,"height":H,"data":"<base64 rgb>"}
device:display:plug       {"on":true|false}      # 模拟 HDMI 插入 / 拔出
device:display:blank      {"on":true|false}

# USB 设备模拟
device:usb:status
device:usb:role           {"role":"host"|"device"}
device:usb:udisk:mount    {"backing":"/dev/mmcblk2p1"}   # 挂载为 U 盘
device:usb:udisk:eject                                    # 模拟拔出
device:usb:udisk:media    {"backing":"/path/to.iso"}      # 换盘（不拔插）
device:usb:serial:on                                      # 模拟 USB 串口
device:usb:serial:off

# USB 摄像头（UVC）— 与 U 盘互斥，启用摄像头会自动 unlink mass_storage
device:usb:uvc:status
device:usb:uvc:on                                         # 创建/绑定 UVC（640×480 YUY2）
device:usb:uvc:off
device:usb:uvc:image      {"format":"png","data":"<base64>"}  # 推自定义画面到 /dev/videoN

# 串口桥接
device:serial:list
device:serial:open        {"device":"/dev/ttyUSB0","baud":115200}
device:serial:write       {"data":"<base64>"}
device:serial:close

# FTP / 文件
device:ftp:status
device:ftp:list           {"path":"/"}
device:ftp:mkdir          {"path":"/dir"}
device:ftp:remove         {"path":"/file"}
```

> U 盘与 UVC 摄像头共用同一个 USB gadget，二者**互斥**：`udisk:mount` 会 unlink UVC，`uvc:on` 会 unlink `mass_storage`。ACM 串口可以独立共存。
>
> UVC 推帧优先用 `gst-launch-1.0`（v4l2sink），没有则用 `ffmpeg -f v4l2`；两者都缺失时 `uvc:image` 会返回明确错误。

### WebSocket 事件

```json
{"type":"hello",         "result": {...status...}}
{"type":"serial:data",   "dev":"/dev/ttyUSB0", "data":"<base64>"}
{"type":"serial:closed", "dev":"/dev/ttyUSB0", "reason":"idle timeout"}
```

---

## 平台能力对照

| 能力 | X3 SDB（Ubuntu 22.04） | 通用 Ubuntu 桌面 | 说明 |
|---|---|---|---|
| display | ✅ `x3_fb` | ✅ `x11_fullscreen` | X3 走 fb0 + LT8618，PC 走全屏窗口 + DPMS |
| plug（插拔） | ✅ 关 TMDS（真断信号） | ⚠️ DPMS 休眠（近似） | PC 无法真正断 HDMI 信号 |
| usb gadget | ✅ configfs | ❌ 普通 PC 无 UDC | 需要设备控制器 |
| UVC 摄像头 | ✅（建议 USB 3.0） | ❌ 普通 PC 无 UDC | configfs UVC + ffmpeg/GStreamer 推帧 |
| serial | ✅ | ✅ | termios 直连 |
| ftp | ✅ | ✅ | 内置 PASV FTP |

### X3 SDB 注意事项

1. **分辨率必须 ≤1920 宽**：4K 电视 EDID 会让内核建 4K framebuffer，
   IAR 控制器超限直接黑屏。agent 启动时会自动切到 ≤1920 的 16:9 模式（优先 1280×720）。
   **必须在 bind LT8618 驱动时切 mode**；驱动 unbound 时切 mode 会挂死板子。
   写帧按 fb stride 逐行写，4K 虚拟缓冲也不会 `EFBIG`。
2. **USB 设备模式**：dwc3 默认被 extcon 锁在 host，agent 启动时自动
   `unbind extcon` + `role=device`，之后 UDC 才出现。
3. **HDMI 插拔**：LT8618 的 i2c 客户端被驱动占用，agent 启动时 unbind 一次；
   切换过程中**不要重新 bind**，重新 probe 会重置芯片配置导致无信号。
4. **UVC**：该内核的 UVC control class 只有 `fs`/`ss`，缺 `hs`；USB 2.0 主机可能无法枚举，
   建议接 USB 3.0 口。绑定后视频节点通常为 `/dev/video8`（名称 `dwc3-gadget`）。

---

## 可选依赖

| 依赖 | 用途 | 缺失时 |
|---|---|---|
| `Pillow` | PNG 解码 / 缩放加速（X3 上 1080p 推送从 ~8s 降到 ~0.5s） | 回退到内置纯 Python 解码器 |
| `ffmpeg` 或 GStreamer（`v4l2sink`） | UVC 摄像头推帧 | `uvc:image` 返回明确错误 |

---

## 开发

```bash
# 直接运行（不装服务）
SEELELINK_AGENT_TOKEN=test python3 -m seelelink_agent --name dev --port 9400
# 或从 0600 文件读取 token
python3 -m seelelink_agent --name dev --port 9400 --token-file /path/to/token

# 只看能力探测结果
python3 -m seelelink_agent --print-caps

# 测试（在 agent/ 目录下）
python3 -m unittest discover -s tests -v
```

本地开发默认绑定 `127.0.0.1`，可直接用 `curl -H "Authorization: Bearer <token>" http://127.0.0.1:9400/api/status`。
以 root 运行时需显式加 `--allow-root`。