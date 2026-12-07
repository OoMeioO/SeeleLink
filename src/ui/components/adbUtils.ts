/**
 * adbUtils.ts — reusable ADB helpers for SeeleLink renderer.
 *
 * Wraps the generic execAdb IPC (electron/ftp-ipc.cjs / main.cjs 'exec:adb')
 * with typed, Atlas-friendly operations: port forward/reverse, screenshots,
 * key events, taps, swipes and text input. `-s <deviceId>` is injected for
 * every device-scoped call.
 */

/** Parse `adb forward --list` / `adb reverse --list` output. */
export interface ForwardEntry {
  serial: string;
  local: string;   // e.g. tcp:8080
  remote: string;  // e.g. tcp:8080
}

/**
 * Parse "serial local remote" lines produced by `adb forward --list`
 * and `adb reverse --list`.
 */
export function parseForwardList(output: string): ForwardEntry[] {
  const out: ForwardEntry[] = [];
  for (const line of output.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    out.push({ serial: parts[0], local: parts[1], remote: parts[2] });
  }
  return out;
}

/** Safe wrapper around the generic adb call; throws with a readable message. */
export async function execAdbSafe(execAdb: (args: string[]) => Promise<string>, args: string[]): Promise<string> {
  if (!execAdb) throw new Error('execAdb not available');
  const out = await execAdb(args);
  if (out && /^error:/i.test(out)) throw new Error(out.trim());
  return out;
}

/** Run `-s <deviceId> <cmd...>`; rejects on adb error prefix. */
export async function forDevice(execAdb: (args: string[]) => Promise<string>, deviceId: string, cmd: string[]): Promise<string> {
  return execAdbSafe(execAdb, ['-s', deviceId, ...cmd]);
}

/** List active forward rules for a device. */
export async function listForwards(execAdb: (args: string[]) => Promise<string>, deviceId: string): Promise<ForwardEntry[]> {
  const out = await forDevice(execAdb, deviceId, ['forward', '--list']);
  return parseForwardList(out).filter((e) => e.serial === deviceId);
}

/** Add a forward rule: host <localPort> -> <remotePort> on the device. */
export async function addForward(execAdb: (args: string[]) => Promise<string>, deviceId: string, localPort: number, remotePort: number): Promise<void> {
  await forDevice(execAdb, deviceId, ['forward', 'tcp:' + localPort, 'tcp:' + remotePort]);
}

/** Remove a forward rule. */
export async function removeForward(execAdb: (args: string[]) => Promise<string>, deviceId: string, local: string): Promise<void> {
  await forDevice(execAdb, deviceId, ['forward', '--remove', local]);
}

/** List active reverse rules for a device. */
export async function listReverses(execAdb: (args: string[]) => Promise<string>, deviceId: string): Promise<ForwardEntry[]> {
  const out = await forDevice(execAdb, deviceId, ['reverse', '--list']);
  return parseForwardList(out).filter((e) => e.serial === deviceId);
}

/** Add a reverse rule: device <devicePort> -> host <localPort>. */
export async function addReverse(execAdb: (args: string[]) => Promise<string>, deviceId: string, devicePort: number, localPort: number): Promise<void> {
  await forDevice(execAdb, deviceId, ['reverse', 'tcp:' + devicePort, 'tcp:' + localPort]);
}

/** Remove a reverse rule. */
export async function removeReverse(execAdb: (args: string[]) => Promise<string>, deviceId: string, device: string): Promise<void> {
  await forDevice(execAdb, deviceId, ['reverse', '--remove', device]);
}

/** Send an Android keycode to the device. */
export async function sendKey(execAdb: (args: string[]) => Promise<string>, deviceId: string, keycode: number): Promise<void> {
  await forDevice(execAdb, deviceId, ['shell', 'input', 'keyevent', String(keycode)]);
}

/** Show the device's screen (wake from standby) — useful before key events. */
export async function wakeDevice(execAdb: (args: string[]) => Promise<string>, deviceId: string): Promise<void> {
  try { await forDevice(execAdb, deviceId, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']); } catch (e) { /* best effort */ }
}

