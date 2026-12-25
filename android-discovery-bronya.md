# android-discovery-bronya — SeeleLink Mac Android 局域网设备自动发现修复报告

- 工作区：`/Users/mei/orca/workspaces/SeeleLink/fix-android-discovery`
- 分支：`fix-android-discovery`
- 基线：`main @ f764f25`
- 实现提交：**`2220653`**（`fix(android): restore automatic LAN/mDNS device discovery`）
- MR/PR：**https://github.com/OoMeioO/SeeleLink/pull/1**（GitHub PR #1，base `main`，未批准/未合并；未推 main；未跑 CI）
- 日期：2026-12-24
- 约束核对：未改动 `/Applications/SeeleLink.app`；未触碰 106/177；所有 Electron 验证均通过 hidden/offscreen wrapper + `--hidden --use-mock-keychain --password-store=basic`；独立 HOME/userData；测试后无残留 harness/dev Electron 进程或临时 runDir。

---

## 1. 结论摘要

SeeleLink Mac 上 Android「一直没有设备/自动发现没反应」的**主因**是：

1. 自动发现路径把 `allowSubnetScan` 传成 `false`，被 main 的 F0-07 门禁直接拒绝，且 `quiet=true` 时错误被静默吞掉；经典布局的自动扫描因此从未扫过局域网，默认 Omni 布局进入 Android 域甚至只跑 `adb devices`，没有自动 LAN 扫描。
2. 仅扫描 TCP 5555，没有实现 mDNS 发现；Android 11+ 无线调试（`_adb-tls-connect._tcp` 随机端口）永远发现不了。
3. macOS 下把 Tailscale/VPN/utun/link-local 等非物理 LAN 接口也按 `/24` 扫，且忽略 netmask。
4. `adb devices -l` 状态解析把 `device:`（产品代号）误当连接状态，unauthorized/offline 设备可能被标成 connected。
5. 自动扫描失败无任何诊断；macOS 本地网络权限/Bonjour 声明和提示不足。

已在分支修复并补齐单元测试 + hidden/offscreen E2E；真实 Android 实机与重新打包后的 TCC/Info.plist 生效需 Owner 实机确认（见 §6）。

---

## 2. Mac 上 Android 设备发现完整链路（修复前）

1. **ADB 可执行文件解析**：`electron/main.cjs` 启动时 `ensureAdbOnPath()` 把平台适配器搜索目录加入 `PATH`（macOS：`ANDROID_HOME`/`ANDROID_SDK_ROOT`、`/opt/homebrew/bin`、`/usr/local/bin`、`~/Library/Android/sdk/platform-tools`、`~/Android/Sdk/platform-tools`）；`findAdbPath()` 用 `which adb` + 搜索目录，缓存 30s。
2. **adb server 设备推送**：`startAdbTracker()` 用 `AdbTracker` 连接 `127.0.0.1:5037`（或 `ADB_SERVER_SOCKET`）发 `host:track-devices-l`，不支持时退回 `host:track-devices`，连不上则 1s 轮询 `adb devices -l`；变化推送 `adb:status-changed` 给渲染层。
3. **渲染层 Android store**：`src/ui/store/androidStore.ts`
   - `scanDevices()` 调 `execAdb(['devices','-l'])` 解析 USB/WiFi 已配对设备；
   - `refreshDevices()` = `scanDevices(true)` + `doLanScan(true)`；
   - `doLanScan(quiet)` 调 `androidGetLocalIp()` 取本机 IPv4，再调 `androidScanNetwork({ timeout: 2000, allowSubnetScan: !quiet })`；
   - `handleLanDiscovery()` 手动按钮调 `doLanScan(false)`；
   - 自动扫描：经典 `AndroidDeviceSidebar` 默认开启（`localStorage` 非 `'0'`），无设备 5s / 有设备 30s；Omni `LibrarySidebar` 进入 Android 域只调 `scanDevices(true)`，无自动 LAN 扫描/开关。
