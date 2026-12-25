# 扩展功能:ADB Bridge · 操作预设 · 日志会话 · FTP · ADB 实时状态

这些功能此前在文档中缺失,统一补述。相关实现分布在 `electron/adb-bridge.cjs`、`electron/presets.cjs`、`electron/log-session.cjs`、`electron/ftp-ipc.cjs`。

## ADB 实时状态(标题栏徽标 + 会话在线状态)

设备状态优先走 **adb server 推送**:`electron/adb-tracker.cjs` 连接 `127.0.0.1:5037`,发送
`host:track-devices-l`(长度前缀命令),adb server 连上即推一次全量列表,之后每次设备增删/状态
变化再推;payload 与 `adb devices -l` 的行一致。与 Android Studio 同一套机制,**插拔即时可见**。

- **兜底**:tracker 连不上/中途断开(adb server 未启动、`adb kill-server`、被其他工具重启)时,
  自动切换为 **1s 轮询** `adb devices -l`(实测单次约 120ms);tracker 重连成功后自动停轮询。
- **兼容**:老 platform-tools 不支持 `track-devices-l` → 自动退回 `host:track-devices`
  (只有 id/state);两种命令都被拒 → 永久轮询。
- **自定义 server**:支持 `ADB_SERVER_SOCKET=tcp:host:port`(与 adb 官方环境变量一致)。
- tracker 在线时以推送结果为准,`adb:getStatus` 不再用一次性轮询结果覆盖它。
- **新设备快速发现**:Android 左栏订阅推送后静默重扫设备列表(不闪"扫描中"),插拔 USB 设备即时出现,不必等局域网自动扫描。
- **局域网/无线调试自动发现**:UI 自动扫描会显式扫描私有 LAN 网段 5555 端口,并调用 `adb mdns services` 解析 `_adb-tls-connect._tcp`(Android 11+ 无线调试随机端口)后 `adb connect`;自动扫描失败或本机无私有 LAN 接口时不再静默吞错,会在面板显示诊断提示(macOS 本地网络权限/防火墙提示)。Control API / WebBridge / MCP 的 `android:scanNetwork` 仍要求显式 `allowSubnetScan:true` 或 `targetIp`。
- **掉线即断开**:推送同时同步到 `androidStore.syncAdbDevices()`。设备从列表消失 / `offline` / `unauthorized` 时,对应会话立即标记 `connected=false`:头部徽标变红「已断开」、画面显示「设备已断开」、停止自动截屏、控制按钮置灰;设备回插后自动恢复「已连接」并继续刷新(会话标签保留,不丢上下文)。
- 手动 IP 连接保留(Android 左栏「手动 IP」)。
- WebBridge/IPC:`adb:getStatus`(快照);MCP:`android_devices`。
- 依赖 PATH 中的 `adb`;缺失时仅记录警告,不影响其他功能。

## ADB Bridge(ADB 反向隧道)

`adb-bridge.cjs` 把本机 adb server 经 **SSH 反向隧道**暴露给远程 Linux(调试机/面板机
`adb devices` / Android Studio 直接看到本机设备)。UI 在 **Settings → ADB Bridge**。
Windows/macOS/Linux 均可用（macOS 自动使用系统 `/usr/bin/ssh`）。

| 命令 | 说明 |
|---|---|
| `adb-bridge:status` | 本机 adb server 状态 + 设备列表 |
| `adb-bridge:start-server` | 确保 adb server 运行 |
| `adb-bridge:start` | 建立 SSH 反向隧道(`ssh -R bindPort:127.0.0.1:5037`) |
| `adb-bridge:stop` | 停止隧道 |
| `adb-bridge:tunnel-status` | 隧道运行详情 |
| `adb-bridge:list-tunnels` / `save-tunnel` / `delete-tunnel` | 已保存隧道配置(`config.yaml` 的 `data.adbTunnels`,持久化) |

隧道配置(主机/用户/SSH 端口/绑定端口/私钥)与运行态分离:配置对象存
`data.adbTunnels`,应用重启后仍在;运行中的隧道在列表显示绿点,可保存/删除。

