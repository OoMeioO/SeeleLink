/**
 * macOS 原生菜单模板（纯函数，便于单测）
 *
 * 只返回 MenuItem 构造配置，不创建 Menu 对象，因此可以在没有 Electron 的
 * 环境里断言快捷键与 role。
 */

function buildDarwinMenuTemplate({
  appName = 'SeeleLink',
  onOpenSettings,
  onOpenExternal,
  showDevTools = false,
} = {}) {
  const external = typeof onOpenExternal === 'function' ? onOpenExternal : () => {};
  return [
    {
      label: appName,
      submenu: [
        { role: 'about', label: `关于 ${appName}` },
        { type: 'separator' },
        { label: '设置…', accelerator: 'Command+,', click: onOpenSettings },
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: `隐藏 ${appName}` },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: `退出 ${appName}` },
      ],
    },
    {
      label: '文件',
      submenu: [
        // ⌘⇧W 避开应用内「⌘W 关闭标签」
        { role: 'close', label: '关闭窗口', accelerator: 'Command+Shift+W' },
      ],
    },
    { role: 'editMenu', label: '编辑' },
    {
      label: '显示',
      submenu: [
        { role: 'togglefullscreen', label: '切换全屏' },
        ...(showDevTools ? [{ role: 'toggleDevTools', label: '开发者工具' }] : []),
      ],
    },
    { role: 'windowMenu', label: '窗口' },
    {
      role: 'help',
      label: '帮助',
      submenu: [
        { label: 'GitHub 项目主页', click: () => external('https://github.com/OoMeioO/SeeleLink') },
        { label: '使用文档', click: () => external('https://github.com/OoMeioO/SeeleLink/tree/main/docs') },
      ],
    },
  ];
}

module.exports = { buildDarwinMenuTemplate };