4. **main 扫描**：`electron/main.cjs` `scanAndroidNetwork(options)`（F0-07）要求 `targetIp` 或 `allowSubnetScan:true`，否则直接拒绝；通过后扫本机所有非 internal IPv4 的 `/24` 的 5555 端口，再 `adb connect` + `getprop`。注释声称支持 mDNS，但实现没有 mDNS。
5. **权限/配置**：
   - `package.json` mac.extendInfo 已有 `NSLocalNetworkUsageDescription`，无 `NSBonjourServices`；
   - `build/entitlements.mac.plist` 仅 JIT/unsigned-executable-memory，无 app-sandbox（非沙箱应用不需要 network client/server entitlement）；
   - `settings.device.allowLocalNetwork` / `lanAllowlist` 是 **Device Agent（9400/UDP 9399）** 的策略，不参与 Android ADB 发现（Android 扫描走 main 的 `scanAndroidNetwork` + `adb`）。
6. **UI 状态**：`androidStore` 的 `usbDevices/networkDevices/lanDiscoveredDevices` 合并展示在经典左栏与 Omni Android 域面板；`error` 仅在手动扫描或手动连接失败时显示。

---

## 3. 根因与复现证据

### 根因 1（主因）：自动发现被 F0-07 门禁拒绝且静默吞错

- 位置：`src/ui/store/androidStore.ts` 原 `doLanScan`：
  ```ts
  const result = await window.electronAPI?.androidScanNetwork({ timeout: 2000, allowSubnetScan: !quiet });
  ```
- 自动路径 `refreshDevices()` / `backgroundScan()` 均传 `quiet=true` → `allowSubnetScan:false` 且无 `targetIp`；
- `electron/main.cjs` `scanAndroidNetwork` 命中 `if (!targetIp && !allowSubnetScan)`，返回 `{ ok:false, error:'implicit subnet scan disabled; provide targetIp or explicit allowSubnetScan:true', devices:[] }`；
- `doLanScan` 的 `setFail` 仅在 `!quiet` 时写 `error`，所以自动扫描没有任何错误提示，设备列表永远为空。
- 复现（修复前，`tsx` 脚本 + mock `electronAPI` 模拟 main 门禁）：`refreshDevices(true)` 调用 `androidScanNetwork({"timeout":2000,"allowSubnetScan":false})`，返回拒绝错误；store 结果 `lanDiscoveredDevices=[]`、`error=""`。
- Omni 默认布局额外缺失：`LibrarySidebar` 进入 Android 域只调用 `androidScan(true)`（adb 列表），没有任何自动 LAN 扫描；只有经典布局有「自动扫描」复选框，但同样被门禁废掉。

### 根因 2：没有 mDNS 发现（Android 11+ 无线调试随机端口）

- 原 `scanAndroidNetwork` 只做 5555 TCP 探测；Android 11+ Wireless Debugging 通过 mDNS 广告 `_adb-tls-connect._tcp` + 随机端口，5555 不开放，所以永远扫不到。
- 本机真实 `adb`（platform-tools 37.0.3）支持 `adb mdns services`，输出 `List of discovered mdns services` + `<instance>\t_adb-tls-connect._tcp\t<ip>:<port>`。

### 根因 3：macOS 扫描网卡/网段选择

- 旧实现遍历 `os.networkInterfaces()` 所有非 internal IPv4，按 `/24` 扫；macOS 常见 `utun*`（Tailscale/VPN）、`awdl*`/`llw*`（link-local）等都会被误扫；`netmask` 被忽略（`/25` 会扫出界、`/16` 只扫本机 `/24`）。
- 修复后仅扫 RFC1918 私网物理接口（跳过 `lo/utun/awdl/llw/gif/stf/ap/nan` 等），按 netmask 精确计算（`/25`、`/24` 等），大于 `/24` 的网段封顶到本机所在 `/24`（最多 254 个地址）。

### 根因 4：`adb devices -l` 状态解析错误

- 旧 `parseDeviceInfo` 用 `/device:(\S+)/` 判断 `unauthorized`/`offline`；但 `adb devices -l` 中 `device:` 是产品代号（如 `device:mock`），状态在第 2 列。`unauthorized`/`offline` 行通常没有 `device:` 字段，会被默认标成 `connected`；若在线设备代号恰为 `offline` 则被误标断开。
- 修复：新增纯函数 `parseAdbDevicesOutput` 从第 2 列取状态；`connect()` 对网络设备也按 `adb devices -l` 真实 state 判断，未授权/离线给出明确错误。

### 根因 5：权限/诊断

