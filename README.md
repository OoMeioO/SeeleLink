# SeeleLink ⚡

统一连接工具 — SSH · Serial · PowerShell · Bash · WebSocket · Android · IR · FTP · 设备 Agent

---

## 核心优势

**一个工具，全部协议。** 无需在多个终端应用之间切换。

| 类别 | 功能 |
|------|------|
| **多协议** | SSH · Serial · PowerShell · Bash · WebSocket · Android ADB · IR |
| **FTP** | 双栏浏览、上传/下载、同名自动编号、随时取消、断线保活/重连 |
| **外部控制** | Control API（133 命令，TCP `:9380`）· MCP Server（163 工具，HTTP `:9381`）|
| **设备 Agent** | 局域网自动发现 Linux 被控端：HDMI 画面/插拔、U 盘、UVC 摄像头、串口桥接、FTP（[agent/README.md](agent/README.md)）|
| **窗口自动化** | 鼠标、键盘、截图、拖拽 — 绝对坐标控制（Windows） |
| **AI 集成** | 原生 MCP/JSON-RPC 2.0 端点，OpenClaw 开箱即用 |
| **会话日志** | SSH/Serial/PS/Bash/WS 自动日志，ANSI 脱色，缓冲写入 |
| **设备工具** | Android 实时投屏（scrcpy）· ADB Bridge 反向隧道 · 操作预设 · 串口预设按钮（全局共享）|
| **安全** | 密码 AES-256-GCM 加密、Shell 注入防护、坐标范围校验、MCP/Control 访问收紧 |
| **插件** | 子进程隔离架构（`~/.seelelink/plugins/`）|
| **UI** | React + TypeScript、无边框窗口、深浅主题、VSCode 风格布局、macOS 原生红绿灯 |
| **Web UI** | 浏览器访问（`:9383`）、WebBridge 多端同步（`:9382`）|

---

## 设备 Agent（局域网被控端）

`agent/` 是一套可独立安装的 Python 被控端，把 Linux 设备变成 SeeleLink 的「子设备」：

- 桌面版通过 UDP `9399` 自动发现；设备页签和 Serial / PowerShell 显示在同一行
- **显示**：推 PNG 到 HDMI、模拟插拔、黑屏
- **USB**：U 盘 / ACM 串口 / UVC 摄像头（U 盘与摄像头互斥）
- **串口**：局域网双向桥接（WebSocket）
- **FTP**：内置 PASV FTP，可直接浏览设备文件系统

```bash
cd agent
sudo ./install.sh --name my-device   # token 自动生成到 /etc/seelelink-agent/config.json (0600)
```

详见 [agent/README.md](agent/README.md)。

---

## 快速开始

```bash
npm ci                  # Node >= 22.12；使用官方 registry 与锁文件 integrity
npm run electron:install  # 安装/校验 Electron 45.8.2 二进制（checksums.json）
npm run electron:dev   # 开发模式（构建 + 启动）
npm run build           # 仅构建
npm run test:offline    # 离线回环测试门禁
npm run dist:win        # Windows 安装包（NSIS exe）
npm run dist:mac        # macOS 安装包（pkg + dmg）
npm run mac:signing:setup  # macOS 一次性创建本地固定代码签名身份（私钥仅存登录钥匙串）
npm run mac:keychain:fix   # macOS 一次性给钥匙串条目加入 req:<designated requirement> 分区（需在终端交互输入登录钥匙串密码）
npm run mac:build:upgrade  # macOS 构建固定签名升级包（release/*-upgrade.zip + .sha256 + .meta.json + update-manifest.json）
npm run mac:upgrade -- release/SeeleLink-<version>-mac-arm64-upgrade.zip  # 命令行原地升级 /Applications/SeeleLink.app，保留 ~/.seelelink 与钥匙串
npm run publish:ota -- --notes "更新说明"  # 生成三平台预留清单/分卷/SHA256SUMS → 同步 106/177（各留最近 3 版）→ 仓库根清单+校验随 Gitee main 更新（Gitee 不传包体）
# 应用内 OTA：设置 → 关于与更新 → 软件更新 → 检查更新 / 立即升级（下载校验 → 原子替换 → 自动重启）
```

