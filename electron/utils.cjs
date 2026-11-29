// SeeleLink 纯工具函数(不依赖 Electron,可被主进程与单元测试直接引用)
// 从 electron/main.cjs 抽出,保持行为一致。
const os = require('os');
const crypto = require('crypto');
const iconv = require('iconv-lite');

// ── 密码加密(AES-256-GCM)──────────────────────────────────────────────
let encryptionKey = null;
const ENCRYPTION_ALGORITHM = 'aes-256-gcm';

function getEncryptionKey() {
  if (encryptionKey) return encryptionKey;
  // Derive key from machine-specific data
  const machineId = os.homedir() + os.hostname() + os.platform();
  encryptionKey = crypto.createHash('sha256').update(machineId).digest();
  return encryptionKey;
}

function encryptPassword(plainText) {
  if (!plainText) return plainText;
  try {
    const key = getEncryptionKey();
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
    let encrypted = cipher.update(plainText, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag();
    // Format: iv:authTag:encrypted
    return iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted;
  } catch (e) {
    return plainText;
  }
}

function decryptPassword(encryptedText) {
  if (!encryptedText || !encryptedText.includes(':')) return encryptedText;
  try {
    const key = getEncryptionKey();
    const parts = encryptedText.split(':');
    if (parts.length !== 3) return encryptedText;
    const iv = Buffer.from(parts[0], 'hex');
    const authTag = Buffer.from(parts[1], 'hex');
    const encrypted = parts[2];
    const decipher = crypto.createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (e) {
    return encryptedText;
  }
}

// ── 终端文本解码(串口/SSH 原始字节)────────────────────────────────────
// 设备输出可能是 UTF-8(Android 板/现代 Linux),也可能是 GBK/GB2312(部分电视
// 板串口日志)。策略是**逐包比较 + 沿用当前模式**:
//   1) 先剥掉末尾不完整的 UTF-8 多字节序列,carry 到下一包续接;
//   2) 同一包分别按 UTF-8(非 fatal)和 GBK 解码,数替换符 U+FFFD;
//   3) 只有"另一种编码明显更少坏字符"才切换,数量相同则维持当前模式。
// 旧实现是"UTF-8 一旦失败就永久切 GBK 且不回跳",串口上一个噪声字节(线路毛刺、
// 8-bit 转义字节、二进制碎片)就会把整条连接永久变成 GBK,导致之后所有合法 UTF-8
// 中文被按 GBK 解码(如 节流→鑺傛祦)。改成比较后,一个坏字节(两种编码都是 1 个
// U+FFFD)不会再触发切换,坏字节只影响它所在的那一包。保留"沿用当前模式"是为了纯
// GBK 设备:其分包边界可能恰好是合法 UTF-8(如 CCAC=态),纯逐包判定会被误切回 UTF-8。
// GBK 分包处的孤立首字节仍用 carry 续接。
const utf8Decoders = new Map(); // connId -> { gbk, carry, dec }

function countReplacement(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 0xFFFD) n++;
  return n;
}

// 末尾不完整 UTF-8 序列的字节数(需留到下一包);0 表示落在字符边界上,
// 或末尾本身就是非法序列(交给解码比较去判 UTF-8/GBK)。
function utf8IncompleteTail(buf) {
  const n = buf.length;
  let i = 0;
  while (i < n) {
    const b = buf[i];
    let need;
    if (b < 0x80) { i++; continue; }
    else if ((b & 0xE0) === 0xC0) need = 2;
    else if ((b & 0xF0) === 0xE0) need = 3;
    else if ((b & 0xF8) === 0xF0) need = 4;
    else return 0; // 非法首字节
    if (i + need > n) return n - i; // 序列被分包截断 -> carry
    for (let k = 1; k < need; k++) if ((buf[i + k] & 0xC0) !== 0x80) return 0; // 非法续接
    i += need;
  }
  return 0;
}

function decodeTermData(connId, data) {
  if (typeof data === 'string') return data;
  if (!(data instanceof Buffer)) return String(data);
  let st = utf8Decoders.get(connId);
  if (!st) { st = { gbk: false, carry: Buffer.alloc(0), dec: new TextDecoder('utf-8') }; utf8Decoders.set(connId, st); }

  const full = st.carry.length ? Buffer.concat([st.carry, data]) : data;
  st.carry = Buffer.alloc(0);

  // 分包处的半截 UTF-8 序列留到下一包,避免误判成非法字节
  const keep = utf8IncompleteTail(full);
  const body = keep > 0 ? full.subarray(0, full.length - keep) : full;
  if (keep > 0) st.carry = Buffer.from(full.subarray(full.length - keep));
  if (body.length === 0) return '';

  const utf8Text = st.dec.decode(body);
  const utf8Bad = countReplacement(utf8Text);
  if (utf8Bad === 0 && !st.gbk) return utf8Text; // 整包合法 UTF-8 且当前就是 UTF-8

  const gbkText = iconv.decode(body, 'gbk');
  const gbkBad = countReplacement(gbkText);
  // 以当前模式为基准:只有对方"明显更好"才切换。数量相同则维持现状,
  // 这样纯 GBK 设备(分包边界可能恰好是合法 UTF-8,如 CCAC=态)不会被误切回
  // UTF-8,而 UTF-8 连接上的一个噪声字节(两边都是 1 个 U+FFFD)也不会被切成 GBK。
  const useGbk = st.gbk ? gbkBad <= utf8Bad : gbkBad < utf8Bad;
  if (!useGbk) { st.gbk = false; return utf8Text; }

  st.gbk = true;
  // GBK 分包:末尾悬空的 GBK 首字节 carry 到下一包(仅在无 UTF-8 尾字节时)
  if (keep === 0 && gbkBad > 0 && body.length > 1 && body[body.length - 1] >= 0x80) {
    const head = iconv.decode(body.subarray(0, body.length - 1), 'gbk');
    if (!head.includes('\uFFFD')) {
      st.carry = Buffer.from([body[body.length - 1]]);
      return head;
    }
  }
  return gbkText;
}

// 发送方向:GBK 模式连接把非 ASCII 文本按 GBK 编码,设备端才不会乱码
function encodeSerialOutbound(connId, data) {
  const st = utf8Decoders.get(connId);
  if (st && st.gbk && typeof data === 'string' && /[^\x00-\x7f]/.test(data)) {
    return iconv.encode(data, 'gbk');
  }
  return data;
}

// ── 每连接终端输出环形缓冲(AI 可读回放)────────────────────────────────
const connOutputBuffers = new Map(); // connId -> string
const OUTPUT_BUFFER_MAX = 64 * 1024;

function recordOutput(connId, text) {
  if (!connId || !text) return;
  const cur = connOutputBuffers.get(connId) || '';
  connOutputBuffers.set(connId, (cur + text).slice(-OUTPUT_BUFFER_MAX));
}
function readOutputTail(connId, maxChars) {
  const buf = connOutputBuffers.get(connId) || '';
  if (maxChars && maxChars > 0 && buf.length > maxChars) return buf.slice(-maxChars);
  return buf;
}
function clearOutputBuffer(connId) { connOutputBuffers.delete(connId); }

// ── 消毒 / 校验───────────────────────────────────────────────────────
function sanitizeDeviceId(id) {
  if (!id || typeof id !== 'string') return '';
  // Allow only safe characters for device ID
  return id.replace(/[^a-zA-Z0-9._:-]/g, '');
}

// Validate and sanitize a number coordinate for Android commands
function sanitizeCoordinate(val, defaultVal = 0) {
  const num = parseInt(val, 10);
  if (isNaN(num) || num < 0 || num > 10000) return defaultVal;
  return num;
}

function isValidSerialPort(port) {
  if (!port || typeof port !== 'string') return false;
  // Windows: COM1, COM2, etc.
  if (/^COM\d+$/i.test(port)) return true;
  // Linux/macOS: /dev/ttyXXX, /dev/cuXXX
  if (/^\/dev\/(tty|cu|usbserial|acm)\S+$/i.test(port)) return true;
  return false;
}

module.exports = {
  getEncryptionKey,
  encryptPassword,
  decryptPassword,
  utf8Decoders,
  decodeTermData,
  encodeSerialOutbound,
  connOutputBuffers,
  recordOutput,
  readOutputTail,
  clearOutputBuffer,
  sanitizeDeviceId,
  sanitizeCoordinate,
  isValidSerialPort,
  OUTPUT_BUFFER_MAX,
};