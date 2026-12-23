# v43-gui-fixes-bronya — v4.3 GUI 验收 HIGH-01 + MED-01/02 修复报告

- 工作区：`/Users/mei/orca/workspaces/SeeleLink/seelelink-v43`
- 分支：`seelelink-v43`
- 实现提交：**`987b411`**（`fix(ui): add command palette direct entries and Android connect error feedback`；父提交 `6a2af94`）
- 报告文件随其后的 docs 提交入库（HEAD 即包含代码、测试与本报告）
- 日期：2026-12-23
- 范围：只修复 Kiana v4.3 GUI 验收报告中的 HIGH-01、MED-01、MED-02；LOW/OBS-01 按约定不改；未动 `/Applications/SeeleLink.app`、未动 106/177、未合并 main、未推远端、未跑 CI。

---

## 1. 变更摘要

### HIGH-01（高）— ⌘K 无法到达 IR 指令库
- `src/ui/commandActions.ts`：新增 UI-only 动作 `ui:openIrLibrary`（label「打开 IR 指令库」，hint「设置 → 工具 → IR 指令库（命令库 / 序列 / 类型配置）」）；`CommandActionContext` 增加 `openIrLibrary`；`PaletteTabType` 增加 UI 路由 `ir-library`；同时把 `ui:newIr` 的 hint 从「打开 IR 设备页（遥控器 / 指令库）」改为「打开 IR 设备页（遥控器）」，避免继续误导并避免搜索「IR 指令库」只命中新建 IR 设备。
- `src/ui/components/commandPaletteModel.ts`：`PALETTE_PAGES` 新增 `{ tab: 'ir-library', label: 'IR 指令库', hint: 'IR 指令库（设置 → 工具：命令库 / 序列 / 类型配置）' }`；`ir` 页 hint 改为「IR 遥控器与设备」（`page:ir` 仍为 IR 遥控页）；主搜索新增「页面」分组，把匹配的页面/工具项直接展示在主搜索结果中。
- `src/ui/App.tsx`：`applySwitchTab` 对 `ir-library` 直接 `goTool('ir-library')`（Omni 下切到 设置→工具→IR 指令库并设 `irLibraryTab='commands'`；经典布局下切到 IR 页指令库）；`commandActionContext.openIrLibrary` 绑定 `goTool('ir-library')`。
- 结果：⌘K 主搜索输入「IR 指令库」一步出现 `action:ui:openIrLibrary` 与 `page:ir-library`，点击后 `settings=true`、`irLibraryPanel=true`、`ir-page` 渲染、`activeTab=settings`、指令库 tab active；页面子模式搜索「IR 指令库」命中 `page:ir-library` 并打开同一位置。

### MED-01（中）— ⌘K 的 ADB Bridge 不是一步直达
- `src/ui/commandActions.ts`：新增 UI-only 动作 `ui:openAdbBridge`（label「打开 ADB Bridge」，hint「设置 → 集成 → ADB Bridge（ADB 反向隧道）」）；`CommandActionContext` 增加 `openAdbBridge`。
- `src/ui/App.tsx`：`commandActionContext.openAdbBridge` 绑定 `applySwitchTab('adb-bridge')`（Omni 下进入 设置→集成，经典布局回落到设置页，避免经典布局停在无内容 tab）。
- `src/ui/components/commandPaletteModel.ts`：主搜索「页面」分组同时直接展示 `page:adb-bridge`。
- 结果：⌘K 主搜索输入「ADB Bridge」一步出现 `action:ui:openAdbBridge` 与 `page:adb-bridge`，点击后 `settings=true`、设置分区 `integrations`、`service-card-adb-bridge` 可见、`activeTab=settings`；「切换页面…」子模式 `page:adb-bridge` 仍可用。

### MED-02（中）— Android 手动 IP 连接失败在已有设备列表时无反馈
- `src/ui/components/LibrarySidebar.tsx`：Android 域面板在 `androidDevices.length > 0` 分支新增独立错误条 `<div data-testid="domain-error-android" role="alert">`，显示 `androidError`；空态分支 `domain-empty-android` 保持原样（仍显示 `androidError || '未发现设备'`）。
- `src/ui/store/androidStore.ts`：
  - `connect` 中 `adb connect` 后的固定等待从 1000ms 降为 300ms，使失败更快写入 `error`（`adb connect` 本身是同步返回；避免用户在 900ms 内仍看不到反馈的竞态）。
  - `manualConnect` 失败时保留输入框地址（仅成功时清空 `manualIp`），便于用户修正重试。
- 结果：设备列表非空时手动 IP `192.0.2.1:5555` 连接失败后，面板在设备列表上方显示「连接失败: 连接失败，请确认设备已开启无线ADB」，输入值保留，不建立会话；空设备列表仍显示空态错误行。