> 发布流程、签名/公证、自动更新与图标说明见 [docs/RELEASE.md](docs/RELEASE.md)；依赖治理/CI/SBOM 见 [docs/SUPPLY_CHAIN.md](docs/SUPPLY_CHAIN.md)；macOS 安装、权限（屏幕录制/辅助功能）、Gatekeeper 与构建说明见 [docs/macos.md](docs/macos.md)。
> macOS 本地更新支持应用内 OTA（设置 → 关于与更新 → 立即升级）与命令行升级包两种方式，固定签名身份 + 清单 SHA-256/签名校验，升级不再丢密码，详见 [docs/RELEASE.md](docs/RELEASE.md#macos-升级式更新固定签名身份不丢密码)。
>
> 截图黑屏？用 `npm run electron:dev -- --debug-gpu` 禁用硬件加速，或在 Settings 配置截图模式（auto / foreground / gdi）。

---

## 外部控制 API

详细文档：[中文文档](docs/README.md) · [API 参考](docs/api-reference.md) · [Control API](docs/control-api.md) · [MCP Server](docs/mcp.md)

### Control API — `9380`（TCP JSON）

```javascript
const net = require('net');
const client = new net.Socket();
client.connect(9380, '127.0.0.1', () => {
  client.write(JSON.stringify({ cmd: 'app:getInfo' }) + '\n');
});
client.on('data', d => console.log(JSON.parse(d.toString())));
```

### MCP Server — `9381`（HTTP + SSE）

OpenClaw 配置（`~/.openclaw/config.json`）：

```json
{ "mcpServers": { "SeeleLink": { "url": "http://127.0.0.1:9381/mcp" } } }
```

### Web UI — `9383`（HTTP）

在浏览器中打开 `http://localhost:9383` 访问 SeeleLink 界面，支持多端同步。

```bash
# 本地访问
# http://localhost:9383

# 局域网访问（获取局域网 IP）
# Settings → WebBridge 设置中查看局域网访问地址
```

---

## 数据存储

配置收口到单一 `config.yaml`(应用更新不动它;设置、连接与用户数据都在这一份文件里):

```text
~/.seelelink/
├── config.yaml        统一配置:settings(应用设置)+ connections(连接,密码加密)
│                      + data.namespaces(commands / ir / adbTunnels / plugins)
├── workspace/         统一工作区(logs / ftp / tmp / screenshots,可独立配置)
├── electron.log       主日志
├── debug.log          调试日志
├── logs/<Type>/       会话日志
└── plugins/<id>/      插件
```

Settings 页可查看/打开该文件;旧 config.json / connections.json / ir-data.json 首次运行自动迁移。

---

## 协议支持

| 协议 | 库 | 备注 |
|------|---|------|
| SSH | `ssh2` | TCP 直连 |
| Serial | `serialport` | 可配置波特率 |
| PowerShell | `node-pty` | ConPTY 伪终端（仅 Windows） |
| Bash | `node-pty` | Windows: Git Bash；macOS: zsh；Linux: bash |
| WebSocket | `ws` | TCP 套接字 |
| Android | `adb`（spawn）| WiFi ADB / USB |
| IR | 内置 | 串口或网络 |
| FTP | `basic-ftp` | 明文 FTP（不支持 TLS），支持 PASV/EPSV |
| 设备 Agent | Python 3（`agent/`） | UDP `9399` 发现 + HTTP `9400` + WebSocket |

---

## 平台

| 平台 | 状态 |
|------|------|
| Windows | ✅ 完整（窗口自动化/托盘/NSIS） |
| macOS | ✅ 核心功能可用（arm64 + x64，macOS 13+；发布包签名/公证，桌面自动化受限，见 [docs/macos.md](docs/macos.md)） |
| Linux | 🟡 编译通过 / 功能待验证 |

---

## License

Mozilla Public License Version 2.0
