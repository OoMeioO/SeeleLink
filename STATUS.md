# SeeleLink — 项目状态

> 维护者：SeeleLink 项目主 session（lead）。其他 session 只读，有更新请 handoff 给 lead。
> 最后更新：2026-12-24
> v4.3 已合入：`main @ cd19720`（`seelelink-v43` 经 `--ff-only` 合并，提交链 `d0a0a70 → c45029c → fe1a061 → 46c59f8 → 6a2af94 → 987b411 → cd19720`）；Kiana 隐藏模式 GUI 验收 **105/105 PASS**（`runs/seelelink-ui-redesign-20261223/gui-acceptance-v43-kiana.md` §11，验收对象 `cd19720` / 代码 `987b411`，无 BLK/HIGH/MED 残余）。
> 交互测试扩充已合入：`tests/interaction-coverage @ 974d093` 经 `--ff-only` 合入 `main @ 974d093`（提交链 `4af7413 → 42055d4 → 8852816 → 2b8e4be → 974d093`）；180 项 hidden 交互套件 173 PASS / 0 FAIL / 7 SKIP，12 项缺陷 D-01..D-12 全部修复关闭，Kiana 复测通过；本 STATUS 更新提交为合并后最终 main，已推送 Gitee `origin/main` 与 GitHub `main`（同一 commit，`git ls-remote` 已核对）。

## 项目定位

统一连接工具 — SSH · Serial · PowerShell · Bash · WebSocket · Android · IR · FTP · 设备 Agent。
Electron + React + TypeScript；对外提供 Control API（:9380）、MCP Server（:9381）、WebBridge（:9382）、Web UI（:9383）。

- 主目录：`/Users/mei/Workspace/projects/SeeleLink`
- 主分支：`main`（v4.3 Omni 壳已合并，合并提交 `cd19720`；阶段 0 + 阶段 2 已合并）
  - Gitee `origin/main` 与 GitHub `main` 均已对齐到 v4.3 合并后的最终 main（`git ls-remote` 已核对；GitHub 使用 HTTPS 推送，不改动 SSH 跟踪引用）
  - CI：**未启用 GitHub Actions、未跑 CI**（`.github/workflows/` 为空，工作流文件在 `.github/workflows-disabled/`）
  - 工作树：干净（`STATUS.md` 已纳入跟踪）
- 项目位置约定：SeeleLink 保留在 `/Users/mei/Workspace/projects/SeeleLink`（Orca Workspace 项目组），不再迁移到 Home/workspace/projects；orca 核心区为 `/Users/mei/orca`（Home 控制面 + infra）

## 当前任务 / 分支

| 分支（worktree） | 状态 | 提交 | 内容 | 遗留 / 下一步 |
|---|---|---|---|---|
| `main`（`/Users/mei/Workspace/projects/SeeleLink`） | v4.3 Omni 壳已合并（ff-only），已推 Gitee/GitHub；本机已安装并启动 | `cd19720` + STATUS 更新 | 阶段 0 + 阶段 2 + Omni v4.3：7 域左栏（展开/仅图标/隐藏）+ 5 控件全局栏 + 首页/会话标签/状态栏精简 + 设置 6 分区（工具/集成收纳）+ 域面板私有工具折叠区 + GUI 验收修复（HIGH-01、MED-01/02） | 未跑 CI；发布前矩阵与真实平台走查待补 |
| `seelelink-v43`（`/Users/mei/orca/workspaces/SeeleLink/seelelink-v43`） | 已 ff-only 合并入 `main`（保留分支与 worktree 备查） | `cd19720` | Omni v4.3 实现 + GUI 修复（`c45029c`..`cd19720`） | 已合并，无未合并提交 |
| `tests/interaction-coverage`（`/Users/mei/orca/workspaces/SeeleLink/interaction-coverage`） | 已 ff-only 合并入 `main`（保留分支与 worktree 备查） | `974d093` | 隐藏交互测试扩充（shell/settings/journeys/coverage 180 项）+ 交互缺陷 D-01..D-12 修复 | 已合并，无未合并提交；worktree 内未跟踪报告与 run 目录副本重复，未提交 |

**已清理（2026-12-22 晚 ~ 2026-12-23）**：