## 操作预设(Presets)

`electron/presets.cjs` + `electron/presets/*.json`:把"操作手法"固化为可复用步骤,支持多通道变体(adb/serial/ssh),步骤里可做变量替换,执行时逐条下发并回显。

- WebBridge:`presets:list` / `presets:get`（Control API 不暴露）。
- UI:顶部标签 **操作预设**(左侧预设列表 + 右侧步骤预览/执行输出)。
- 预设可放 `~/.seelelink/plugins/<id>/presets/*.json` 随插件分发。
- JSON schema 见 [`electron/presets/_schema.md`](../electron/presets/_schema.md)。

## 日志会话(Log Sessions)

`electron/log-session.cjs`:SSH/Serial/PS/Bash/WS 自动会话日志,落盘到 `~/.seelelink/logs/<Type>/`。

- 配额:单文件滚动 + 总配额(默认 500MB)LRU 清理;UI LogSessions 页按设备分组、配额进度条超 85% 变红、删除二次确认。
- WebBridge:`log-session:start/stop/list/cleanup/delete/open/config`;MCP:`log_get_config/log_set_config/log_get_dir/log_open_folder`。
- 日志按连接自动建立(`logId` 与连接绑定);预设里的 logcat 步骤可对 Android 做定向抓取。

## FTP 客户端

`electron/ftp-ipc.cjs`:零依赖内置 FTP 客户端(不支持 TLS)。

- WebBridge/IPC:`ftp:connect/list/pwd/cwd/mkdir/delete/upload/download/cancel/disconnect`（Control API 与 MCP **没有** FTP 工具）。
- UI:页面标签 **FTP**;同名下载自动 `(1)(2)` 编号、`.part` 落盘后改名、可随时取消;e2e 测试见 `tests/ftp-e2e.cjs`(自带迷你 FTP 服务器,验证二进制完整性)。

### 路径地址栏与跳转(2026-11 修复)

- 地址栏显示**服务器返回的当前绝对路径(PWD)**:每次列目录成功后回填;相对路径/重复斜杠/大小写以服务器规范化结果为准,失败时回退到真实当前目录,不再显示"假路径"。
- 跳转支持直接粘贴:自动去首尾引号、`\` 转 `/`、去 `ftp://host` 前缀、合并重复斜杠、去末尾斜杠;回车或点「跳转」都生效(按钮不会因输入框 blur 丢失粘贴值)。
- 目录历史只记录成功后的绝对路径,失败不污染回退链。

### 连接保活与断线重连(2026-11 修复)

- **空闲保活**:每 30s 在没有业务命令时发一次 `PWD`(等效 NOOP),避免服务器把长时间空闲的控制连接踢掉(Serv-U 等常见 5~10 分钟空闲超时)。
- **断线自动重连**:会话内保存登录凭据,连接被关闭后下一次列目录/上传/下载自动重连,并尽量回到断线前目录,用户无感。
- **命令串行队列**:basic-ftp 同一时刻只允许一个任务(并发会直接关闭客户端);所有命令经 `FtpClient.run()` 排队执行,连点文件夹、保活撞上业务命令都不会断线。

## USB 红外小板(PL2303/CH340 NEC 发射,2026-11 新增)

IR 页左栏新增「红外小板 (USB)」:自动探测串口中的红外发射板,点击即打开专用遥控器。

- **自动检测**:对每个 USB 串口(manufacturer 含 Prolific/CH340/FTDI/CP210 等)以 **9600 8N1**
  发送探测帧 `A1 F1 00 FF 00`;能回 `0xF1` 的判定为红外小板(实测可区分电视 UART 与小板)。
  串口编号会随插拔变化(如 COM9→COM8),每次进 IR 页/点「检测红外小板」重新探测。
- **协议**(依据红外小板手册):**5 字节帧**
  `<header> F1 <addrHi> <addrLo> <cmd>`,整帧一次写出;小板回 `0xF1`(ACK)。
  通用电视上键 = `A1 F1 00 BF 16`;**新批次红外头 header 用 `FA`**(A1 不起作用时)。
