/**
 * IRDeviceSidebar — IR 页的全局左栏(核心:扫描设备 / 已配置设备列表)
 *
 * 与 SSH/FTP 左栏同一范式:标题栏(sidebarHeader)+ 扫描主操作(全宽主按钮)
 * + 统一列表项(圆点状态 / hover 高亮 / 整行点击即打开)。IR 的管理视图导航
 * (遥控器/指令库/序列/类型配置)放在左栏底部,不占扫描主位。
 *
 *   [IR                                    +]
 *   [  局域网发现 ]   ← 扫描主入口(全宽)
 *   [ 扫描ADB ] [ 扫描串口 ]
 *   已配置设备(点击=打开遥控器会话标签)▸ 发现结果(+ 添加)
 *   进度/状态
 *   [遥控器|指令库|序列|类型配置]  ← 底部视图导航
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useTheme } from '../themes';
import { RefreshCw, Globe, Cable, Smartphone, List, Play, Settings, Loader, Plus, X, Search } from 'lucide-react';
import type { IRDevice, IRData, ComPortInfo } from '../types';
import { AddDeviceModal, type IRView } from './IRPage';
import { useWorkspaceStore } from '../store/workspaceStore';

interface IRDeviceSidebarProps {
  irData: IRData;
  onIrDataChange: (data: IRData) => void;
  activeView: IRView;
  onNavigate: (v: IRView) => void;
  onOpenDevice: (device: IRDevice) => void;
  /** 打开 USB 红外小板遥控器(COM 口) */
  onOpenBoard: (port: string) => void;
}