- worktree：`p0-lane-a/b/c`、`phase0-retest-r3`、`seelelink-shortcuts-fixes`、`p0-integration`、`phase2-core/sim/ui/review/integration` 均已移除；`/Users/mei/orca/workspaces/` 已清空，`git worktree list` 仅剩 `main`。
- 本地分支：11 个已并入 `main` 的分支（`feat/device-agent-uvc`、`p0-integration`、`p0-lane-a-agent`、`p0-lane-b-control`、`p0-lane-c-ci`、`phase0-retest-r3`、`phase2-core`、`phase2-integration`、`phase2-review`、`phase2-sim`、`phase2-ui`）已删除，本地仅剩 `main`。
- 孤儿远程跟踪引用 `refs/remotes/gh-https/*` 已删除。
- Gitee 远端仍保留已合并分支 `origin/develop`、`origin/feat/device-agent-uvc`（均在 `1406c25`，已并入 `main`），是否删除待 Owner 决定。

## 已合并历史（阶段 0 / 阶段 2）

- 阶段 2 集成分支 `phase2-integration @ 768148b`：Device Agent HTTP/WS transport、tailnet 配对/发现、Tailnet 串口 UI、跨运行时测试；codex r2 复测通过（`phase2-review-r2-codex.md`）；Kiro 独立评审通过（`phase2-kiro-review.md`，3 个中等风险建议留待阶段 3/发布前：pair 仅 IPC/token 绑定 peer、请求级 tls 收紧、客户端背压）。
- 阶段 0 集成分支 `fix/phase0-integration @ 5315ba3`（已含在 `768148b` 中）：Lane A（0.1/0.3 Device Agent 认证/传输加固 + 串口白名单/并发）、Lane B（0.4 控制面暴露/SSRF + 0.7 回归缺陷 + 四入口契约）、Lane C（0.8 测试与供应链门禁；Electron 30→45、Vite 8、Vitest 4.1.12）；codex 第七次独立复测通过（`phase0-retest-r7-codex.md`，无阻塞，低残余）。
- `seelelink-shortcuts-fixes`（快捷键/剪贴板修复 + 三轮审计条件 + 安全日志脱敏）已合入 `main`，worktree 已清理。
- 只读审计/调查（`teilnet-audit-evidence`、`teilnet-bronya-investigate`）记录保留在 run 目录中。

## 2026-12-22 晚 ~ 12-23 验证记录

- `768148b` 上：`typecheck` 通过；`test:unit` 52 files / 572 passed / 2 skipped（Node + Electron 双运行时）；`test:agent` 77 passed；`test:offline` 3/3；`test:electron` 40 passed / 2 unverified（真实 IME、Windows/Linux 矩阵）；在线 `control-api-tcp` 34 passed、`mcp-api-http` 24 passed、`feature-coverage` 91 passed / 32 skipped（macOS 桌面自动化按平台跳过）；`npm run build` 通过。
- `283af3f` 上：Kiana 本地 Electron GUI 复测 **35/35 项 PASS**（首轮 `768148b` 27/29，中危端口校验缺陷与 3 项低危已修复关闭）；报告 `phase2-gui-test-kiana.md` §8，证据 `evidence/phase2-gui-kiana/retest-283af3f/`。低残余：真实 Tailscale/MagicDNS/WireGuard/ACL 与真实 UART 不在范围；Bronya 沙箱内 6 个跨运行时单测因 PTY 资源限制失败，建议在非受限环境另行复跑确认。
- 独立评审：codex 第二次复测通过（`phase2-review-r2-codex.md`）；Kiro 独立评审通过（`phase2-kiro-review.md`）。
- **最终结论（2026-12-23 盘点整理）**：阶段 0 + 阶段 2 已合并到 `main @ 283af3f` 并推送 Gitee；GUI 验收复测通过；除发布前平台矩阵与阶段 3 建议外无阻塞缺陷。

## 2026-12-23 v4.3 Omni 壳实现记录

