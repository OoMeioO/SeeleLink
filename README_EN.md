# SeeleLink ⚡

Unified Connector Tool — SSH · Serial · PowerShell · Bash · WebSocket · Android · IR · FTP · Device Agent

---

## Highlights

**One tool, every protocol.** No more juggling multiple terminal apps.

| Category | What you get |
|----------|--------------|
| **Multi-Protocol** | SSH · Serial · PowerShell · Bash · WebSocket · Android ADB · IR |
| **FTP** | Dual-pane browse, upload/download, auto-numbered duplicate names, cancel anytime, keepalive/reconnect |
| **External Control** | Control API (133 commands, TCP `:9380`) · MCP Server (163 tools, HTTP `:9381`) |
| **Device Agent** | Auto-discover Linux agents on the LAN: HDMI image/plug, USB disk, UVC camera, serial bridge, FTP ([agent/README.md](agent/README.md)) |
| **UI Automation** | Mouse, keyboard, screenshot, drag — absolute coordinates (Windows) |
| **AI Integration** | Native MCP/JSON-RPC 2.0 endpoint, OpenClaw-ready |
| **Session Logging** | ANSI-stripped logs for SSH/Serial/PS/Bash/WS with buffered writes |
| **Device Tools** | Android scrcpy streaming · ADB Bridge reverse tunnel · Operation presets · Global serial preset buttons |
| **Security** | AES-256-GCM encrypted passwords, shell-injection guards, stricter MCP/Control access |
| **Plugin System** | Isolated subprocess plugins (`~/.seelelink/plugins/`) |
| **UI** | React + TypeScript, dark/light themes, VSCode-style layout, native macOS traffic lights |
| **Web UI** | Browser access (`:9383`), WebBridge multi-client sync (`:9382`) |

---

## Device Agent (LAN-controlled endpoint)

`agent/` is a standalone Python agent that turns a Linux device into a SeeleLink sub-device:

- Discovered over UDP `9399`; device tabs share the same tab row as Serial / PowerShell
- **Display**: push PNG to HDMI, simulate plug/unplug, blank
- **USB**: mass storage / ACM serial / UVC camera (U disk and camera are mutually exclusive)
- **Serial**: bidirectional LAN bridge over WebSocket
- **FTP**: built-in PASV FTP server

```bash
cd agent
sudo ./install.sh --name my-device   # token generated into /etc/seelelink-agent/config.json (0600)
```

See [agent/README.md](agent/README.md).

---

## Quick Start

```bash
npm ci                  # Node >= 22.12; official registry + lockfile integrity
npm run electron:install  # install/verify Electron 45.8.2 binary (checksums.json)
npm run electron:dev   # development (build + launch)
npm run build          # build only
npm run test:offline    # offline loopback test gate
npm run dist:win       # Windows installer (NSIS exe)
npm run dist:mac       # macOS installer (pkg + dmg, arm64 + x64)
npm run mac:signing:setup  # one-time local stable code-signing identity (key stays in login Keychain)
npm run mac:keychain:fix   # one-time: add req:<designated requirement> to the Keychain item partition list (interactive Owner prompt)
npm run mac:build:upgrade  # build signed in-place upgrade zip (release/*-upgrade.zip + .sha256 + .meta.json + update-manifest.json)
npm run mac:upgrade -- release/SeeleLink-<version>-mac-arm64-upgrade.zip  # upgrade /Applications/SeeleLink.app in place, keeping ~/.seelelink and Keychain
npm run publish:ota -- --notes "notes"  # build 3-platform-reserved manifest/parts/SHA256SUMS, sync 106/177 (keep latest 3 versions), commit manifest+checksums to Gitee main (no package bodies on Gitee)
# In-app OTA: Settings → About & Updates → Software Update → Check / Upgrade Now (download+verify → atomic replace → auto restart)
```

> Release, signing/notarization, auto-update and icon notes: [docs/RELEASE.md](docs/RELEASE.md).
> Dependency governance, CI and SBOM: [docs/SUPPLY_CHAIN.md](docs/SUPPLY_CHAIN.md).
> macOS install, permissions (Screen Recording/Accessibility), Gatekeeper and build notes: [docs/macos.md](docs/macos.md).
> For local macOS updates use the upgrade-package flow (stable signing identity; saved passwords survive upgrades), see [docs/RELEASE.md](docs/RELEASE.md).
>
> Screenshot black screen? Use `npm run electron:dev -- --debug-gpu` to disable hardware acceleration, or configure the capture mode in Settings (auto / foreground / gdi).

---

## External Control APIs

Docs: [Chinese index](docs/README.md) · [English index](docs/README_EN.md) · [API Reference](docs/api-reference.md) · [Control API](docs/control-api.md) · [MCP Server](docs/mcp.md)

### Control API — `9380` (TCP JSON)

```javascript
const net = require('net');
const client = new net.Socket();
client.connect(9380, '127.0.0.1', () => {
  client.write(JSON.stringify({ cmd: 'app:getInfo' }) + '\n');
});
client.on('data', d => console.log(JSON.parse(d.toString())));
```

### MCP Server — `9381` (HTTP + SSE)

OpenClaw config (`~/.openclaw/config.json`):

```json
{ "mcpServers": { "SeeleLink": { "url": "http://127.0.0.1:9381/mcp" } } }
```

### Web UI — `9383` (HTTP)

Open `http://localhost:9383` in a browser with multi-client sync support.

```bash
# Local access
# http://localhost:9383

# LAN access (get IP from Settings)
# Settings → WebBridge to find the LAN access address
```

---

## Data Storage

All settings, connections and user data live in a single `config.yaml`:

```text
~/.seelelink/
├── config.yaml         settings + connections (encrypted passwords) + data.*
├── workspace/          unified workspace (logs / ftp / tmp / screenshots)
├── electron.log        main log
├── debug.log           debug log
├── logs/<Type>/        session logs
└── plugins/<id>/       plugins
```

Legacy `config.json` / `connections.json` / `ir-data.json` are migrated on first run.

---

## Protocol Support

| Protocol | Library | Notes |
|----------|---------|-------|
| SSH | `ssh2` | TCP socket |
| Serial | `serialport` | Configurable baud rate |
| PowerShell | `node-pty` | ConPTY pseudoterminal (Windows only) |
| Bash | `node-pty` | Windows: Git Bash; macOS: zsh; Linux: bash |
| WebSocket | `ws` | TCP socket |
| Android | `adb` (spawn) | WiFi ADB / USB |
| IR | built-in | Serial or network |
| FTP | `basic-ftp` | Plain FTP (no TLS), PASV/EPSV |
| Device Agent | Python 3 (`agent/`) | UDP `9399` discovery + HTTP `9400` + WebSocket |

---

## Platform

| Platform | Status |
|----------|--------|
| Windows | ✅ Full (window automation, tray, NSIS) |
| macOS | ✅ Core features (arm64 + x64, macOS 13+; release builds signed/notarized, automation limited — see [docs/macos.md](docs/macos.md)) |
| Linux | 🟡 Builds / functionality unverified |

---

## License

Mozilla Public License Version 2.0