- macOS 本地网络权限（TCC）与 Bonjour：已有 `NSLocalNetworkUsageDescription`，新增 `NSBonjourServices`（`_adb-tls-connect._tcp`、`_adb-tls-pairing._tcp`）。
- 自动扫描失败（无本机 IP、无私有 LAN 接口、大量探测超时）不再静默：新增 `discoveryNote` 在面板展示；大量超时（>=90%）提示检查「系统设置 → 隐私与安全性 → 本地网络」/网段/防火墙。
- `settings.device.allowLocalNetwork/lanAllowlist` 经核对不拦截 Android ADB 发现（仅 Device Agent）；本次未改其默认关闭策略。

---

## 4. 改动清单（实现提交 `2220653`）

| 文件 | 改动 |
|---|---|
| `electron/android-network.cjs` | 抽出 `planAndroidScanTargets` / `parseAdbMdnsServices` / `discoverAdbMdnsServices` / `probeTcpPort` / `scanAndroidNetworkCore`；保留 `findLocalIpForTarget` / `validateAndroidScanTarget` |
| `electron/main.cjs` | `scanAndroidNetwork` 保留 F0-07 门禁与 target/port 校验，委托 `scanAndroidNetworkCore`；Control API / WebBridge / MCP 隐式 /24 限制不变 |
| `src/ui/store/androidStore.ts` | UI 自动/手动扫描显式 `allowSubnetScan:true`；新增 `discoveryNote`；修复 `adb devices -l` 状态解析；网络连接检查真实 state；扫描防重入 |
| `src/ui/components/useAndroidAutoScan.ts`（新） | Omni / 经典共用自动扫描调度（无设备 5s / 有设备 30s） |
| `src/ui/components/LibrarySidebar.tsx` | Omni Android 域进入即刷新 adb + LAN/mDNS；新增默认开启「自动扫描」开关与诊断提示；刷新按钮触发完整刷新 |
| `src/ui/components/AndroidDeviceSidebar.tsx` | 使用共享自动扫描 hook，显示诊断提示 |
| `src/ui/App.tsx` | ⌘K「扫描 Android 设备」改为完整 `refreshDevices()` |
| `src/ui/electronAPI.ts` / `types.ts` / `webAPI.ts` | 补充扫描结果类型（`openPorts/mdnsServices/timeouts/hint`） |
| `package.json` | mac.extendInfo 增加 `NSBonjourServices` |
| `docs/modules.md` / `docs/features-extended.md` | 更新 Android 发现说明 |
| `tests/electron/support/hidden/bin/adb` | fake adb 支持 `FAKE_ADB_MDNS_FILE` 与 `-s <id> get-state` |
| `tests/unit/androidDiscovery.test.ts`（新） | 26 项单测：子网规划/网卡过滤/mDNS 解析/核心扫描/store 自动发现/静默失败诊断/状态解析/接线不变量 |
| `tests/electron/android-discovery.e2e.cjs`（新） | 10 项 hidden/offscreen E2E：Omni + 经典布局自动发现 mDNS 无线调试设备、隐藏窗口与清理校验 |

---

## 5. 验证与测试结果（实现提交 `2220653` 本地构建）

| 验证 | 结果 |
|---|---|
| `npm run typecheck` | 通过（0 error） |
| `npm run test:unit` | **61 files / 796 passed / 2 skipped**（新增 `androidDiscovery.test.ts` 26/26；既有测试无回归） |
| `npm run build` | 通过（Vite + copy-assets） |
| `npm run test:offline` | **3/3 passed**（UI build smoke / FTP e2e / Log Session quota+roll） |
| `node tests/electron/android-discovery.e2e.cjs`（新增 hidden E2E） | **10 passed / 0 failed**（Omni + 经典布局均未点手动扫描即自动发现 mDNS 设备；窗口 hidden/offscreen/mock keychain；无残留 Electron、runDir 已清理） |
| `node tests/electron/interaction-shell.e2e.cjs`（hidden） | **75 passed / 0 failed**（含 DOMAIN-ANDROID、DOMAIN-ANDROID-ERROR-*） |
| `node tests/electron/interaction-journeys.e2e.cjs`（hidden） | **33 passed / 1 failed**；唯一失败 `JOURNEY-CLEANUP`：`frontBefore=Orca / frontAfter=Google Chrome` 环境焦点变化，`residual=[]`、`runDirRemoved=true`、`securityAfter=[]`；所有 Android 用例 PASS |
| `node tests/electron/v43-omni.e2e.cjs`（hidden） | 首轮 `OMNI-TIP` hover 时序抖动，复跑 **24 passed / 0 failed** |
| 本机真实接口/真实 adb 冒烟（无真机） | `scanAndroidNetworkCore({allowSubnetScan:true,timeout:500,adbPath:~/Library/Android/sdk/platform-tools/adb})` 仅扫 `en1 192.168.137.74/24` 254 地址，`adb mdns services` 正常，耗时 ~1.0s；无设备时返回本地网络权限/超时诊断 hint |
| 修复后复现脚本 | `refreshDevices(true)` 发出 `allowSubnetScan:true`，发现模拟 LAN 设备 `192.168.137.50:5555`，`discoveryNote` 记录发现数量 |