- 分支：`seelelink-v43`（worktree `/Users/mei/orca/workspaces/SeeleLink/seelelink-v43`），基于 `main @ d0a0a70`，提交 `c45029c`（实现）..`cd19720`（含 `fe1a061`、`46c59f8`、`6a2af94`、`987b411`、`cd19720`）；实现时未合并 main、未推送、未跑 CI（`.github/workflows-disabled` 未动），已于当日稍后 ff-only 合并入 main（见下节）。
- 范围：按 `sidebar-inventory-v4.md`（Owner R-0001 / item 90）与 `optimization-v4.md` §11 实现 P0/P1/P2；经典布局 `data-nav-tab`/旧 DOM 保持不变，`window:switchTab` 全部 `TabType` 在 Omni 下经设置页可达、经典下保持原页。
- 本机验证（hidden/offscreen，无可见 Electron 窗口）：
  - `npm run typecheck` 通过。
  - `npx vitest run`：59 files / 760 passed / 2 skipped。
  - `npm run build` 通过；`node tests/run-all.cjs --offline` 3/3 passed。
  - `node tests/electron/followup.e2e.cjs`（`--hidden`）：40 passed / 0 failed / 2 skipped-unverified。
  - `node tests/electron/v43-omni.e2e.cjs`（`--hidden`，新增）：21 passed / 0 failed。
- 报告：`/Users/mei/Workspace/team/runs/seelelink-ui-redesign-20261223/v43-implementation-bronya.md`；证据：`.../evidence/v43-bronya/`（5 张截图 + 结果 JSON）。
- 遗留：ADB Bridge 嵌入沿用现有 `AdbBridgeSettings`（而非 `AdbBridgeToolView`，避免设置内双左栏）；IR 指令库轻入口落在 IR 域面板折叠区 + IR 会话 PaneHeader「更多」；真实 Windows/Linux 与 100/125/150% 缩放走查待 Kiana GUI 验收。

## 2026-12-23 v4.3 合并与交付记录

- 验收：Kiana 独立隐藏模式 GUI 复测 **105/105 PASS**（`cd19720` / 代码 `987b411`，无 BLK/HIGH/MED 残余；报告 `gui-acceptance-v43-kiana.md` §11）；首轮 HIGH-01、MED-01/02 已由 `987b411` 修复并复测关闭。
- 合并：`main` 确认是 `seelelink-v43` 祖先，`git merge --ff-only seelelink-v43` 成功，合并提交 `cd19720`；未改写历史、未强推、未跑 CI。
- 推送：Gitee `origin/main` 与 GitHub `main` 均推送到合并后最终 main（含本 STATUS 更新提交），`git ls-remote` 核对两者 hash 一致；GitHub 走 HTTPS，`.github/workflows-disabled` 保持不动。
- 本机安装：在最终 main 上重新构建 macOS arm64（Electron 45.8.2）并替换 `/Applications/SeeleLink.app`；旧版 app 备份至 `~/Library/Application Support/seelelink-backup/`（不覆盖既有 `SeeleLink-0.1.0.app`）；用户数据 `~/Library/Application Support/seelelink`、`~/.seelelink` 保留；启动验证与证据见 `macos-install-v43-bronya.md`。

## 2026-12-24 交互测试扩充合并与交付记录

- 验收：Kiana 复测通过（`tests/interaction-coverage @ 974d093`）：原 180 项 hidden 套件 **173 PASS / 0 FAIL / 7 SKIP**；12 项缺陷 **D-01..D-12 全部关闭**；`typecheck`、`test:unit` 770、ui-smoke 32、offline 3/3、v43-omni 24、followup 40 全过；无残留、无可见窗口。报告见 `runs/seelelink-ui-redesign-20261223/interaction-tests-kiana.md`、`interaction-fixes-bronya.md`、`interaction-support-bronya.md`。
- 合并：`main` 确认是 `tests/interaction-coverage` 祖先，`git merge --ff-only tests/interaction-coverage` 成功，合并提交 `974d093`（提交链 `4af7413 → 42055d4 → 8852816 → 2b8e4be → 974d093`）；未改写历史、未强推、未跑 CI。
- 推送：Gitee `origin/main` 与 GitHub `main` 均推送到合并后最终 main（含本 STATUS 更新提交），`git ls-remote` 核对两者 hash 一致；GitHub 走 HTTPS，`.github/workflows-disabled` 保持不动。
- 本机安装：在最终 main 上重新构建 macOS arm64（Electron 45.8.2）并替换 `/Applications/SeeleLink.app`；旧版 app 带时间戳备份至 `~/Library/Application Support/seelelink-backup/`；用户数据 `~/Library/Application Support/seelelink`、`~/.seelelink` 保留；启动验证与证据见 `macos-install-interaction-bronya.md`。

