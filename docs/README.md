# SeeleLink 文档

本文档目录是 SeeleLink 的唯一中文文档索引。英文索引见 [README_EN.md](README_EN.md)。

> **语言约定**：无语言后缀的 API 文档（`api-reference.md`、`control-api.md`、`mcp.md`）正文为英文；`-zh.md` 为中文完整版。`-en.md` 旧副本已删除。

## 文档索引

```
docs/
├── README.md                  # 文档索引（本文档）
├── README_EN.md               # English documentation index
├── architecture.md            # 架构总览
├── modules.md                 # 模块详解
├── DEVELOPMENT.md             # 开发指南（Windows / macOS / Linux）
├── RELEASE.md                 # 打包、发布、签名与自动更新
├── SUPPLY_CHAIN.md            # 依赖治理、CI、SBOM 与发布/更新完整性
├── ELECTRON_UPGRADE.md        # Electron 30 → 45 升级评估与验证记录
├── macos.md                   # macOS 安装、权限、构建与已知限制
├── TERMINAL.md                # 终端 mount-all 设计
├── IPC.md                     # IPC 通道注册表（核心子集）
├── api-reference.md           # API 覆盖矩阵（English）
├── api-reference-zh.md        # API 覆盖矩阵（中文）
├── control-api.md             # Control API 参考（English）
├── control-api-zh.md          # Control API 参考（中文）
├── mcp.md                     # MCP Server 参考（English）
├── mcp-zh.md                  # MCP Server 参考（中文）
├── generated-api-inventory.md # 自动生成的命令/工具清单（勿手改）
├── openclaw.md                # OpenClaw 集成
├── webbridge.md               # WebBridge 与 Web UI
├── background-autostart.md    # 后台模式、托盘与开机自启
├── features-extended.md       # ADB Bridge / 预设 / 日志会话 / FTP / 串口预设
├── scrcpy-streaming.md        # scrcpy 实时投屏
└── TODO.md                    # 待办与已完成记录
```

## 快速链接

| 文档 | 说明 |
|------|------|
| [architecture.md](architecture.md) | 架构总览 |
| [modules.md](modules.md) | 模块详解 |
| [DEVELOPMENT.md](DEVELOPMENT.md) | 开发、构建、调试与测试 |
| [RELEASE.md](RELEASE.md) | 打包、发布、更新与签名 |
| [SUPPLY_CHAIN.md](SUPPLY_CHAIN.md) | 依赖治理、CI 门禁、SBOM、更新校验 |
| [ELECTRON_UPGRADE.md](ELECTRON_UPGRADE.md) | Electron 升级评估与验证记录 |
| [macos.md](macos.md) | macOS 安装/权限/构建/已知限制 |
| [api-reference.md](api-reference.md) | API 覆盖矩阵（English） |
| [api-reference-zh.md](api-reference-zh.md) | API 覆盖矩阵（中文） |
| [control-api.md](control-api.md) | Control API（English） |
| [control-api-zh.md](control-api-zh.md) | Control API（中文） |
| [mcp.md](mcp.md) | MCP Server（English） |
| [mcp-zh.md](mcp-zh.md) | MCP Server（中文） |
| [generated-api-inventory.md](generated-api-inventory.md) | **权威命令/工具清单**（自动生成） |
| [openclaw.md](openclaw.md) | OpenClaw 集成 |
| [webbridge.md](webbridge.md) | WebBridge 与 Web UI |
| [background-autostart.md](background-autostart.md) | 后台模式、托盘与开机自启 |
| [features-extended.md](features-extended.md) | ADB Bridge / 预设 / 日志 / FTP / 串口预设 |
| [scrcpy-streaming.md](scrcpy-streaming.md) | scrcpy 实时投屏 |
| [TERMINAL.md](TERMINAL.md) | 终端系统设计 |
| [IPC.md](IPC.md) | IPC 通道注册表（核心子集） |
| [TODO.md](TODO.md) | 待办与已完成记录 |

## 核心服务端口

| 服务 | 端口 | 协议 |
|------|------|------|
| Control API | 9380 | TCP JSON（默认仅 127.0.0.1） |
| MCP Server | 9381 | HTTP+SSE（默认关闭，可在 Settings 启用） |
| WebBridge | 9382 | WebSocket（token 鉴权） |
| Web UI | 9383 | HTTP（认证页输入 token，URL 不含 token） |

## 常用命令

```bash
npm ci
npm run electron:install  # 安装/校验 Electron 45.8.2 二进制（checksums.json）
npm run electron:dev   # 开发模式
npm run build          # 仅构建
npm run dist:win       # Windows NSIS 安装包
npm run dist:mac       # macOS pkg + dmg（arm64 + x64）
npm run mac:signing:setup  # macOS 一次性创建本地固定代码签名身份
npm run mac:keychain:fix   # macOS 一次性为 safeStorage 条目加入 req:<DR> 分区（终端交互输入登录钥匙串密码）
npm run mac:build:upgrade  # macOS 构建固定签名升级包（zip + sha256 + meta + update-manifest.json）
npm run mac:upgrade -- <upgrade.zip>  # macOS 命令行原地升级（保留 ~/.seelelink 与钥匙串）
npm run publish:ota -- --notes "更新说明"  # 生成三平台预留清单/分卷/SHA256SUMS → 同步 106/177（各留最近 3 版）→ 仓库根清单+校验随 Gitee main 更新（Gitee 不传包体）
# 应用内 OTA：设置 → 关于与更新 → 软件更新 → 检查更新 / 立即升级（清单 + zip 原地替换 + 自动重启）
npm run test:unit      # Vitest 单测
npm run test:offline   # 离线回环门禁
npm run test:electron  # Electron E2E
npm test               # 单测 + 在线集成（需运行中的 9380/9381）
npm run check:deps     # 依赖来源/完整性/安装脚本门禁
npm run audit          # 生产依赖审计
npm run sbom           # 生成 CycloneDX SBOM
npm run check:public   # 公开仓库脱敏扫描
npm run gen:api        # 重新生成 generated-api-inventory.md
```
