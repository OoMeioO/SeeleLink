/**
 * IRPage - 红外控制右内容区
 *
 * 全局左栏(IRDeviceSidebar)承载:已保存设备列表 + 设备发现 + 视图导航
 * (遥控器/指令库/序列/类型配置);本组件只渲染右侧内容:
 * - remote 视图:当前激活的 IR 设备会话遥控器(命令按钮网格 + 发送状态)
 * - commands / sequences / types:三个数据管理视图(CRUD)
 * 打开的 IR 设备会话标签在全局标签栏(workspaceStore,kind='ir')。
 */
import React, { useState, useCallback, useEffect } from 'react';
import { useTheme, textColorForBg } from '../themes';
import { Play, Smartphone } from 'lucide-react';
import type { IRDevice, IRCommandDef, IRDeviceType, IRSequence, IRData } from '../types';
import type { Theme } from '../themes/types';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useIrLogStore } from '../store/irLogStore';
import { IrBoardRemote } from './IrBoardRemote';
import { FormDialog } from './ui';

export type IRView = 'remote' | 'commands' | 'sequences' | 'types';

interface IRPageProps {
  irData: IRData;
  onIrDataChange: (data: IRData) => void;
  view: IRView;
}

// Helper: get effective commands for a device (type commands + device custom commands)
function getDeviceCommands(device: IRDevice, data: IRData): IRCommandDef[] {
  const typeCmds = data.commands.filter(c => !c.deviceTypeId || c.deviceTypeId === device.deviceTypeId);
  const customCmds = device.customCommands || [];
  return [...typeCmds, ...customCmds];
}

