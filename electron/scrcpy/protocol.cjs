/**
 * protocol.cjs — scrcpy 4.1 客户端/服务端协议(只实现 SeeleLink 用到的部分)
 *
 * 依据 scrcpy 4.1 的 Server.java / DesktopConnection.java / Controller.java
 * 以及 @yume-chan/scrcpy 3.0.0-beta.5 的 4_1 实现核准:
 *
 * 视频 socket(tunnel_forward=true, 第一个连接):
 *   [1 字节 dummy] [64 字节设备名(补 0)] [u32 codec] [12 字节包头 + 负载]...
 *   - session 包: 首字节 & 0x80; bit0 = client_resize; u32@4 = width; u32@8 = height
 *   - config  包: 首字节 & 0x40; u32@8 = size
 *   - data    包: bit5 = keyframe; u64@0 & 0x1fffffffffffffff = pts(us); u32@8 = size
 *
 * 控制 socket(第二个连接, 无 dummy): 大端二进制消息, 首字节 = 消息类型
 *   0 INJECT_KEYCODE  1 INJECT_TEXT  2 INJECT_TOUCH  3 INJECT_SCROLL
 *   4 BACK_OR_SCREEN_ON  10 SET_DISPLAY_POWER  11 ROTATE_DEVICE
 *
 * 注意: scrcpy 协议严格版本锁定, server 4.1 必须配本文件; 升级 scrcpy 要同步改。
 */
'use strict';

const SERVER_VERSION = '4.1';
const SERVER_JAR_NAME = `seelelink-scrcpy-server-${SERVER_VERSION}.jar`;
const DEFAULT_REMOTE_PATH = `/data/local/tmp/${SERVER_JAR_NAME}`;

const VIDEO_CODECS = {
  h264: 0x68323634,
  h265: 0x68323635,
  av1: 0x00617631,
  vp8: 0x00767038,
  vp9: 0x00767039,
};
const VIDEO_CODEC_NAMES = Object.fromEntries(
  Object.entries(VIDEO_CODECS).map(([name, id]) => [id, name])
);

// Android MotionEvent actions
const ACTION_DOWN = 0;
const ACTION_UP = 1;
const ACTION_MOVE = 2;

// Android KeyEvent actions
const KEY_ACTION_DOWN = 0;
const KEY_ACTION_UP = 1;

// scrcpy 约定的鼠标 pointer id(-1 转 u64 为全 1)
const POINTER_ID_MOUSE = -1;

// 鼠标按键位
const BUTTON_LEFT = 1;
const BUTTON_RIGHT = 2;
const BUTTON_MIDDLE = 4;

function codecName(id) {
  return VIDEO_CODEC_NAMES[id] || null;
}

/**
 * scrcpy server 启动参数。只发送与 4.1 默认值不同的项(与官方客户端一致)。
 * 默认: video=true, control=true, send_device_meta=true, send_stream_meta=true,
 *       send_frame_meta=true, send_dummy_byte=true, cleanup=true, audio=true
 */
function buildServerArgs(opts = {}) {
  const {
    scid,
    maxSize = 0,
    maxFps = 0,
    videoBitRate = 0,
    videoCodec = 'h264',
    logLevel = 'info',
    displayId,
  } = opts;

  const args = [
    `scid=${scid}`,
    `log_level=${logLevel}`,
    'tunnel_forward=true',
    'audio=false',
    'cleanup=false', // 保留 jar, 下次启动不用重新 push
  ];
  if (maxSize > 0) args.push(`max_size=${maxSize}`);
  if (maxFps > 0) args.push(`max_fps=${maxFps}`);
  if (videoBitRate > 0) args.push(`video_bit_rate=${videoBitRate}`);
  if (videoCodec && videoCodec !== 'h264') args.push(`video_codec=${videoCodec}`);
  // 多显示器电视(内置屏 + HDMI):默认 display 0 可能处于 OFF,画面全黑。
  // 由上层探测当前 ON 的显示 id,显式传给 scrcpy server。
  if (displayId !== undefined && displayId !== null && Number.isFinite(Number(displayId))) {
    args.push(`display_id=${Number(displayId)}`);
  }
  return args;
}

function parsePacketHeader(header) {
  if (!Buffer.isBuffer(header) || header.length < 12) {
    throw new Error('invalid packet header');
  }
  if (header[0] & 0x80) {
    return {
      type: 'session',
      clientResize: !!(header[0] & 0x01),
      width: header.readUInt32BE(4),
      height: header.readUInt32BE(8),
    };
  }
  if (header[0] & 0x40) {
    return { type: 'config', size: header.readUInt32BE(8) };
  }
  return {
    type: 'data',
    keyframe: !!(header[0] & 0x20),
    pts: Number(header.readBigUInt64BE(0) & 0x1fffffffffffffffn),
    size: header.readUInt32BE(8),
  };
}

/** 64 字节设备名, 首个 0 之后忽略 */
function parseDeviceName(buf) {
  const end = buf.indexOf(0);
  return buf.subarray(0, end === -1 ? buf.length : end).toString('utf8');
}

/**
 * 从 config 包(Annex B SPS+PPS)里取 codec string, 例如 avc1.42c028。
 * WebCodecs 的 VideoDecoder 需要它来选择解码器。
 */