测试环境说明：
- 本机 macOS 27.2.1（TCC 本地网络权限生效）；真实 adb `~/Library/Android/sdk/platform-tools/adb`（37.0.3），无真实 Android 设备。
- 本机网络仅 `en1 192.168.137.74/24`（无其他私有 IPv4；utun/awdl 等已被过滤）。
- 测试后清理：新增 hidden E2E 自清理 runDir/进程；开发期真实 `adb mdns services` 曾拉起 adb server，但本机已运行的 `/Applications/SeeleLink.app` 会按需重启 adb server（属已安装应用行为，未杀应用/未改应用）。

---

## 6. 风险 / 限制 / 需 Owner 实机确认

### 风险与限制

- 本机无真实 Android 设备；mDNS/TCP 扫描链路用 fake adb + mock mDNS 输出 + 单测/隐藏 E2E 验证，**实机行为需 Owner 确认**。
- macOS 本地网络权限是系统 TCC：若曾拒绝，需在「系统设置 → 隐私与安全性 → 本地网络」允许 SeeleLink；`NSBonjourServices` 需重新打包安装后生效（本任务未动 `/Applications/SeeleLink.app`）。
- 自动扫描默认只扫本机 RFC1918 私网物理接口，大于 `/24` 的网段封顶到本机 `/24`；不扫 IPv6/CGNAT/公网/VPN。非标准端口且未通过 mDNS 广告的设备仍需手动 IP。
- mDNS 依赖 platform-tools `adb mdns services`（旧版 adb 不支持时非致命，仍走 5555 扫描）。
- F0-07 安全门禁保持不变：Control API / WebBridge / MCP 仍必须显式 `allowSubnetScan:true` 或 `targetIp`；仅本地 UI 自动/手动发现显式 opt-in。
- 未合并 PR、未推 main、未跑 CI；未改 `settings.device.allowLocalNetwork/lanAllowlist` 默认值（与 Android ADB 发现无关）。

### 可验证条件 / 需 Owner 实机确认项

1. **旧式 `adb tcpip 5555` 设备**：设备与 Mac 同一 Wi-Fi/网段、5555 可达；打开 Omni Android 域或经典 Android 页，不点「局域网扫描」，5s 内应自动出现设备并可连接；adb 日志应出现 `connect <ip>:5555`。
2. **Android 11+ 无线调试**：设备开启 Wireless Debugging 并与本机 adb 配对；`adb mdns services` 应列出 `_adb-tls-connect._tcp`；自动扫描应通过 mDNS 发现随机端口设备；未配对/拒绝授权时应显示「待授权」而非绿色已连接。
3. **权限/防火墙**：关闭 SeeleLink 本地网络权限或阻断防火墙时，面板应显示「大量超时/本地网络权限」诊断；恢复后设备重新出现。
4. **macOS adb 路径**：打包 App 从 Finder 启动（无终端 PATH）时应能找到 `~/Library/Android/sdk/platform-tools/adb`、`/opt/homebrew/bin/adb` 或 `ANDROID_HOME`；`~/.seelelink/electron.log` 有 `ADB resolved` / `[ADB] Found ...`。
5. **USB 与手动 IP 回归**：USB 设备列表、手动 IP 成功/失败提示、经典/Omni 布局行为不变。
6. **打包后 Info.plist**：确认 `NSLocalNetworkUsageDescription` 与 `NSBonjourServices` 写入 `.app`；首次扫描触发 macOS 本地网络授权弹窗并能记住允许状态。
