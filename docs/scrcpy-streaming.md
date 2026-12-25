# scrcpy 实时投屏（视频 + 返控）

> 2026-11 新增。Android 页从「1s `screencap` 截图轮询」升级为「scrcpy 4.1 实时视频 + 控制 socket」，
> 保留截图链路作为兜底与 Agent/保存截图用途。

## 1. 效果

- 画面：H.264 硬编 → WebCodecs 解码 → canvas，实测 1080p 静态画面 10–22fps、画面变化时更高（fps 统计的是**实际解码帧**，静态画面 MediaCodec 会跳帧，属正常）。
- 兼容推流（`screenrecord` 回退）：部分电视（如 Hisense VIDAA Android 11）的 `MediaCodec` 构造会因 `sys.his.mm.appname` 属性写入失败而抛 `failed to set system property`，scrcpy server 无法起视频编码。此时主进程自动回退到 `adb exec-out screenrecord --output-format=h264 -` 原始 H.264 流（实测 720p/1080p 均约 30fps、首帧 ~400ms），控制通道优先用 scrcpy control-only（`video=false`，不触发 MediaCodec），再兜底 `adb shell input`。
- 交互：鼠标点击/拖拽 = 触摸 DOWN/MOVE/UP；滚轮 = scroll；键盘 = keycode；右侧 D-pad/QuickKeys 在投屏中走控制 socket（否则回退 `adb shell input`）。
- 失败回退：server 起不来 / 设备不支持 `app_process` / 解码失败 → 自动回到原来的 1s 截图轮询，工具栏显示「投屏失败 + 重试」。

## 2. 架构

```
┌────────────────────────── Electron main ──────────────────────────┐
│ ScrcpyManager (electron/scrcpy/session.cjs)                       │
│   ├─ adb push scrcpy-server → /data/local/tmp/...-4.1.jar         │
│   ├─ adb forward tcp:0 localabstract:scrcpy_<scid>                │
│   ├─ adb shell CLASSPATH=... app_process ... Server 4.1 ...        │
│   ├─ 视频 socket: dummy byte → 64B 设备名 → u32 codec → 12B 包循环 │
│   └─ 控制 socket: INJECT_TOUCH / KEYCODE / SCROLL / ...            │
│   └─ 失败回退: ScreenRecordSession                                │
│        ├─ adb exec-out screenrecord --output-format=h264 -         │
│        ├─ AnnexBParser: SPS/PPS→config, first_mb_in_slice→frame    │
│        └─ 控制: ScrcpyControlSession(video=false) → adb input      │
└───────────────┬───────────────────────────────┬───────────────────┘
                │ IPC: android:video:<deviceId>  │ WebBridge: JSON 头 + 二进制帧
                ▼                               ▼
     AndroidVideo.tsx (WebCodecs)        webAPI.ts (浏览器 / Web UI)
        VideoDecoder(annexb) → canvas      同左（Chrome/Edge WebCodecs）
        pointer/wheel/key → 控制消息
```

- **server jar 只有 733KB**，打包到 `resources/scrcpy/scrcpy-server`（`package.json` → `extraResources`），不依赖 26MB 的 scrcpy.exe/DLL。
- 视频帧用 `Buffer`/`Uint8Array` 走 IPC，**不走 base64**；WebBridge 用「JSON 头 + 紧随其后的二进制帧」配对，避免 30fps 下 JSON 体积爆炸。
- 晚订阅补发：主进程缓存最近一次 `config`（SPS/PPS）与关键帧，渲染端挂载后调 `android:stream:bootstrap` 补喂，避免黑屏等下一个关键帧。

## 3. 协议要点（scrcpy 4.1，已真机核准）

| 项 | 格式 |
|---|---|
| 视频 socket 首包 | `tunnel_forward=true` 时先 1 字节 dummy |
| 设备名 | 64 字节，UTF-8，首个 `0` 截断 |
| codec | `u32`，`h264` = `0x68323634` |
| session 包 | 12B：`b0 & 0x80`；`b0 & 0x01` = client_resize；`u32@4` width；`u32@8` height |
| config 包 | 12B：`b0 & 0x40`；`u32@8` size；负载 = SPS/PPS（Annex B） |
| data 包 | 12B：`b0 & 0x20` = keyframe；`u64@0 & 0x1fff...` = PTS(µs)；`u32@8` size |
| touch | `u8 type=2, u8 action, u64 pointerId, u32 x, u32 y, u16 w, u16 h, u16 pressure, u32 actionButton, u32 buttons` |
| key | `u8 type=0, u8 action, u32 keycode, u32 repeat, u32 metaState` |
| scroll | `u8 type=3, u32 x, u32 y, u16 w, u16 h, s32 scrollX, s32 scrollY, s32 buttons` |

> 协议严格版本锁定：`scrcpy-server` 与解析代码必须同为 4.1。升级 scrcpy 时同时更新
> `electron/scrcpy/protocol.cjs` 与 `vendor/scrcpy/scrcpy-server`。

