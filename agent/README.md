# SeeleLink Device Agent

把一台 Linux 设备变成 SeeleLink 的「被控端」：桌面版 SeeleLink 在局域网里自动发现它，
然后远程控制它的 **显示输出 / USB 设备模拟（U 盘、串口、摄像头）/ 串口 / 文件传输**。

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
sudo ./install.sh                       # 默认端口 9400，自动生成 token
sudo ./install.sh --name x3-sdb --token mysecret
sudo ./install.sh --uninstall
```

安装后：

```
/opt/seelelink-agent/            程序
/etc/seelelink-agent/config.json 配置（含 token）
systemctl status seelelink-agent
```

---

## API

所有请求走 `http://<host>:9400`，带 `Authorization: Bearer <token>` 或 `?token=`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/status` | 设备状态 + 能力表 |
| GET | `/api/caps` | 仅能力表 |
| POST | `/api/command` | `{"cmd": "...", "args": {...}}` |
| GET | `/ws` | WebSocket：命令上行、事件下行 |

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
{"type":"hello",       "result": {...status...}}
{"type":"serial:data", "dev":"/dev/ttyUSB0", "data":"<base64>"}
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
python3 -m seelelink_agent --name dev --port 9400 --token test

# 只看能力探测结果
python3 -m seelelink_agent --print-caps

# 测试
python3 -m unittest discover -s tests
```