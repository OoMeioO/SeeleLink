# Operation Preset Schema

一个预设描述一种设备操作(安装 APK、关机、拉 hisenselog、dump props…),
每种操作可有多个 **variant(变体)** —— 同一操作跑在不同通道上
(adb / 串口 / ssh)的配方集合。

## JSON 格式

```jsonc
{
  "id": "install-apk",                       // 全局唯一 id
  "name": "安装APK",                          // 展示名
  "description": "推送并安装 APK 到设备",       // 说明
  "category": "deploy",                       // 分组: power / deploy / logcat / inspect / process / hisense
  "icon": "package",                          // 可选, lucide 图标名
  "inputs": [                                 // 运行前需要用户填写的输入
    { "key": "apkPath", "label": "APK 路径", "type": "file" },
    { "key": "device",  "label": "目标设备", "type": "device" }
  ],
  "variants": [
    {
      "id": "adb",
      "label": "ADB 安装",
      "transport": "adb",
      "requires": { "device": true },
      "steps": [
        { "action": "adb", "args": ["install", "-r", "{apkPath}"], "name": "安装" },
        { "action": "adbKeyevent", "code": 3, "name": "回主页" },
        { "action": "wait", "ms": 1000, "name": "等待" }
      ]
    },
    {
      "id": "serial",
      "label": "串口 pm install",
      "transport": "serial",
      "requires": { "conn": true },
      "steps": [
        { "action": "serial", "send": "pm install -r {apkPath}\r", "expect": "Success", "name": "串口安装" }
      ]
    }
  ]
}
```

## Step action

| action | 参数 | 说明 |
|--------|------|------|
| `adb`        | `args[]` | 通过 electronAPI.execAdb 执行(自动 -s device) |
| `adbKeyevent`| `code`   | 快捷 keyevent |
| `serial`     | `send`, `expect?` | 串口发送,可选等待回显 |
| `ssh`        | `cmd`    | sshExecute 执行 |
| `wait`       | `ms`     | 延时 |
| `logSession.start` / `logSession.stop` | 会话参数 | 控制抓 log 会话 |

占位符 `{key}` 在运行前用 inputs 值替换。

## 来源扫描顺序

1. `<app>/electron/presets/*.json` — 内置
2. `~/.seelelink/plugins/<plugin>/presets/*.json` — 用户/团队插件

同 id 后者覆盖前者。