### 测试更新
- `tests/unit/commandPalette.test.ts`：注册 `ui:openIrLibrary` / `ui:openAdbBridge`、执行上下文、主搜索一步直达断言、pages 模式 `ir-library` 断言、确认 `ui:newIr` 不再命中「IR 指令库」。
- `tests/unit/v43DomainSidebar.test.ts`：新增 HIGH-01/MED-01 接线静态断言与 MED-02 错误条/保留输入断言。
- `tests/unit/androidConnect.test.ts`：新增手动 IP 失败写入错误、保留输入、仅显式 connect 的回归用例。
- `tests/electron/v43-omni.e2e.cjs`：新增 `OMNI-PALETTE-IR-LIBRARY`、`OMNI-PALETTE-ADB-BRIDGE`、`OMNI-PALETTE-PAGES-IR-LIBRARY` 三项隐藏 E2E；启动参数补充 `--use-mock-keychain --password-store=basic`。
- `tests/electron/followup.e2e.cjs`：启动参数补充 `--use-mock-keychain --password-store=basic`。
- 本地隐藏验证脚本与 offscreen wrapper 放在 `scripts-local/`（已 gitignore，未提交），不污染仓库。

---

## 2. 测试结果（均在实现提交 `987b411` 的本地构建上执行）

| 命令 / 验证 | 结果 |
|---|---|
| `npm run typecheck` | 通过（0 error） |
| `npm run test:unit` | **59 files passed / 764 passed / 2 skipped**（原 760 + 4 个新增用例） |
| `npm run build` | 通过（Vite + copy-assets） |
| `npm run test:offline` | **3/3 passed**（UI smoke、FTP e2e、Log quota/roll） |
| `node tests/ui-smoke.cjs` | **32 passed / 0 failed** |
| hidden `tests/electron/followup.e2e.cjs`（offscreen wrapper + mock keychain） | **40 passed / 0 failed / 2 unverified**（真实 IME、Windows/Linux 矩阵，与 Kiana 报告一致） |
| hidden `tests/electron/v43-omni.e2e.cjs`（offscreen wrapper + mock keychain） | **24 passed / 0 failed**（原 21 + 3 项新 ⌘K 直达检查） |
| 本地定向 hidden GUI 回归（offscreen wrapper + fake adb + mock keychain） | **9 passed / 0 failed** |

定向 hidden GUI 回归明细（`scripts-local/v43-fix-verify.cjs`，证据日志 `/tmp/v43-fix-targeted.log` / `/tmp/v43-fix-targeted-results.json`）：

- `HIDDEN`：窗口 `visible=false / focused=false / focusable=false / offscreen=true / show=false`，dock 隐藏，mock keychain `safeStorage` 往返成功。
- `7.5-palette-adb-bridge-direct`：PASS（主搜索一步命中并打开 设置→集成 ADB Bridge）。
- `7.6-palette-ir-library-direct`：PASS（主搜索命中 `action:ui:openIrLibrary` / `page:ir-library`，打开 设置→工具→IR 指令库，`ir-page` 与指令库 tab 可见）。
- `7.6a-palette-ir-library-reachable`：PASS（页面子模式搜索「IR 指令库」→ `page:ir-library` → 设置→工具→IR 指令库）。
- `7.6b-ir-remote-page-regression`：PASS（`page:ir` / 「IR 红外」仍打开 IR 遥控页，`activeTab=ir`、`settings=false`）。
- `4.3b2-android-manual-ip-error-feedback`：PASS（已有 `MOCK123` 设备时，手动 IP 失败出现 `domain-error-android` alert，正文含「连接失败」，设备仍在列表，输入保留，0 会话）。
- `4.3b2-empty-state-regression`：PASS（设备列表为空时错误仍显示在 `domain-empty-android` 空态行，未重复渲染错误条）。
- `ERRORS`：无 renderer pageerror/console error。
- `AUDIT`：所有测试窗口审计均为隐藏/offscreen（3 份 audit 文件全部 `visible=false / focused=false / dockVisible=false`）；测试后无残留测试 Electron 或 SecurityAgent。

硬约束核对：
- 所有 Electron 验证均通过 offscreen wrapper（强制 `show:false`、`focusable:false`、`skipTaskbar:true`、`offscreen:true`、`paintWhenInitiallyHidden:true`，屏蔽 show/focus 并隐藏 dock），并显式传 `--hidden --use-mock-keychain --password-store=basic`；未弹出任何可见窗口。
- 未触碰 `/Applications/SeeleLink.app`、106/177、真实 `~/.seelelink` / `~/Library/Application Support/seelelink`；未合并 main、未推远端、未跑 CI。
- `electron/` 与 `src/ui/netSerial*` 无改动（相对 `6a2af94` 保持契约检查通过）。

---

## 3. 给 Kiana 的复测步骤（验收项 3、8 + 回归）

复测对象：`seelelink-v43` @ `987b411`（或包含本报告的 HEAD；代码与 `987b411` 相同）。继续使用 hidden/offscreen wrapper + `--hidden --use-mock-keychain --password-store=basic`，fake adb 保持 `MOCK123 device ...` 行为。