## 待 Owner 确认 / 决策

1. TeilNet 后续范围：已定「tailnet = Tailscale；先修 Device Agent 与控制面，再接入；本机回环/simulator 验收，无真机」。仍需明确设备侧协议、发现方式、串口参数等契约（见 `teilnet-check-report.md` §1.2–1.5）后才能进入实现。
2. 发布前：补跑真实 IME 与 Windows/Linux Electron 矩阵；在非受限环境复跑跨运行时单测。
3. Gitee 远端已合并分支 `origin/develop`、`origin/feat/device-agent-uvc` 是否删除（需 push 外部变更）。
4. ~~`STATUS.md` 是否纳入 git 跟踪~~（已纳入并在 main 上跟踪）。
5. `bronya-workspace` 的定义/位置。
6. Orca 项目按真实仓库逐个注册 vs 只注册清单目录。
7. 重构时机（阶段 0 已收尾，可拍板）。

## 项目约定

- lead session 只做只读汇总/确认，不改主 worktree 代码/分支。
- 待确认项以 Orca item（`needs-you`，带 project 标签）为唯一真理来源，STATUS.md 是人读镜像。
- worker handoff 发给项目 lead 或 Seele-总协调。
- Rita 只做提醒/日报（按项目分组）。

## 已定决策

- 2026-12-23：清理收尾：删除 11 个已合并本地分支、`phase2-integration` 等全部任务 worktree 与孤儿 `gh-https/*` 引用；`main @ 283af3f` 为唯一本地分支与 worktree；run 产物统一在 `/Users/mei/Workspace/team/runs/`。
- 2026-12-22：主入口采用「项目 lead session（项目级确认）+ Seele Home Chat（跨项目/优先级）」。
- 2026-12-22：项目位置：SeeleLink 保留在 `/Users/mei/Workspace/projects/SeeleLink`（Orca Workspace 项目组），不再迁移到 Home/workspace/projects；orca 核心区为 `/Users/mei/orca`（Home 控制面 + infra）。
- 2026-12-22：阶段 0 收尾：codex 第七次独立复测通过（无阻塞，低残余）。
- 2026-12-22：TeilNet = Tailscale tailnet，传输层按 WireGuard + ACL；先修 Device Agent（A-02/A-03/B-03）与控制面（C-01 等）再接入；SeeleLink 用本机回环/simulator 验收，无真实设备。
- 2026-12-21：shortcuts 复测 PASS（D-1..D-5 verified）；随后审计条件修复并合入 `main @ d85a3db`。

## 相关产物

run 产物根目录：`/Users/mei/Workspace/team/runs/`

- `/Users/mei/Workspace/team/runs/seelelink-shortcuts-20261220/`
- `/Users/mei/Workspace/team/runs/seelelink-ui-redesign-20261223/`（含 `v43-implementation-bronya.md`、`evidence/v43-bronya/`）
- `/Users/mei/Workspace/team/runs/teilnet-check-20261222/`（含 `phase2-gui-test-kiana.md`、`phase2-review-r2-codex.md`、`phase2-kiro-review.md`、`phase0-retest-r7-codex.md`、`teilnet-check-report.md` 等）
- `/Users/mei/Workspace/team/runs/atelier-feishu-conflict-20261222/`、`/Users/mei/Workspace/team/runs/macey-theme-matrix-20261222/`、`/Users/mei/Workspace/team/runs/workspace-home-audit-20261222/`、`/Users/mei/Workspace/team/runs/agents-workspace-inventory-20261223/`

## 任务 session 索引

| 任务 | Orca session id |
|---|---|
| p0-lane-a-agent | `e02f3f09-c052-4f1c-92e2-627815eeb64a` |
| p0-lane-b-control | `2345428c-7f34-46a3-a4c0-cef9db3fd2b3` |
| p0-lane-c-ci | `e4dee295-a50a-4ac8-a5ab-a5528ef36978` |
| seelelink-shortcuts-fixes | `ab9cce3b-be33-4920-9e3f-e684c30e0fbb` |
| teilnet-audit-evidence | `506d6050-99f7-494e-a5a6-23ecbc6690c1` |
| teilnet-bronya-investigate | `9c086657-915f-42b8-82cf-16c3a64116fc` |
