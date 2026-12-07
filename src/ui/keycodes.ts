/**
 * keycodes.ts — Android keycode map for the remote-control button bar.
 *
 * Extensible by design: add an entry and it appears in the UI automatically.
 * Keycodes are Android `input keyevent` values (KEYCODE_*), see
 * https://developer.android.com/reference/android/view/KeyEvent
 */

export interface KeyButton {
  /** Android keycode sent via `input keyevent <code>`. */
  code: number;
  /** Short label shown on the button. */
  label: string;
  /** Optional tooltip. */
  hint?: string;
}

/**
 * HDMI/UWA TV remote buttons frequently needed while debugging Android TV:
 * dpad + kodi-style media keys + TV-specific keys + volume/power.
 */
export const REMOTE_KEYS: KeyButton[] = [
  // D-pad
  { code: 19, label: 'UP', hint: 'KEYCODE_DPAD_UP' },
  { code: 20, label: 'DOWN', hint: 'KEYCODE_DPAD_DOWN' },
  { code: 21, label: 'LEFT', hint: 'KEYCODE_DPAD_LEFT' },
  { code: 22, label: 'RIGHT', hint: 'KEYCODE_DPAD_RIGHT' },
  { code: 23, label: 'OK', hint: 'KEYCODE_DPAD_CENTER / ENTER' },
  { code: 66, label: 'ENTER', hint: 'KEYCODE_ENTER' },
  { code: 4, label: 'BACK', hint: 'KEYCODE_BACK' },
  { code: 3, label: 'HOME', hint: 'KEYCODE_HOME' },
  // Media
  { code: 85, label: 'MEDIA_PLAY', hint: 'KEYCODE_MEDIA_PLAY_PAUSE' },
  { code: 86, label: 'STOP', hint: 'KEYCODE_MEDIA_STOP' },
  { code: 25, label: 'VOL_DN', hint: 'KEYCODE_VOLUME_DOWN' },
  { code: 24, label: 'VOL_UP', hint: 'KEYCODE_VOLUME_UP' },
  { code: 164, label: 'MUTE', hint: 'KEYCODE_VOLUME_MUTE' },
  // App switch / recents
  { code: 187, label: 'APPS', hint: 'KEYCODE_APP_SWITCH' },
  { code: 3, label: 'HOME' }, // dup placeholder is replaced below
  // TV-specific (Android TV / HDMI CEC style)
  { code: 4, label: 'TV_RETURN', hint: 'KEYCODE_BACK (CEC return)' },
  { code: 122, label: 'MENU', hint: 'KEYCODE_MENU' },
  { code: 166, label: 'INFO', hint: 'KEYCODE_INFO' },
  { code: 52, label: 'CH_UP', hint: 'KEYCODE_CHANNEL_UP' },
  { code: 53, label: 'CH_DN', hint: 'KEYCODE_CHANNEL_DOWN' },
  // Power / standby
  { code: 26, label: 'POWER', hint: 'KEYCODE_POWER' },
  { code: 223, label: 'SLEEP', hint: 'KEYCODE_SLEEP' },
  { code: 224, label: 'WAKEUP', hint: 'KEYCODE_WAKEUP' },
  // Extra HDMI convenience
  { code: 222, label: 'HDMI_CEC', hint: 'KEYCODE_HDMI_CEC (wake+play)' },
];

/** De-duplicate by keycode keeping the first label, removing the stray dup HOME. */
export function dedupeKeys(keys: KeyButton[]): KeyButton[] {
  const seen = new Set<number>();
  const out: KeyButton[] = [];
  for (const k of keys) {
    if (seen.has(k.code)) continue;
    seen.add(k.code);
    out.push(k);
  }
  return out;
}

export const REMOTE_KEYS_DEDUPED: KeyButton[] = dedupeKeys(REMOTE_KEYS);