- **内置键表**:
  - **通用电视(00 BF)**:上 `0x16` 下 `0x17` 左 `0x19` 右 `0x18` 确认 `0x15`,
    返回 `0x48` 主页 `0x94` 菜单 `0x14` 设置 `0x0F` 音量- `0x43` 音量+ `0x44` 静音 `0x0E` 待机 `0x0D`,
    浮层 `0xDD` 直播 `0x90` 小聚 `0xCE` 语音 `0xD5`
  - **工厂遥控器(00 BF / FC)**:信号源/图像/宽高比/快进/暂停/退出/出厂设置/屏检/老化/MAC
  - **Android TV(88 77)**、**Android TV 移动定制(22 DD)**、**投影仪(21 DE)**：
    Android TV 通用键值
- **遥控器**:方向键/确认/返回/主页/菜单/设置/音量±/静音/电源 + 扩展键;首字节 A1/FA 切换;
  「自定义 NEC 帧」(地址 4 位 + 命令 2 位)和「原始十六进制帧」两个高级入口,发送结果显示帧内容与 ACK。
- **占用提示**:小板串口被其他程序(串口调试助手/另一个 SeeleLink 实例)占用时,侧栏显示黄色
  「被占用」并提示关掉占用程序;Serial 页的「可用串口」与新建连接弹窗会自动隐藏红外小板串口
  (只给 IR 页使用)。
- 实测:UI 点击 上/下/左/右/确认,电视 `/dev/input/event0`(电视 IR 接收器)
  依次上报 `KEY_UP/KEY_DOWN/KEY_LEFT/KEY_RIGHT/KEY_ENTER`。
- 实现:`electron/ir-board.cjs`(探测/连接/发送/原始字节)+ `src/ui/components/IrBoardRemote.tsx`;
  浏览器(WebBridge)模式不支持(本机 USB 设备)。

## Serial 串口热插拔(2026-11 新增)

进入 Serial 页面后,左栏后台每 **2 秒** 刷新一次可用 COM 口(`SerialPort.list()`,单次约 10~50ms):

- 左栏顶部显示「可用串口 (N)」,插拔 USB 串口自动出现/消失,不用重开「新建连接」弹窗;
- 点击串口直接用 **115200** 打开会话(与 Android 设备列表一致,不落库);同一串口已打开时聚焦原标签,不重复开;
- 「新建连接」弹窗的 Baud Rate 默认值同样是 115200。

## Serial 预设指令按钮(2026-09 新增)

每个串口会话终端顶部有一条「指令」按钮条(⚙ 配置可选):

- 每个按钮 = 一组指令行(lines),点击后**逐行发送并自动补回车**(与手工按回车一致),
  例如两行 `su` / `logcat | grep -iE "myapp"` 即实现 `su⏎ logcat⏎`;
- 按钮显示名与指令内容分开配置,可增删/排序,数量不限(≥10 无压力);
- **全局共享**:所有打开的串口会话读写同一组按钮,任意标签保存后其它标签即时同步;
- 落盘:`config.yaml` 的 `data.serialPresets.__global__`;旧版按连接 id 保存的配置首次读取时自动迁移。

## IR:电视 ADB 按键指令(2026-09 新增)

`IRCommandDef` 新增 `adbArgs`(ADB 按键/命令,如 `shell input keyevent 19`):

- ADB 连接的设备,指令配置了 `adbArgs` 时直接 `adb -s <设备> <adbArgs>` 执行,不再发
  `com.irremote.transmit` 广播(广播依赖设备 ROM 支持,标准系统常无效);
- 内置「电视」设备类型 + 17 条默认按键指令(上下左右/确认/返回/主页/菜单/音量±/静音/
  频道±/电源/信号源/播放暂停/停止,keyevent 值沉淀自 src/ui/keycodes.ts);
- 指令库 → 添加/编辑指令 → 「发送方式」选 ADB 按键/命令,输入 `shell input keyevent <码>`,
  或直接用下方「电视按键」快捷按钮填充。
