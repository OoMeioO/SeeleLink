# SeeleLink Documentation

This is the single English documentation index. The Chinese index is [README.md](README.md).

> **Language convention**: unsuffixed API docs (`api-reference.md`, `control-api.md`, `mcp.md`) are English; `-zh.md` files are Chinese translations. The old `-en.md` duplicates have been removed.

## Documentation Index

```
docs/
├── README.md                  # Chinese documentation index
├── README_EN.md               # English documentation index (this file)
├── architecture.md            # Architecture overview (Chinese)
├── modules.md                 # Module deep dive (Chinese)
├── DEVELOPMENT.md             # Development guide (Chinese)
├── RELEASE.md                 # Packaging, release and auto-update (Chinese)
├── macos.md                   # macOS install/permissions/build notes (Chinese)
├── TERMINAL.md                # Terminal mount-all design (Chinese)
├── IPC.md                     # IPC registry (core subset, Chinese)
├── api-reference.md           # API coverage matrix (English)
├── api-reference-zh.md        # API coverage matrix (Chinese)
├── control-api.md             # Control API reference (English)
├── control-api-zh.md          # Control API reference (Chinese)
├── mcp.md                     # MCP Server reference (English)
├── mcp-zh.md                  # MCP Server reference (Chinese)
├── generated-api-inventory.md # Generated command/tool inventory (do not edit)
├── openclaw.md                # OpenClaw integration
├── webbridge.md               # WebBridge and Web UI
├── background-autostart.md    # Background mode, tray and auto-launch
├── features-extended.md       # ADB Bridge / presets / logs / FTP / serial presets
├── scrcpy-streaming.md        # scrcpy streaming
└── TODO.md                    # TODO and completed work
```

## Quick Links

| Document | Description |
|----------|-------------|
| [api-reference.md](api-reference.md) | API coverage matrix (English) |
| [control-api.md](control-api.md) | Control API reference (English) |
| [mcp.md](mcp.md) | MCP Server reference (English) |
| [generated-api-inventory.md](generated-api-inventory.md) | **Authoritative command/tool list** (generated) |
| [openclaw.md](openclaw.md) | OpenClaw integration |
| [webbridge.md](webbridge.md) | WebBridge and Web UI |
| [features-extended.md](features-extended.md) | ADB Bridge / presets / logs / FTP / serial presets |
| [scrcpy-streaming.md](scrcpy-streaming.md) | scrcpy streaming |
| [TERMINAL.md](TERMINAL.md) | Terminal system design |
| [IPC.md](IPC.md) | IPC registry (core subset) |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Development guide |
| [RELEASE.md](RELEASE.md) | Packaging, release and auto-update |
| [macos.md](macos.md) | macOS install/permissions/build notes |
| [TODO.md](TODO.md) | TODO and completed work |

## Core Service Ports

| Service | Port | Protocol |
|---------|------|----------|
| Control API | 9380 | TCP JSON (loopback by default) |
| MCP Server | 9381 | HTTP+SSE (disabled by default) |
| WebBridge | 9382 | WebSocket (token auth) |
| Web UI | 9383 | HTTP (enter token on auth page; no token in URL) |

## Common Commands

```bash
npm install
npm run electron:dev   # development
npm run build          # build only
npm run dist:win       # Windows NSIS installer
npm run dist:mac       # macOS pkg + dmg (arm64 + x64)
npm test               # unit + offline/integration tests
npm run check:public   # public-repo secret/vendor scan
npm run gen:api        # regenerate generated-api-inventory.md
```