function spsToCodecString(data) {
  if (!Buffer.isBuffer(data) || data.length < 8) return 'avc1.42E01E';
  let i = 0;
  while (i + 4 < data.length) {
    // 找 start code: 00 00 01 或 00 00 00 01
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      const nalStart = i + 3;
      if (data[nalStart] === 0x67 && nalStart + 3 < data.length) {
        const profile = data[nalStart + 1];
        const constraints = data[nalStart + 2];
        const level = data[nalStart + 3];
        const hex = (n) => n.toString(16).padStart(2, '0');
        return `avc1.${hex(profile)}${hex(constraints)}${hex(level)}`;
      }
      i = nalStart + 1;
      continue;
    }
    i += 1;
  }
  return 'avc1.42E01E';
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function toU32(n) {
  return (n >>> 0);
}

/** INJECT_TOUCH_EVENT (type 2), 32 字节, 大端 */
function encodeTouch(msg) {
  const {
    action,
    pointerId = POINTER_ID_MOUSE,
    x,
    y,
    width,
    height,
    pressure = 1,
    actionButton = 0,
    buttons = 0,
  } = msg;
  const buf = Buffer.alloc(32);
  let o = 0;
  buf.writeUInt8(2, o); o += 1;
  buf.writeUInt8(action, o); o += 1;
  buf.writeBigUInt64BE(BigInt.asUintN(64, BigInt(pointerId)), o); o += 8;
  buf.writeUInt32BE(toU32(x), o); o += 4;
  buf.writeUInt32BE(toU32(y), o); o += 4;
  buf.writeUInt16BE(clamp(width, 0, 0xffff), o); o += 2;
  buf.writeUInt16BE(clamp(height, 0, 0xffff), o); o += 2;
  buf.writeUInt16BE(clamp(Math.round(pressure * 0xffff), 0, 0xffff), o); o += 2;
  buf.writeUInt32BE(toU32(actionButton), o); o += 4;
  buf.writeUInt32BE(toU32(buttons), o); o += 4;
  return buf;
}

/** INJECT_KEYCODE (type 0), 14 字节, 大端 */
function encodeKey(msg) {
  const { action, keycode, repeat = 0, metaState = 0 } = msg;
  const buf = Buffer.alloc(14);
  buf.writeUInt8(0, 0);
  buf.writeUInt8(action, 1);
  buf.writeUInt32BE(toU32(keycode), 2);
  buf.writeUInt32BE(toU32(repeat), 6);
  buf.writeUInt32BE(toU32(metaState), 10);
  return buf;
}

/**
 * INJECT_SCROLL_EVENT (type 3), 21 字节, 大端
 *
 * scrcpy 4.1 的 scroll 是 **16 位定点数**, 不是 32 位整数:
 *   app/src/control_msg.c: hscroll_norm = hscroll / 16; sc_float_to_i16fp()
 *   server/ControlMessageReader.java: i16FixedPointToFloat(readShort()) * 16
 * 之前写成 25 字节(u32 scrollX/scrollY)会让 server 多读 4 个字节,
 * 下一条消息类型错位成 128 → "Unknown event type: 128" 并断开投屏。
 */
function floatToI16FixedPoint(n) {
  if (n >= 1) return 0x7fff;
  if (n <= -1) return -0x8000;
  return Math.round(n * 0x8000);
}

function encodeScroll(msg) {
  const { x, y, width, height, scrollX = 0, scrollY = 0, buttons = 0 } = msg;
  const buf = Buffer.alloc(21);
  let o = 0;
  buf.writeUInt8(3, o); o += 1;
  buf.writeUInt32BE(toU32(x), o); o += 4;
  buf.writeUInt32BE(toU32(y), o); o += 4;
  buf.writeUInt16BE(clamp(width, 0, 0xffff), o); o += 2;
  buf.writeUInt16BE(clamp(height, 0, 0xffff), o); o += 2;
  // scrcpy 接受 [-16, 16] 的滚动量, 内部按 [-1,1] 归一化后写 i16 定点
  const h = clamp(Number(scrollX) / 16, -1, 1);
  const v = clamp(Number(scrollY) / 16, -1, 1);
  buf.writeInt16BE(floatToI16FixedPoint(h), o); o += 2;
  buf.writeInt16BE(floatToI16FixedPoint(v), o); o += 2;
  buf.writeInt32BE(buttons | 0, o); o += 4;
  return buf;
}

/** BACK_OR_SCREEN_ON (type 4), 只有按下有效 */
function encodeBackOrScreenOn(action) {
  return Buffer.from([4, action]);
}

/** SET_DISPLAY_POWER (type 10): 0=off, 2=normal */
function encodeSetDisplayPower(on) {
  return Buffer.from([10, on ? 2 : 0]);
}

/** ROTATE_DEVICE (type 11) */
function encodeRotateDevice() {
  return Buffer.from([11]);
}

/** INJECT_TEXT (type 1): u32 字节长度 + UTF-8 */
function encodeText(text) {
  const payload = Buffer.from(String(text), 'utf8');
  const buf = Buffer.alloc(5 + payload.length);
  buf.writeUInt8(1, 0);
  buf.writeUInt32BE(payload.length, 1);
  payload.copy(buf, 5);
  return buf;
}

module.exports = {
  SERVER_VERSION,
  SERVER_JAR_NAME,
  DEFAULT_REMOTE_PATH,
  VIDEO_CODECS,
  ACTION_DOWN,
  ACTION_UP,
  ACTION_MOVE,
  KEY_ACTION_DOWN,
  KEY_ACTION_UP,
  POINTER_ID_MOUSE,
  BUTTON_LEFT,
  BUTTON_RIGHT,
  BUTTON_MIDDLE,
  codecName,
  buildServerArgs,
  parsePacketHeader,
  parseDeviceName,
  spsToCodecString,
  encodeTouch,
  encodeKey,
  encodeScroll,
  encodeBackOrScreenOn,
  encodeSetDisplayPower,
  encodeRotateDevice,
  encodeText,
};