export const IRPage: React.FC<IRPageProps> = ({ irData: initialData, onIrDataChange, view }) => {
  const { theme } = useTheme();
  const colors = theme.colors;

  const [data, setData] = useState<IRData>(initialData);

  // Modal state(设备添加的 Modal 在左栏 IRDeviceSidebar)
  const [showAddCommand, setShowAddCommand] = useState(false);
  const [showAddType, setShowAddType] = useState(false);
  const [showAddSequence, setShowAddSequence] = useState(false);
  const [editingCommand, setEditingCommand] = useState<IRCommandDef | null>(null);
  const [editingType, setEditingType] = useState<IRDeviceType | null>(null);

  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState('');

  // Sync data from props when it changes
  useEffect(() => {
    setData(initialData);
  }, [initialData]);

  // Persist data changes
  const updateData = useCallback((newData: IRData) => {
    setData(newData);
    onIrDataChange(newData);
  }, [onIrDataChange]);

  // ── Command CRUD ──────────────────────────────────────────────────────
  const addCommand = useCallback((cmd: IRCommandDef) => {
    const newCmd: IRCommandDef = { ...cmd, id: `cmd-${Date.now()}` };
    updateData({ ...data, commands: [...data.commands, newCmd] });
    setShowAddCommand(false);
    setStatus(`已添加命令: ${cmd.name}`);
  }, [data, updateData]);

  const updateCommand = useCallback((cmd: IRCommandDef) => {
    updateData({ ...data, commands: data.commands.map(c => c.id === cmd.id ? cmd : c) });
    setEditingCommand(null);
  }, [data, updateData]);

  const deleteCommand = useCallback((id: string) => {
    updateData({ ...data, commands: data.commands.filter(c => c.id !== id) });
    setStatus('命令已删除');
  }, [data, updateData]);

  // ── Type CRUD ─────────────────────────────────────────────────────────
  const addType = useCallback((type: IRDeviceType) => {
    const newType: IRDeviceType = { ...type, id: `dt-${Date.now()}` };
    updateData({ ...data, deviceTypes: [...data.deviceTypes, newType] });
    setShowAddType(false);
  }, [data, updateData]);

  const updateType = useCallback((type: IRDeviceType) => {
    updateData({ ...data, deviceTypes: data.deviceTypes.map(t => t.id === type.id ? type : t) });
    setEditingType(null);
  }, [data, updateData]);

  const deleteType = useCallback((id: string) => {
    // Also remove commands of this type
    updateData({
      ...data,
      deviceTypes: data.deviceTypes.filter(t => t.id !== id),
      commands: data.commands.filter(c => c.deviceTypeId !== id),
    });
    setStatus('类型已删除');
  }, [data, updateData]);

  // ── Sequence CRUD ─────────────────────────────────────────────────────
  const addSequence = useCallback((seq: IRSequence) => {
    const newSeq: IRSequence = { ...seq, id: `seq-${Date.now()}` };
    updateData({ ...data, sequences: [...data.sequences, newSeq] });
    setShowAddSequence(false);
  }, [data, updateData]);

  const deleteSequence = useCallback((id: string) => {
    updateData({ ...data, sequences: data.sequences.filter(s => s.id !== id) });
    setStatus('序列已删除');
  }, [data, updateData]);

  // ── Send IR Command ───────────────────────────────────────────────────
  const sendCommand = useCallback(async (cmd: IRCommandDef, device: IRDevice) => {
    if (sending) return;
    setSending(true);
    setStatus(`发送: ${cmd.name}...`);
    try {
      if (device.connectionType === 'usb-serial') {
        // Send via serial port - encode pattern as hex string
        const payload = cmd.pattern || 'AA BB CC DD';
        const result = await window.electronAPI?.serialExecute(device.port || device.id, payload);
        if (result === 'not connected') {
          setStatus(`发送失败: 串口未连接 (${cmd.name})`);
          useIrLogStore.getState().add(device.id, `发送失败 ${cmd.name}: 串口未连接`);
        } else if (typeof result === 'string' && result.startsWith('error:')) {
          const msg = result.slice('error:'.length).trim();
          setStatus(`发送失败: ${msg}`);
          useIrLogStore.getState().add(device.id, `发送失败 ${cmd.name}: ${msg}`);
        } else {
          setStatus(`已发送 [串口]: ${cmd.name}`);
          useIrLogStore.getState().add(device.id, `已发送 ${cmd.name} · ${payload}`);
        }
      } else if (device.connectionType === 'usb-adb' || device.connectionType === 'network-adb') {
        if (cmd.adbArgs && cmd.adbArgs.length > 0) {
          // ADB 按键/命令模式(电视等):直接执行 `adb -s <dev> <adbArgs>`
          const result = await window.electronAPI?.execAdb(['-s', device.adbDeviceId || device.id, ...cmd.adbArgs]);
          if (result?.ok) {
            setStatus(`已发送 [ADB 按键]: ${cmd.name}`);
            useIrLogStore.getState().add(device.id, `已发送 ${cmd.name} · ADB`);
          } else {
            setStatus(`发送失败: ${result?.error || result?.stderr || '未知错误'} (ADB 命令未生效，请确认设备已连接)`);
            useIrLogStore.getState().add(device.id, `发送失败 ${cmd.name}: ${result?.error || result?.stderr || '未知错误'}`);
          }
        } else {
          // 红外广播模式:adb shell am broadcast -a com.irremote.transmit --es hex_string 'PATTERN'
          // 依赖设备 ROM 支持该广播 action(标准 Android 系统可能不支持)
          const pattern = cmd.pattern || '0000';
          const result = await window.electronAPI?.execAdb([
            '-s', device.adbDeviceId || device.id,
            'shell', 'am', 'broadcast', '-a', 'com.irremote.transmit',
            '--es', 'hex_string', pattern
          ]);
          if (result?.ok) {
            setStatus(`已发送 [ADB]: ${cmd.name}`);
            useIrLogStore.getState().add(device.id, `已发送 ${cmd.name} · ADB broadcast`);
          } else {
            setStatus(`发送失败: ${result?.error || result?.stderr || '未知错误'} (红外广播依赖设备ROM支持，标准Android系统可能不支持)`);
            useIrLogStore.getState().add(device.id, `发送失败 ${cmd.name}: ${result?.error || result?.stderr || '未知错误'}`);
          }
        }
      }
    } catch (e) {
      setStatus(`发送失败: ${e instanceof Error ? e.message : String(e)}`);
      useIrLogStore.getState().add(device.id, `发送失败 ${cmd.name}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSending(false);
    }
  }, [sending]);

  // ── Send Sequence ────────────────────────────────────────────────────
  const sendSequence = useCallback(async (seq: IRSequence, device: IRDevice) => {
    if (sending) return;
    setSending(true);
    setStatus(`执行序列: ${seq.name}...`);
    try {
      for (const step of seq.steps) {
        const cmd = data.commands.find(c => c.id === step.commandId);
        if (!cmd) continue;
        setStatus(`发送: ${cmd.name}...`);
        if (device.connectionType === 'usb-serial') {
          await window.electronAPI?.serialExecute(device.port || device.id, cmd.pattern || '');
        } else if (device.connectionType === 'usb-adb' || device.connectionType === 'network-adb') {
          if (cmd.adbArgs && cmd.adbArgs.length > 0) {
            await window.electronAPI?.execAdb(['-s', device.adbDeviceId || device.id, ...cmd.adbArgs]);
          } else {
            const pattern = cmd.pattern || '0000';
            await window.electronAPI?.execAdb([
              '-s', device.adbDeviceId || device.id,
              'shell', 'am', 'broadcast', '-a', 'com.irremote.transmit',
              '--es', 'hex_string', pattern
            ]);
          }
        }
        if (step.delayMs > 0) {
          await new Promise(r => setTimeout(r, step.delayMs));
        }
      }
      setStatus(`序列完成: ${seq.name}`);
    } catch (e) {
      setStatus(`执行失败: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSending(false);
    }
  }, [sending, data.commands]);

  // ── Get device commands ───────────────────────────────────────────────
  const getDeviceCommandsFor = useCallback((device: IRDevice): IRCommandDef[] => {
    return getDeviceCommands(device, data);
  }, [data]);

  // ── 当前激活的 IR 会话(全局标签栏里点击某个设备标签即切换到这里)──
  const sessions = useWorkspaceStore(s => s.sessions);
  const activeKey = useWorkspaceStore(s => s.activeKey);
  const irSessions = sessions.filter(s => s.kind === 'ir');
  const activeIrSession = irSessions.find(s => s.key === activeKey) || irSessions[irSessions.length - 1] || null;
  const activeDevice = activeIrSession ? data.devices.find(d => d.id === activeIrSession.connId) || null : null;
  // USB 红外小板会话(connId = irboard:<COMx>)→ 渲染专用遥控器
  const activeBoardPort = activeIrSession && activeIrSession.connId.startsWith('irboard:')
    ? activeIrSession.connId.slice('irboard:'.length)
    : null;

  // ── Layout helpers ────────────────────────────────────────────────────
  const btnTextColor = (bg: string) => textColorForBg(bg);

  const coloredBtn = (bg: string, extra?: React.CSSProperties) => ({
    padding: '6px 12px', background: bg, color: btnTextColor(bg),
    border: '1px solid transparent', borderRadius: 4, cursor: 'pointer', fontSize: 12, ...extra,
  });

  const btnStyle: React.CSSProperties = {
    padding: '6px 12px',
    background: colors.bgTertiary,
    color: colors.text,
    border: `1px solid ${colors.border}`,
    borderRadius: 4,
    cursor: 'pointer',
    fontSize: 12,
  };

  const cardStyle: React.CSSProperties = {
    background: colors.bgSecondary,
    border: `1px solid ${colors.border}`,
    borderRadius: 6,
    padding: 12,
    marginBottom: 8,
  };

  // ── Render: Device Commands Panel(遥控器) ──────────────────────────
  const renderCommandsPanel = (device: IRDevice) => {
    const cmds = getDeviceCommandsFor(device);
    const type = data.deviceTypes.find(t => t.id === device.deviceTypeId);

    return (
      <div>
        <div style={{ marginBottom: 12 }}>
          <span style={{ fontWeight: 600, color: colors.text }}>{type?.name || '未知类型'}</span>
          <span style={{ fontSize: 12, color: colors.textSecondary, marginLeft: 8 }}>
            {device.connectionType === 'usb-serial' ? `串口: ${device.port}` : `ADB: ${device.adbDeviceId}`}
          </span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {cmds.map(cmd => (
            <button
              key={cmd.id}
              data-testid={`ir-send-${cmd.id}`}
              onClick={() => sendCommand(cmd, device)}
              disabled={sending}
              style={{
                padding: '10px 18px',
                background: 'var(--surface, #17191E)',
                color: 'var(--text, #ECEDEF)',
                border: '1px solid var(--border, #262A33)',
                borderRadius: 'var(--radius-md, 8px)',
                cursor: sending ? 'not-allowed' : 'pointer',
                fontSize: 13,
                minWidth: 72,
                textAlign: 'center',
                opacity: sending ? 0.5 : 1,
                boxShadow: 'var(--shadow-xs)',
              }}
              title={cmd.description || cmd.pattern || ''}
            >
              {cmd.name}
            </button>
          ))}
          {cmds.length === 0 && (
            <div style={{ color: colors.textTertiary, fontSize: 12, textAlign: 'center', width: '100%', padding: 24 }}>
              该设备类型暂无命令，请到「指令库」添加
            </div>
          )}
        </div>
      </div>
    );
  };

  // ── Render: Views ────────────────────────────────────────────────────
  const renderRemote = () => {
    if (activeBoardPort) return <IrBoardRemote port={activeBoardPort} />;
    if (!activeIrSession) {
      return (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: colors.textTertiary }}>
          <Smartphone size={56} style={{ marginBottom: 16, opacity: 0.3 }} />
          <div style={{ fontSize: 16, marginBottom: 8, color: colors.textSecondary }}>打开一个 IR 设备遥控器</div>
          <div style={{ fontSize: 12, color: colors.textTertiary }}>
            从左侧「已配置设备」选择设备，每个设备一个遥控器标签
          </div>
        </div>
      );
    }
    if (!activeDevice) {
      return (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: colors.textTertiary }}>
          <Smartphone size={56} style={{ marginBottom: 16, opacity: 0.3 }} />
          <div style={{ fontSize: 16, marginBottom: 8, color: colors.textSecondary }}>设备已被删除</div>
          <div style={{ fontSize: 12, color: colors.textTertiary }}>请在左侧重新选择设备，或关闭该标签</div>
        </div>
      );
    }
    return (
      <div style={{ padding: 20, overflow: 'auto', height: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
          <Smartphone size={16} style={{ color: colors.primary, flexShrink: 0 }} />
          <span style={{ fontSize: 15, fontWeight: 600, color: colors.text }}>{activeDevice.name}</span>
          <span style={{ fontSize: 11, color: colors.textSecondary, background: colors.bgTertiary, padding: '2px 8px', borderRadius: 10 }}>
            {activeDevice.connectionType === 'usb-serial' ? 'USB 串口' : 'ADB'}
          </span>
          {activeDevice.port && <span style={{ fontSize: 11, color: colors.textTertiary }}>端口: {activeDevice.port}</span>}
          {activeDevice.adbDeviceId && <span style={{ fontSize: 11, color: colors.textTertiary, fontFamily: 'monospace' }}>{activeDevice.adbDeviceId}</span>}
        </div>
        {renderCommandsPanel(activeDevice)}
        {status && (
          <div style={{ marginTop: 16, fontSize: 12, color: colors.textSecondary, borderTop: `1px solid ${colors.border}`, paddingTop: 10 }}>
            {status}
          </div>
        )}
      </div>
    );
  };

  const renderCommandsView = () => (
    <div style={{ padding: 20, overflow: 'auto', height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, color: colors.text }}>指令库</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: colors.textSecondary }}>
            全局命令库，按设备类型分组。设备关联类型后自动获得对应命令。
          </p>
        </div>
        <button data-testid="ir-add-command" onClick={() => setShowAddCommand(true)} style={coloredBtn(colors.primary)}>+ 添加指令</button>
      </div>
      {data.deviceTypes.map(dt => {
        const cmds = data.commands.filter(c => c.deviceTypeId === dt.id || !c.deviceTypeId);
        if (cmds.length === 0) return null;
        return (
          <div key={dt.id} style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: colors.textSecondary, marginBottom: 8 }}>{dt.name} ({dt.category})</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {cmds.map(cmd => (
                <div
                  key={cmd.id}
                  data-testid={`ir-command-${cmd.id}`}
                  style={{
                    padding: '8px 14px',
                    background: colors.bgSecondary,
                    border: `1px solid ${colors.border}`,
                    borderRadius: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    minWidth: 140,
                  }}
                >
<div style={{ fontSize: 13, fontWeight: 500, color: colors.text }}>{cmd.name}</div>
                        <div style={{ fontSize: 10, color: colors.textSecondary }}>
                          {cmd.adbArgs?.length
                            ? `ADB: adb -s <设备> ${cmd.adbArgs.join(' ')}`
                            : (cmd.description || (cmd.pattern ? `广播: ${cmd.pattern}` : '—'))}
                        </div>
                  <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                    <button data-testid={`ir-command-edit-${cmd.id}`} onClick={() => setEditingCommand(cmd)} style={{ fontSize: 10, padding: '2px 8px', background: colors.bgTertiary, color: colors.text, border: 'none', borderRadius: 3, cursor: 'pointer' }}>编辑</button>
                    <button data-testid={`ir-command-delete-${cmd.id}`} onClick={() => deleteCommand(cmd.id)} style={coloredBtn(colors.error, { fontSize: 10, padding: '2px 8px', borderRadius: 3 })}>删除</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );

  const renderSequencesView = () => (
    <div style={{ padding: 20, overflow: 'auto', height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, color: colors.text }}>指令序列</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: colors.textSecondary }}>
            创建序列，配置多个命令的执行顺序和间隔。
          </p>
        </div>
        <button data-testid="ir-add-sequence" onClick={() => setShowAddSequence(true)} style={coloredBtn(colors.primary)}>+ 创建序列</button>
      </div>
      {data.sequences.length === 0 ? (
        <div style={{ textAlign: 'center', color: colors.textTertiary, padding: 40, fontSize: 13 }}>暂无序列</div>
      ) : (
        data.sequences.map(seq => {
          const device = data.devices.find(d => d.id === seq.deviceId);
          return (
            <div key={seq.id} data-testid={`ir-sequence-${seq.id}`} style={cardStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <div style={{ fontWeight: 500, color: colors.text }}>{seq.name}</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {device && (
                    <button
                      data-testid={`ir-sequence-run-${seq.id}`}
                      onClick={() => sendSequence(seq, device)}
                      disabled={sending}
                      style={{ ...btnStyle, background: colors.success, color: btnTextColor(colors.success), opacity: sending ? 0.5 : 1 }}
                    ><Play size={12} style={{ marginRight: 4 }} />执行</button>
                  )}
                  <button data-testid={`ir-sequence-delete-${seq.id}`} onClick={() => deleteSequence(seq.id)} style={coloredBtn(colors.error, { padding: '6px 12px', fontSize: 12 })}>删除</button>
                </div>
              </div>
              <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 8 }}>
                设备: {device?.name || '未知'}
              </div>
              <div style={{ fontSize: 11, color: colors.textTertiary }}>
                {seq.steps.map((step, i) => {
                  const cmd = data.commands.find(c => c.id === step.commandId);
                  return (
                    <span key={i}>
                      {cmd?.name || '未知'}
                      {step.delayMs > 0 && <span style={{ color: colors.primary }}> (+{step.delayMs}ms)</span>}
                      {i < seq.steps.length - 1 && ' → '}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })
      )}
    </div>
  );

  const renderTypesView = () => (
    <div style={{ padding: 20, overflow: 'auto', height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, color: colors.text }}>类型配置</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: colors.textSecondary }}>
            设备类型定义，每个类型关联一组默认命令。
          </p>
        </div>
        <button data-testid="ir-add-type" onClick={() => setShowAddType(true)} style={coloredBtn(colors.primary)}>+ 添加类型</button>
      </div>
      {data.deviceTypes.map(dt => {
        const cmdCount = data.commands.filter(c => c.deviceTypeId === dt.id).length;
        const deviceCount = data.devices.filter(d => d.deviceTypeId === dt.id).length;
        return (
          <div key={dt.id} data-testid={`ir-type-${dt.id}`} style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
              <div>
                <div style={{ fontWeight: 500, color: colors.text }}>{dt.name}</div>
                <div style={{ fontSize: 11, color: colors.textSecondary }}>{dt.category} • {cmdCount} 个命令 • {deviceCount} 个设备</div>
                {dt.description && <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 2 }}>{dt.description}</div>}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button data-testid={`ir-type-edit-${dt.id}`} onClick={() => setEditingType(dt)} style={{ ...btnStyle, fontSize: 11 }}>编辑</button>
                <button data-testid={`ir-type-delete-${dt.id}`} onClick={() => deleteType(dt.id)} style={coloredBtn(colors.error, { fontSize: 11, padding: '6px 12px' })}>删除</button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    // 根必须是 flex column,内部的 remote/管理视图才能用 flex:1 撑满(否则空态不居中)
    <div data-testid="ir-page" className="page-shell" style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', background: 'var(--bg, #0E0F12)', color: 'var(--text, #ECEDEF)' }}>
      {view === 'remote' && renderRemote()}
      {view === 'commands' && renderCommandsView()}
      {view === 'sequences' && renderSequencesView()}
      {view === 'types' && renderTypesView()}

      {/* Modals */}
      {showAddCommand && (
        <AddCommandModal
          deviceTypes={data.deviceTypes}
          onAdd={addCommand}
          onClose={() => setShowAddCommand(false)}
        />
      )}
      {editingCommand && (
        <AddCommandModal
          deviceTypes={data.deviceTypes}
          initial={editingCommand}
          onAdd={updateCommand}
          onClose={() => setEditingCommand(null)}
        />
      )}
      {showAddType && (
        <AddTypeModal
          onAdd={addType}
          onClose={() => setShowAddType(false)}
        />
      )}
      {editingType && (
        <AddTypeModal
          initial={editingType}
          onAdd={updateType}
          onClose={() => setEditingType(null)}
        />
      )}
      {showAddSequence && (
        <AddSequenceModal
          devices={data.devices}
          commands={data.commands}
          onAdd={addSequence}
          onClose={() => setShowAddSequence(false)}
        />
      )}
    </div>
  );
};

// ============================================================
// Sub-Modals
// ============================================================

export function AddDeviceModal({ data, adbDevices, serialPorts, lanDiscovered, onAdd, onClose }: {
  data: IRData;
  adbDevices: string[];
  serialPorts: string[];
  lanDiscovered: string[];
  onAdd: (d: IRDevice) => void;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const [name, setName] = useState('');
  const [connType, setConnType] = useState<'usb-serial' | 'usb-adb' | 'network-adb'>('usb-adb');
  const [port, setPort] = useState('');
  const [adbDeviceId, setAdbDeviceId] = useState('');
  const [deviceTypeId, setDeviceTypeId] = useState(data.deviceTypes[0]?.id || '');

  const availableAdb = [...adbDevices, ...lanDiscovered];
  const dirty = !!name.trim() || connType !== 'usb-adb' || !!port || !!adbDeviceId
    || deviceTypeId !== (data.deviceTypes[0]?.id || '');
  const submitDisabled = !name.trim()
    || (connType !== 'usb-serial' && !adbDeviceId)
    || (connType === 'usb-serial' && !port);

  const handleAdd = () => {
    if (submitDisabled) return;
    onAdd({
      id: '', name: name.trim(), connectionType: connType,
      port: connType === 'usb-serial' ? port : undefined,
      adbDeviceId: (connType === 'usb-adb' || connType === 'network-adb') ? adbDeviceId : undefined,
      deviceTypeId,
    });
  };

  return (
    <FormDialog
      open
      title="添加 IR 设备"
      size="md"
      dirty={dirty}
      onClose={onClose}
      onSubmit={handleAdd}
      submitLabel="添加"
      cancelLabel="取消"
      submitDisabled={submitDisabled}
    >
      <Field label="设备名称">
        <input data-testid="ir-device-name" value={name} onChange={e => setName(e.target.value)} placeholder="如：客厅空调" style={inputStyle(theme)} />
      </Field>
      <Field label="连接方式">
        <select data-testid="ir-device-conn-type" value={connType} onChange={e => setConnType(e.target.value as any)} style={inputStyle(theme)}>
          <option value="usb-adb">USB ADB (手机内置红外)</option>
          <option value="network-adb">网络 ADB (无线调试)</option>
          <option value="usb-serial">USB 串口 (外置 IR 控制器)</option>
        </select>
      </Field>
      {(connType === 'usb-adb' || connType === 'network-adb') && (
        <Field label="ADB 设备">
          <select data-testid="ir-device-adb" value={adbDeviceId} onChange={e => setAdbDeviceId(e.target.value)} style={inputStyle(theme)}>
            <option value="">选择设备...</option>
            {availableAdb.map(id => <option key={id} value={id}>{id}</option>)}
          </select>
        </Field>
      )}
      {connType === 'usb-serial' && (
        <Field label="串口">
          <select data-testid="ir-device-port" value={port} onChange={e => setPort(e.target.value)} style={inputStyle(theme)}>
            <option value="">选择端口...</option>
            {serialPorts.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </Field>
      )}
      <Field label="设备类型">
        <select data-testid="ir-device-type" value={deviceTypeId} onChange={e => setDeviceTypeId(e.target.value)} style={inputStyle(theme)}>
          {data.deviceTypes.map(dt => <option key={dt.id} value={dt.id}>{dt.name} ({dt.category})</option>)}
        </select>
      </Field>
    </FormDialog>
  );
}

// ── 常用电视 ADB 按键(快捷填充;keyevent 值为沉淀值,见 src/ui/keycodes.ts)──
const TV_KEY_PRESETS: { label: string; code: string }[] = [
  { label: '上', code: '19' }, { label: '下', code: '20' }, { label: '左', code: '21' }, { label: '右', code: '22' },
  { label: '确认', code: '23' }, { label: '返回', code: '4' }, { label: '主页', code: '3' }, { label: '菜单', code: '122' },
  { label: '音量+', code: '24' }, { label: '音量-', code: '25' }, { label: '静音', code: '164' },
  { label: '频道+', code: '52' }, { label: '频道-', code: '53' },
  { label: '电源', code: '26' }, { label: '信号源', code: '178' }, { label: '播放/暂停', code: '85' }, { label: '停止', code: '86' },
];

function AddCommandModal({ deviceTypes, initial, onAdd, onClose }: {
  deviceTypes: IRDeviceType[];
  initial?: IRCommandDef;
  onAdd: (c: IRCommandDef) => void;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const [name, setName] = useState(initial?.name || '');
  const [category, setCategory] = useState(initial?.category || '');
  const [deviceTypeId, setDeviceTypeId] = useState(initial?.deviceTypeId || '');
  const [sendMode, setSendMode] = useState<'broadcast' | 'adb'>(initial?.adbArgs?.length ? 'adb' : 'broadcast');
  const [adbCmd, setAdbCmd] = useState(initial?.adbArgs ? initial.adbArgs.join(' ') : '');
  const [frequency, setFrequency] = useState(initial?.frequency?.toString() || '38000');
  const [pattern, setPattern] = useState(initial?.pattern || '');
  const [protocol, setProtocol] = useState(initial?.protocol || 'nec');
  const [repeat, setRepeat] = useState(initial?.repeat?.toString() || '1');
  const [description, setDescription] = useState(initial?.description || '');

  const handleAdd = () => {
    if (!name.trim() || !category.trim()) return;
    const base: IRCommandDef = {
      id: initial?.id || '',
      name: name.trim(),
      category: category.trim(),
      deviceTypeId: deviceTypeId || undefined,
      description: description || undefined,
    };
    if (sendMode === 'adb') {
      const args = adbCmd.trim().split(/\s+/).filter(Boolean);
      onAdd({ ...base, ...(args.length ? { adbArgs: args } : {}) });
    } else {
      onAdd({
        ...base,
        frequency: frequency ? parseInt(frequency) : undefined,
        pattern: pattern || undefined,
        protocol: protocol || undefined,
        repeat: repeat ? parseInt(repeat) : undefined,
      });
    }
  };

  const quickBtn = (active: boolean): React.CSSProperties => ({
    padding: '3px 8px', fontSize: 11, borderRadius: 4, cursor: 'pointer',
    color: active ? '#fff' : colors.text,
    background: active ? colors.primary : colors.bgTertiary,
    border: `1px solid ${active ? colors.primary : colors.border}`,
    flexShrink: 0,
  });

  const initialValues = {
    name: initial?.name || '',
    category: initial?.category || '',
    deviceTypeId: initial?.deviceTypeId || '',
    sendMode: initial?.adbArgs?.length ? 'adb' : 'broadcast',
    adbCmd: initial?.adbArgs ? initial.adbArgs.join(' ') : '',
    frequency: initial?.frequency?.toString() || '38000',
    pattern: initial?.pattern || '',
    protocol: initial?.protocol || 'nec',
    repeat: initial?.repeat?.toString() || '1',
    description: initial?.description || '',
  };
  const dirty = JSON.stringify({ name, category, deviceTypeId, sendMode, adbCmd, frequency, pattern, protocol, repeat, description })
    !== JSON.stringify(initialValues);

  return (
    <FormDialog
      open
      title={initial ? '编辑指令' : '添加指令'}
      size="md"
      dirty={dirty}
      onClose={onClose}
      onSubmit={handleAdd}
      submitLabel={initial ? '保存' : '添加'}
      cancelLabel="取消"
      submitDisabled={!name.trim() || !category.trim()}
    >
      <Field label="指令名称"><input data-testid="ir-command-name" value={name} onChange={e => setName(e.target.value)} placeholder="如：电源、制冷" style={inputStyle(theme)} /></Field>
      <Field label="类别">
        <select data-testid="ir-command-category" value={category} onChange={e => setCategory(e.target.value)} style={inputStyle(theme)}>
          <option value="">选择类别...</option>
          {['空调', '电视', '风扇', '机顶盒', '投影仪', '音响', '其他'].map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </Field>
      <Field label="设备类型">
        <select data-testid="ir-command-device-type" value={deviceTypeId} onChange={e => setDeviceTypeId(e.target.value)} style={inputStyle(theme)}>
          <option value="">全局（所有类型）</option>
          {deviceTypes.map(dt => <option key={dt.id} value={dt.id}>{dt.name}</option>)}
        </select>
      </Field>
      <Field label="发送方式">
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" data-testid="ir-command-mode-broadcast" onClick={() => setSendMode('broadcast')} style={quickBtn(sendMode === 'broadcast')}>红外广播</button>
          <button type="button" data-testid="ir-command-mode-adb" onClick={() => setSendMode('adb')} style={quickBtn(sendMode === 'adb')}>ADB 按键/命令</button>
        </div>
      </Field>
      {sendMode === 'adb' ? (
        <Field label="ADB 命令（adb -s &lt;设备&gt; 之后的参数）">
          <input data-testid="ir-command-adb-cmd" value={adbCmd} onChange={e => setAdbCmd(e.target.value)} placeholder="shell input keyevent 19" style={inputStyle(theme)} />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 8, alignItems: 'center' }}>
            <span style={{ fontSize: 10, color: colors.textSecondary, marginRight: 2 }}>电视按键:</span>
            {TV_KEY_PRESETS.map(k => (
              <button
                key={k.code + k.label}
                type="button"
                data-testid={`ir-command-key-${k.code}`}
                onClick={() => { setSendMode('adb'); setAdbCmd(`shell input keyevent ${k.code}`); }}
                style={quickBtn(adbCmd === `shell input keyevent ${k.code}`)}
                title={`keyevent ${k.code}`}
              >{k.label}</button>
            ))}
          </div>
          <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 6 }}>
            ADB 连接的设备(电视等)直接执行按键;支持任意 shell 命令,空格分隔参数。
          </div>
        </Field>
      ) : (
        <>
          <Field label="频率 (Hz)"><input data-testid="ir-command-frequency" value={frequency} onChange={e => setFrequency(e.target.value)} placeholder="38000" style={inputStyle(theme)} /></Field>
          <Field label="Pattern (编码数据)"><input data-testid="ir-command-pattern" value={pattern} onChange={e => setPattern(e.target.value)} placeholder="十六进制编码字符串" style={inputStyle(theme)} /></Field>
          <Field label="协议">
            <select data-testid="ir-command-protocol" value={protocol} onChange={e => setProtocol(e.target.value)} style={inputStyle(theme)}>
              <option value="nec">NEC</option>
              <option value="rc5">RC5</option>
              <option value="rc6">RC6</option>
              <option value="sony">Sony</option>
              <option value="raw">Raw</option>
            </select>
          </Field>
          <Field label="重复次数"><input data-testid="ir-command-repeat" value={repeat} onChange={e => setRepeat(e.target.value)} placeholder="1" style={inputStyle(theme)} /></Field>
        </>
      )}
      <Field label="说明"><input data-testid="ir-command-description" value={description} onChange={e => setDescription(e.target.value)} placeholder="可选说明(按键指令可写 keyevent 名)" style={inputStyle(theme)} /></Field>
    </FormDialog>
  );
}

function AddTypeModal({ initial, onAdd, onClose }: {
  initial?: IRDeviceType;
  onAdd: (t: IRDeviceType) => void;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const [name, setName] = useState(initial?.name || '');
  const [category, setCategory] = useState(initial?.category || '');
  const [description, setDescription] = useState(initial?.description || '');
  const dirty = name !== (initial?.name || '')
    || category !== (initial?.category || '')
    || description !== (initial?.description || '');
  const submitDisabled = !name.trim() || !category.trim();
  const handleAdd = () => {
    if (submitDisabled) return;
    onAdd({
      id: initial?.id || '',
      name: name.trim(),
      category: category.trim(),
      description: description || undefined,
    });
  };

  return (
    <FormDialog
      open
      title={initial ? '编辑类型' : '添加类型'}
      size="md"
      dirty={dirty}
      onClose={onClose}
      onSubmit={handleAdd}
      submitLabel={initial ? '保存' : '添加'}
      cancelLabel="取消"
      submitDisabled={submitDisabled}
    >
      <Field label="类型名称"><input data-testid="ir-type-name" value={name} onChange={e => setName(e.target.value)} placeholder="如：格力空调" style={inputStyle(theme)} /></Field>
      <Field label="类别">
        <select data-testid="ir-type-category" value={category} onChange={e => setCategory(e.target.value)} style={inputStyle(theme)}>
          <option value="">选择类别...</option>
          {['空调', '电视', '风扇', '机顶盒', '投影仪', '音响', '其他'].map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </Field>
      <Field label="说明"><input data-testid="ir-type-description" value={description} onChange={e => setDescription(e.target.value)} placeholder="可选说明" style={inputStyle(theme)} /></Field>
    </FormDialog>
  );
}

function AddSequenceModal({ devices, commands, onAdd, onClose }: {
  devices: IRDevice[];
  commands: IRCommandDef[];
  onAdd: (s: IRSequence) => void;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const coloredBtn = modalBtn;
  const [name, setName] = useState('');
  const [deviceId, setDeviceId] = useState(devices[0]?.id || '');
  const [steps, setSteps] = useState<{ commandId: string; delayMs: number }[]>([]);

  const addStep = () => {
    setSteps([...steps, { commandId: commands[0]?.id || '', delayMs: 0 }]);
  };

  const removeStep = (i: number) => {
    setSteps(steps.filter((_, idx) => idx !== i));
  };

  const updateStep = (i: number, field: 'commandId' | 'delayMs', value: string | number) => {
    setSteps(steps.map((s, idx) => idx === i ? { ...s, [field]: value } : s));
  };

  const handleSave = () => {
    if (!name.trim() || !deviceId || steps.length === 0) return;
    onAdd({ id: '', name: name.trim(), deviceId, steps });
  };
  const dirty = !!name.trim() || steps.length > 0;
  const submitDisabled = !name.trim() || !deviceId || steps.length === 0;

  return (
    <FormDialog
      open
      title="创建序列"
      size="md"
      dirty={dirty}
      onClose={onClose}
      onSubmit={handleSave}
      submitLabel="创建"
      cancelLabel="取消"
      submitDisabled={submitDisabled}
    >
      <Field label="序列名称"><input data-testid="ir-sequence-name" value={name} onChange={e => setName(e.target.value)} placeholder="如：开空调-制冷25度" style={inputStyle(theme)} /></Field>
      <Field label="目标设备">
        <select data-testid="ir-sequence-device" value={deviceId} onChange={e => setDeviceId(e.target.value)} style={inputStyle(theme)}>
          {devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </Field>
      <Field label="步骤">
        {steps.map((step, i) => (
          <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
            <select data-testid={`ir-sequence-step-command-${i}`} value={step.commandId} onChange={e => updateStep(i, 'commandId', e.target.value)} style={{ ...inputStyle(theme), flex: 2 }}>
              {commands.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <input data-testid={`ir-sequence-step-delay-${i}`} type="number" value={step.delayMs} onChange={e => updateStep(i, 'delayMs', parseInt(e.target.value) || 0)} placeholder="延迟ms" style={{ ...inputStyle(theme), flex: 1 }} />
            <button type="button" data-testid={`ir-sequence-step-remove-${i}`} onClick={() => removeStep(i)} style={coloredBtn(colors.error, { padding: '4px 10px', fontSize: 13 })}>×</button>
          </div>
        ))}
        <button type="button" data-testid="ir-sequence-step-add" onClick={addStep} style={{ ...btnBase(theme), marginTop: 4 }}>+ 添加步骤</button>
      </Field>
    </FormDialog>
  );
}

// ============================================================
// Form field helpers
// ============================================================

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const { theme } = useTheme();
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 11, fontWeight: 500, color: theme.colors.textSecondary, marginBottom: 4 }}>{label}</div>
      {children}
    </div>
  );
}

function inputStyle(theme: Theme): React.CSSProperties {
  const tc = theme.colors;
  return {
    width: '100%',
    padding: '8px 10px',
    background: tc.bg,
    color: tc.text,
    border: `1px solid ${tc.border}`,
    borderRadius: 4,
    fontSize: 13,
    outline: 'none',
    boxSizing: 'border-box',
  };
}

// Module-level button helper for sub-modals (auto-contrast text on colored bg).
function modalBtn(bg: string, extra?: React.CSSProperties): React.CSSProperties {
  return {
    padding: '6px 12px', background: bg, color: textColorForBg(bg),
    border: '1px solid transparent', borderRadius: 4, cursor: 'pointer', fontSize: 12, ...extra,
  };
}

function btnBase(theme: Theme): React.CSSProperties {
  const tc = theme.colors;
  return {
    padding: '7px 16px',
    color: tc.text,
    border: `1px solid ${tc.border}`,
    borderRadius: 4,
    cursor: 'pointer',
    fontSize: 13,
  };
}

export default IRPage;
