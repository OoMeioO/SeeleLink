# SeeleLink 文档

本文档目录提供 SeeleLink 项目的完整中文文档索引。

## 文档索引

```
docs/
├── README.md              # 文档索引（本文档）
├── README_EN.md          # Project Introduction (English)
├── index.md              # 中文文档目录
├── index-en.md           # English Documentation Directory
├── architecture.md        # 架构总览（中文）
├── modules.md           # 模块详解（中文）
├── api-reference.md      # API 参考（中文）
├── api-reference-en.md   # API Reference (English)
├── control-api.md        # Control API 详解（中文）
├── control-api-en.md     # Control API Reference (English)
├── mcp.md               # MCP Server 详解（中文）
├── mcp-en.md            # MCP Server Reference (English)
├── openclaw.md          # OpenClaw 集成指南
├── TERMINAL.md          # 终端系统设计（中文）
├── IPC.md               # IPC 通道注册表（中文）
├── DEVELOPMENT.md       # 开发指南（中文）
├── webbridge.md         # WebBridge 与 Web UI（新增）
├── background-autostart.md # 后台模式/托盘/开机自启（新增）
├── features-extended.md # ADB Bridge/预设/日志会话/FTP（新增）
├── generated-api-inventory.md # 自动生成的命令/工具清单
└── TODO.md             # 待办清单
```

> 说明:部分英文文档(architecture-en 等)尚未编写,英文内容请以 `README_EN.md` 与各文件中的内联英文注释为准;索引中的 -en 条目已移除,待补写后再恢复。

## 快速链接

| 文档 | 说明 |
|------|------|
| [index.md](index.md) | 中文文档目录 |
| [architecture.md](architecture.md) | 架构总览 |
| [modules.md](modules.md) | 模块详解 |
| [api-reference.md](api-reference.md) | 完整 API 覆盖状态表 |
| [control-api.md](control-api.md) | Control API 详解(最新完整命令见 [generated-api-inventory.md](generated-api-inventory.md)) |
| [mcp.md](mcp.md) | MCP Server 详解(最新完整工具见 [generated-api-inventory.md](generated-api-inventory.md)) |
| [openclaw.md](openclaw.md) | OpenClaw 集成 |
| [webbridge.md](webbridge.md) | WebBridge 与 Web UI |
| [background-autostart.md](background-autostart.md) | 后台模式、托盘与开机自启 |
| [features-extended.md](features-extended.md) | ADB Bridge/操作预设/日志会话/FTP |
| [TERMINAL.md](TERMINAL.md) | 终端系统设计 |
| [IPC.md](IPC.md) | IPC 通道注册表 |
| [DEVELOPMENT.md](DEVELOPMENT.md) | 开发指南 |
| [RELEASE.md](RELEASE.md) | 打包、发布与自动更新 |

## 核心服务端口

| 服务 | 端口 | 协议 |
|------|------|------|
| Control API | 9380 | TCP JSON |
| MCP Server | 9381 | HTTP+SSE(默认关闭,可在 Settings 启用) |
| WebBridge | 9382 | WebSocket(token 鉴权) |
| Web UI | 9383 | HTTP(浏览器访问,`?token=` 携带 token) |

## 启动命令

```bash
npm install
npm run electron:dev   # 开发模式
npm run build          # 构建
npm run package        # 打包
npm test               # 运行测试
```