### 验收项 8 — ⌘K 轻入口（HIGH-01 / MED-01）
1. Omni 布局首页按 `⌘K`，输入 `IR 指令库`：
   - 主搜索结果应包含 `[data-palette-row="action:ui:openIrLibrary"]`（设置分组，文案「打开 IR 指令库 / 设置 → 工具 → IR 指令库…」）和 `[data-palette-row="page:ir-library"]`（页面分组，文案「IR 指令库」）。
   - 点击任一结果后断言：`[data-testid="settings-page"]`、`[data-testid="settings-tool-panel-ir-library"]`、其内部 `[data-testid="ir-page"]` 均存在；`settings-ir-tab-commands` 的 `data-active="true"`；`__seelelink_active_tab_type === 'settings'`。
   - 旧的 `action:ui:newIr` 不再匹配「IR 指令库」。
2. 页面子模式：`⌘K` → 点击 `action:window:switchTab` 进入 `pages` 模式 → 输入 `IR 指令库`：
   - 现在应只出现 `[data-palette-row="page:ir-library"]`（`page:ir` 已不再匹配「指令库」）；点击后进入 设置→工具→IR 指令库（与步骤 1 断言一致）。
   - **注意**：原 harness 的 7.6a 固定点击 `page:ir`；`page:ir` 语义仍是「IR 红外」遥控页（已回归验证），复测 7.6a 请改为点击 `page:ir-library`（或直接点击主搜索的 `action:ui:openIrLibrary`）。
3. Omni 首页按 `⌘K`，输入 `ADB Bridge`：
   - 主搜索结果应包含 `[data-palette-row="action:ui:openAdbBridge"]` 与 `[data-palette-row="page:adb-bridge"]`。
   - 点击后断言：`[data-testid="settings-page"]`、`[data-testid="service-card-adb-bridge"]` 可见；当前设置分区为 `integrations`；`__seelelink_active_tab_type === 'settings'`。
   - 「切换页面…」子模式 `page:adb-bridge` 仍可达（7.5a fallback 保留）。
4. 其余项 8 轻入口（预设、日志会话、主题、布局、返回首页、连接右键「用预设运行」、检查器日志、IR 会话「更多：IR 指令库」）不受影响，可原样回归。

### 验收项 3 — Android 手动 IP 失败反馈（MED-02）
1. 进入 Android 域面板，等待 fake adb 发现 `[data-discovery-item="android:MOCK123"]`（设备列表非空）。
2. 在 `input[aria-label="手动 IP"]` 输入 `192.0.2.1:5555`，点击 `[data-testid="android-manual-connect"]`。
3. 断言 fake adb 日志出现 `["connect","192.0.2.1:5555"]` 与后续 `["devices","-l"]`；约 300–600ms 内页面出现 `[data-testid="domain-error-android"]`（`role="alert"`），正文包含「连接失败」；设备 `MOCK123` 仍在列表中；输入框保留 `192.0.2.1:5555`；无会话建立（`[data-testid="session-tabs"]` 数量 0）。
   - 失败提示不再依赖空态分支；原 900ms 等待窗口内即可看到（`connect` 后等待已从 1000ms 调整为 300ms）。
4. 空态回归：fake adb `devices` 返回空列表时，手动 IP 失败仍显示在 `[data-testid="domain-empty-android"]` 内（含「连接失败」），且不重复渲染 `domain-error-android`。

### 回归项
- `npm run typecheck`、`npm run test:unit`（预期 59 files / 764 passed / 2 skipped）、`npm run build`、`node tests/ui-smoke.cjs`（32/32）、`npm run test:offline`（3/3）。
- hidden `tests/electron/followup.e2e.cjs`（40/0/2）与 `tests/electron/v43-omni.e2e.cjs`（24/0，含 3 项新 ⌘K 直达检查）。
- Omni/经典 `window:switchTab` 全 14 个 `TabType`（`ir` 仍为 IR 遥控页，`adb-bridge` 仍路由设置集成）、`page:ir` 仍打开 IR 遥控页、设置 6 分区/工具嵌入、域左栏三态、TerminalPanel keep-alive 等既有项。
- 仓库 `electron/` 与 `src/ui/netSerial*` 相对 `6a2af94` 无 diff。

---

## 4. 未决 / 备注

- LOW/OBS-01（上下文「新建连接」vs 全局栏唯一）按任务备注不改。
- Keychain 弹窗事件非产品缺陷；本次 e2e 已统一补 `--use-mock-keychain --password-store=basic`，复测请继续保持。
- 本报告中的本地定向 harness（`scripts-local/v43-fix-verify.cjs`、offscreen wrapper、fake adb）位于 gitignored 的 `scripts-local/`，未提交；Kiana 可沿用其 `evidence/v43-kiana/harness/` 并按上述新选择器复测。