export const IRDeviceSidebar: React.FC<IRDeviceSidebarProps> = ({ irData, onIrDataChange, activeView, onNavigate, onOpenDevice, onOpenBoard }) => {
  const { theme, styles } = useTheme();
  const colors = theme.colors;

  // ── Discovery state ──
  const [scanning, setScanning] = useState(false);
  const [adbDevices, setAdbDevices] = useState<string[]>([]);
  const [serialPorts, setSerialPorts] = useState<string[]>([]);
  const [lanScanProgress, setLanScanProgress] = useState('');
  const [lanDiscovered, setLanDiscovered] = useState<string[]>([]);
  const [lanScanning, setLanScanning] = useState(false);
  const [status, setStatus] = useState('');
  const [showAddDevice, setShowAddDevice] = useState(false);
  // USB 红外小板(PL2303/CH340 + NEC):自动探测能回 0xF1 的串口
  const [irPorts, setIrPorts] = useState<Array<{ path: string; manufacturer?: string; isBoard: boolean; reason?: string }>>([]);
  const [boardProbing, setBoardProbing] = useState(false);
  const irBoards = irPorts.filter(p => p.isBoard);
  const otherPorts = irPorts.filter(p => !p.isBoard && p.manufacturer && p.reason !== 'probe-disabled');
  const busyPorts = irPorts.filter(p => p.reason === 'busy');

  // IR 会话打开状态(全局标签栏;绿点 = 该设备遥控器已打开)
  // 注意:useWorkspaceStore 的选择器必须返回稳定引用(数组/对象),否则
  // useSyncExternalStore 把每次新建的引用当成"已变更"→ 无限重渲染白屏。
  const sessions = useWorkspaceStore(s => s.sessions);
  const irSessions = sessions.filter(x => x.kind === 'ir');
  const isSessionOpen = (deviceId: string) => irSessions.some(s => s.connId === deviceId);

  const probeIrBoards = useCallback(async (force = false, probe = false) => {
    setBoardProbing(true);
    try {
      // B-02: only explicit user action ("检测红外小板") opts into writing probe bytes.
      const r = await window.electronAPI?.irBoardList?.({ force, probe });
      setIrPorts((r || []) as Array<{ path: string; manufacturer?: string; isBoard: boolean; reason?: string }>);
    } catch (e) { /* ignore */ } finally {
      setBoardProbing(false);
    }
  }, []);

  useEffect(() => { probeIrBoards(false, false); }, [probeIrBoards]);

  const scanAdbDevices = useCallback(async () => {
    setScanning(true);
    setStatus('扫描 ADB 设备...');
    try {
      const result = await window.electronAPI?.execAdb(['devices']);
      if (result?.ok) {
        const lines = result.stdout.split('\n').filter((l: string) => l.trim() && !l.includes('List of devices'));
        const deviceIds = lines
          .map((l: string) => l.trim().split(/\s+/)[0])
          .filter((id: string) => id && !id.includes('*'));
        setAdbDevices(deviceIds);
        setStatus(`发现 ${deviceIds.length} 个 ADB 设备`);
      } else {
        setStatus('ADB 扫描失败');
      }
    } catch {
      setStatus('ADB 不可用');
    } finally {
      setScanning(false);
    }
  }, []);

  const scanSerialPorts = useCallback(async () => {
    try {
      const ports = await window.electronAPI?.serialList();
      setSerialPorts(ports?.map((p: ComPortInfo) => p.path) || []);
    } catch {
      setSerialPorts([]);
    }
  }, []);

  const scanLanDevices = useCallback(async () => {
    setLanScanning(true);
    setLanScanProgress('正在扫描局域网...');
    setLanDiscovered([]);
    try {
      const result = await window.electronAPI?.androidScanNetwork({ timeout: 2000 });
      if (result?.ok) {
        const discovered = result.devices.map(d => d.id);
        setLanDiscovered(discovered);
        setLanScanProgress(`发现 ${discovered.length} 个设备 (扫描了 ${result.scanned || 0} 个IP)`);
      } else {
        setLanScanProgress(result?.error || '扫描失败');
      }
    } catch {
      setLanScanProgress('扫描异常');
    } finally {
      setLanScanning(false);
    }
  }, []);

  const addDevice = useCallback((device: IRDevice) => {
    const newDevice: IRDevice = { ...device, id: `ir-${Date.now()}` };
    onIrDataChange({ ...irData, devices: [...irData.devices, newDevice] });
    setShowAddDevice(false);
    setStatus(`已添加设备: ${device.name}`);
    // 添加后直接打开该设备的遥控器
    onOpenDevice(newDevice);
  }, [irData, onIrDataChange, onOpenDevice]);

  const deleteDevice = useCallback((id: string) => {
    onIrDataChange({ ...irData, devices: irData.devices.filter(d => d.id !== id) });
    setStatus('设备已删除');
  }, [irData, onIrDataChange]);

  const navItems: { id: IRView; label: string; icon: React.ReactNode }[] = [
    { id: 'remote', label: '遥控器', icon: <Smartphone size={11} style={{ verticalAlign: 'middle' }} /> },
    { id: 'commands', label: '指令库', icon: <List size={11} style={{ verticalAlign: 'middle' }} /> },
    { id: 'sequences', label: '序列', icon: <Play size={11} style={{ verticalAlign: 'middle' }} /> },
    { id: 'types', label: '类型配置', icon: <Settings size={11} style={{ verticalAlign: 'middle' }} /> },
  ];

  const sectionTitle = (icon: React.ReactNode, text: string) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '10px 12px 4px', fontSize: 11, color: colors.textSecondary, fontWeight: 500, overflow: 'hidden', whiteSpace: 'nowrap' as const }}>
      <span style={{ display: 'inline-flex', flexShrink: 0 }}>{icon}</span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{text}</span>
    </div>
  );

  /** 发现结果行:与 SSH 列表同款(左右 8px 留白),右侧「+ 添加」 */
  const renderDiscoverRow = (key: string, label: string, existing: boolean, onAdd: () => void, monospace = false) => (
    <div
      key={key}
      role="listitem"
      className="fade-up"
      style={{
        display: 'flex', alignItems: 'center', gap: 10, margin: '2px 8px',
        padding: '6px 10px', cursor: 'default', borderRadius: theme.radius.md,
        backgroundColor: 'transparent', transition: 'background-color 0.12s',
      }}
      onMouseEnter={e => { if (!existing) e.currentTarget.style.backgroundColor = colors.bgHover; }}
      onMouseLeave={e => { if (!existing) e.currentTarget.style.backgroundColor = 'transparent'; }}
    >
      <div style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, backgroundColor: existing ? colors.success : colors.primary }} />
      {/* minWidth:0 必须:长 monospace ID 不收缩会顶破侧栏被裁切 */}
      <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, fontFamily: monospace ? 'monospace' : 'inherit' }}>{label}</span>
      {existing ? (
        <span style={{ fontSize: 10, color: colors.success, flexShrink: 0 }}>已添加</span>
      ) : (
        <button
          data-testid={`ir-discover-add-${key}`}
          onClick={onAdd}
          style={{ fontSize: 10, padding: '1px 8px', borderRadius: 3, background: colors.primary, color: '#fff', border: 'none', cursor: 'pointer', flexShrink: 0 }}
        >+ 添加</button>
      )}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* 标题栏(与 SSH 一致的 16px 左右内边距) */}
      <div style={{ ...styles.sidebarHeader, padding: '0 16px' }}>
        <span style={styles.sidebarTitle}>IR</span>
        <button data-testid="ir-sidebar-add-device" style={styles.buttonAdd} onClick={() => setShowAddDevice(true)} title="添加 IR 设备">
          <Plus size={13} style={{ verticalAlign: 'middle' }} /> 添加设备
        </button>
      </div>

      {/* 扫描操作区(核心) */}
      <div style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6, borderBottom: `1px solid ${colors.border}` }}>
        <button
          data-testid="ir-sidebar-scan-lan"
          onClick={scanLanDevices}
          disabled={lanScanning}
          style={{
            ...styles.buttonPrimary,
            width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            background: lanScanning ? colors.textTertiary : colors.success,
            color: '#fff',
          }}
        >
          {lanScanning ? <><Loader size={13} style={{ animation: 'spin 1s linear infinite' }} /> 扫描中...</> : <><Search size={13} style={{ verticalAlign: 'middle' }} /> 局域网发现</>}
        </button>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            data-testid="ir-sidebar-scan-adb"
            onClick={scanAdbDevices}
            disabled={scanning}
            style={{ ...styles.buttonSecondary, flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
          >
            <RefreshCw size={12} style={{ verticalAlign: 'middle' }} /> {scanning ? '...' : '扫描 ADB'}
          </button>
          <button data-testid="ir-sidebar-scan-serial" onClick={scanSerialPorts} style={{ ...styles.buttonSecondary, flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            <Cable size={12} style={{ verticalAlign: 'middle' }} /> 扫描串口
          </button>
        </div>
      </div>

      {/* 列表滚动区 */}
      <div style={styles.sidebarContent}>
        {/* USB 红外小板(自动探测,点击打开遥控器) */}
        <div style={{ marginBottom: 6 }}>
          {sectionTitle(<Cable size={11} style={{ verticalAlign: 'middle' }} />, `红外小板 (USB)${irBoards.length ? ' · ' + irBoards.length : ''}`)}
          <div style={{ padding: '0 12px 6px' }}>
            <button
              data-testid="ir-sidebar-detect-board"
              onClick={() => probeIrBoards(true, true)}
              disabled={boardProbing}
              style={{ ...styles.buttonSecondary, width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
            >
              <RefreshCw size={12} style={{ verticalAlign: 'middle', animation: boardProbing ? 'spin 1s linear infinite' : undefined }} />
              {boardProbing ? '检测中...' : '检测红外小板'}
            </button>
          </div>
          {irBoards.length === 0 ? (
            <div style={{ textAlign: 'center', color: colors.textTertiary, padding: '8px 12px', fontSize: 11, margin: '0 12px', border: `1px dashed ${colors.border}`, borderRadius: 6 }}>
              未检测到（插上小板后点上方按钮）
            </div>
          ) : (
            irBoards.map(b => {
              const open = irSessions.some(s => s.connId === 'irboard:' + b.path);
              const busy = b.reason === 'busy';
              return (
                <div
                  key={b.path}
                  data-testid={`ir-sidebar-board-${b.path}`}
                  role="listitem"
                  onClick={busy ? undefined : () => onOpenBoard(b.path)}
                  className="fade-up"
                  title={busy ? '被其他程序占用（串口调试助手/另一个 SeeleLink 等），关掉后点「检测红外小板」' : undefined}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10, margin: '2px 8px',
                    padding: '8px 10px', cursor: busy ? 'not-allowed' : 'pointer', borderRadius: theme.radius.md,
                    backgroundColor: open ? colors.bgSelected : 'transparent',
                    border: `1px solid ${open ? colors.primary + '40' : 'transparent'}`,
                    opacity: busy ? 0.7 : 1,
                  }}
                  onMouseEnter={e => { if (!open && !busy) e.currentTarget.style.backgroundColor = colors.bgHover; }}
                  onMouseLeave={e => { if (!open && !busy) e.currentTarget.style.backgroundColor = 'transparent'; }}
                >
                  <div style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, backgroundColor: busy ? colors.warning : colors.success, boxShadow: `0 0 6px ${(busy ? colors.warning : colors.success)}aa` }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, color: colors.text }}>{b.path}</div>
                    <div style={{ fontSize: 11, color: busy ? colors.warning : colors.textSecondary, marginTop: 1 }}>
                      {busy ? '被其他程序占用' : `${b.manufacturer || 'USB 串口'} · 9600 · NEC 发射`}
                    </div>
                  </div>
                  <span style={{ fontSize: 10, color: busy ? colors.warning : colors.primary, flexShrink: 0 }}>
                    {busy ? '被占用' : open ? '已打开' : '打开遥控器'}
                  </span>
                </div>
              );
            })
          )}
          {busyPorts.length > 0 && irBoards.length === 0 && (
            <div style={{ padding: '2px 16px 4px', fontSize: 11, color: colors.warning }}>
              {busyPorts.map(p => p.path).join(' / ')} 被其他程序占用，关掉占用程序后点上方按钮
            </div>
          )}
          {otherPorts.length > 0 && (
            <div style={{ padding: '2px 16px 4px', fontSize: 10, color: colors.textTertiary }}>
              其他串口（非红外）: {otherPorts.map(p => p.path).join(' / ')}
            </div>
          )}
        </div>

        {/* 已配置设备(打开遥控器 / 删除) */}
        <div style={{ marginBottom: 4 }}>
          {sectionTitle(<Smartphone size={11} style={{ verticalAlign: 'middle' }} />, `已配置设备 (${irData.devices.length})`)}
          {irData.devices.length === 0 ? (
            <div style={{ textAlign: 'center', color: colors.textTertiary, padding: '14px 12px', fontSize: 11, margin: '0 12px', border: `1px dashed ${colors.border}`, borderRadius: 6 }}>
              暂无设备,点上方「局域网发现」或「+ 添加设备」
            </div>
          ) : (
            irData.devices.map(device => {
              const type = irData.deviceTypes.find(t => t.id === device.deviceTypeId);
              const open = isSessionOpen(device.id);
              const connTxt = device.connectionType === 'usb-serial'
                ? `串口 · ${device.port || '-'}`
                : `ADB · ${device.adbDeviceId || '-'}`;
              return (
                <div
                  key={device.id}
                  data-testid={`ir-sidebar-device-${device.id}`}
                  role="listitem"
                  onClick={() => onOpenDevice(device)}
                  className="fade-up"
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10, margin: '2px 8px',
                    padding: '8px 10px', cursor: 'pointer', borderRadius: theme.radius.md,
                    backgroundColor: open ? colors.bgSelected : 'transparent',
                    border: `1px solid ${open ? colors.primary + '40' : 'transparent'}`,
                    transition: 'background-color 0.12s, border-color 0.12s',
                  }}
                  onMouseEnter={e => { if (!open) e.currentTarget.style.backgroundColor = colors.bgHover; }}
                  onMouseLeave={e => { if (!open) e.currentTarget.style.backgroundColor = 'transparent'; }}
                >
                  <div style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, backgroundColor: open ? colors.success : colors.primary, boxShadow: open ? `0 0 6px ${colors.success}aa` : 'none' }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{device.name}</div>
                    <div style={{ fontSize: 11, color: colors.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, marginTop: 1 }}>
                      {type?.name || '未分类'} · {connTxt}
                    </div>
                  </div>
                  {open && <span style={{ fontSize: 10, color: colors.success, flexShrink: 0 }}>已打开</span>}
                  <button
                    data-testid={`ir-sidebar-device-delete-${device.id}`}
                    aria-label="Delete device"
                    onClick={e => { e.stopPropagation(); deleteDevice(device.id); }}
                    style={{
                      width: 20, height: 20, border: 'none', borderRadius: 4, flexShrink: 0,
                      background: 'transparent', color: colors.textTertiary, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: 0.45,
                    }}
                    onMouseEnter={e => e.currentTarget.style.opacity = '1'}
                    onMouseLeave={e => e.currentTarget.style.opacity = '0.45'}
                  ><X size={12} /></button>
                </div>
              );
            })
          )}
        </div>

        {/* 扫描结果(ADB / 串口 / 局域网) */}
        {adbDevices.length > 0 && (
          <div style={{ marginBottom: 4 }}>
            {sectionTitle(<RefreshCw size={11} style={{ verticalAlign: 'middle' }} />, `ADB 设备 (${adbDevices.length})`)}
            {adbDevices.map(id => renderDiscoverRow(
              'adb-' + id, id,
              !!irData.devices.find(d => d.adbDeviceId === id),
              () => setShowAddDevice(true),
              true,
            ))}
          </div>
        )}
        {serialPorts.length > 0 && (
          <div style={{ marginBottom: 4 }}>
            {sectionTitle(<Cable size={11} style={{ verticalAlign: 'middle' }} />, `串口 (${serialPorts.length})`)}
            {serialPorts.map(port => renderDiscoverRow(
              'com-' + port, port,
              !!irData.devices.find(d => d.port === port),
              () => setShowAddDevice(true),
              true,
            ))}
          </div>
        )}
        {lanDiscovered.length > 0 && (
          <div style={{ marginBottom: 4 }}>
            {sectionTitle(<Globe size={11} style={{ verticalAlign: 'middle' }} />, `局域网 (${lanDiscovered.length})`)}
            {lanDiscovered.map(id => renderDiscoverRow(
              'lan-' + id, id,
              !!irData.devices.find(d => d.adbDeviceId === id),
              () => setShowAddDevice(true),
              true,
            ))}
          </div>
        )}

        {/* 进度 / 状态 */}
        {lanScanProgress && (
          <div style={{ padding: '8px 12px', fontSize: 11, color: colors.primary, display: 'flex', alignItems: 'center', gap: 6 }}>
            {lanScanning && <Loader size={11} style={{ animation: 'spin 1s linear infinite' }} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lanScanProgress}</span>
          </div>
        )}
        {status && !lanScanning && (
          <div style={{ padding: '4px 12px', fontSize: 11, color: colors.textTertiary }}>{status}</div>
        )}
      </div>

      {/* 视图导航(左下角,紧凑单行) */}
      <div style={{ display: 'flex', gap: 4, padding: 8, borderTop: `1px solid ${colors.border}`, background: colors.bgSecondary }}>
        {navItems.map(item => {
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              data-testid={`ir-nav-${item.id}`}
              data-active={isActive ? 'true' : 'false'}
              onClick={() => onNavigate(item.id)}
              style={{
                flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 3,
                padding: '5px 1px', fontSize: 10, borderRadius: 4, cursor: 'pointer', whiteSpace: 'nowrap',
                color: isActive ? '#fff' : colors.textSecondary,
                background: isActive ? colors.primary : 'transparent',
                border: `1px solid ${isActive ? colors.primary : 'transparent'}`,
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Add Device Modal */}
      {showAddDevice && (
        <AddDeviceModal
          data={irData}
          adbDevices={adbDevices}
          serialPorts={serialPorts}
          lanDiscovered={lanDiscovered}
          onAdd={addDevice}
          onClose={() => setShowAddDevice(false)}
        />
      )}
    </div>
  );
};

export default IRDeviceSidebar;