## 4. 文件

| 文件 | 作用 |
|---|---|
| `electron/scrcpy/protocol.cjs` | 包头解析、控制消息序列化、SPS → `avc1.xxyyzz` |
| `electron/scrcpy/session.cjs` | 单设备会话（push/forward/spawn/socket/生命周期/回退） |
| `electron/scrcpy/annexb.cjs` | `screenrecord` 原始 H.264 Annex B → config/data 帧解析 |
| `electron/scrcpy/screenrecord.cjs` | 兼容推流会话（screenrecord 视频 + control-only/input 控制 + 170s 自动续流） |
| `electron/scrcpy/control-session.cjs` | scrcpy control-only 模式（`video=false`，用于兼容推流低延迟控制） |
| `electron/scrcpy/adb-input.cjs` | 控制兜底：`adb shell input`（tap/swipe/keyevent，手势合并） |
| `electron/main.cjs` | `android:stream:*` 命令、IPC、WebBridge 二进制帧广播、退出清理 |
| `electron/preload.js` | `androidStreamStart/Stop/Status/Bootstrap/Control`、`onAndroidVideo` |
| `src/ui/components/AndroidVideo.tsx` | WebCodecs 解码 + canvas + 指针/滚轮/键盘 |
| `src/ui/store/androidStore.ts` | 流生命周期（激活/切页/掉线停流）、统计、失败回退 |
| `src/ui/components/AndroidPage.tsx` | 「实时: 开/关」、fps/分辨率、失败重试、截图兜底 |
| `src/ui/webAPI.ts` | 浏览器路径：invoke + 二进制帧配对 |
| `vendor/scrcpy/scrcpy-server` | scrcpy 4.1 server（733,706 B） |

## 5. 常用命令

```bash
# 启动（Electron 主进程）
{"cmd":"android:stream:start","args":[{"deviceId":"192.0.2.25:5555","options":{"maxSize":1920,"maxFps":60,"videoBitRate":8000000}}]}
{"cmd":"android:stream:status","args":[{"deviceId":"192.0.2.25:5555"}]}
{"cmd":"android:stream:bootstrap","args":[{"deviceId":"192.0.2.25:5555"}]}
{"cmd":"android:stream:control","args":[{"deviceId":"192.0.2.25:5555","event":{"type":"key","action":0,"keycode":20}}]}
{"cmd":"android:stream:stop","args":[{"deviceId":"192.0.2.25:5555"}]}
```

## 6. 排障

| 现象 | 处理 |
|---|---|
| `投屏失败: scrcpy server 退出 (code 1)` | 看日志里的 `[server] ERROR`；常见是 `scid` 超 int、server 版本不匹配、设备禁 `app_process` |
| 日志含 `failed to set system property` / `MediaCodec` | 设备厂商 MediaCodec 限制；会自动回退 `screenrecord` 兼容推流，无需手动处理；若同时失败看 `screenrecord` 报错 |
| 一直停在「正在启动」 | 设备端 `/data/local/tmp` 不可写 / `adb forward` 被占用；看 `adb forward --list` |
| 画面黑屏但 fps > 0 | 解码器缺 SPS/PPS：确认 `config` 包已到；bootstrap 会补发 |
| 切页后设备端还占着 encoder | 检查日志 `[scrcpy:...] stopping` 与 `adb forward --list`；正常退出会同步 `forward --remove` |
| 设备掉线后不自动恢复 | 设备重新上线会清 `streamError` 并自动重连；仍失败点「重试」 |

## 7. 已知限制

- **只有视频，没有音频**（`audio=false`）；需要声音再加 Opus 解码。
- **兼容推流模式**：`screenrecord` 固定约 30fps、单次最长 180s（会话内每 170s 自动续流）；画质由 `--size/--bit-rate` 决定；控制优先 control-only scrcpy，不可用时回退 `adb shell input`（每次命令约 0.5–1s）。
- **画质预设**：Android 页工具栏可选「流畅 720p30/4M」「高清 1080p30/6M」「高帧 1080p60/8M（旧版参数）」；切换自动重连。
- **可复现测量**：`env -u ELECTRON_RUN_AS_NODE node scripts/measure-android.cjs --serial <ip:port> --discover --stream --kill-restart`。
- **一次只投一个设备**（活动 tab）；切 tab 会停上一个流。
- **WebBridge 广播给所有已认证客户端**；多客户端同时开 Android 页会重复收流（当前场景客户端很少，暂不做订阅过滤）。
- **D-pad 的 `KEYCODE_WAKEUP` 等**走控制 socket；滑动按钮仍用 `adb input swipe`（低频，够用）。
- **滚轮方向**在 TV 上未做逐设备校准；如遇反向，改 `AndroidVideo.tsx` 里 `scrollAccumRef` 的符号。
