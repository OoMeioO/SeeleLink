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
// GBK/GB2312 设备输出(如电视板串口日志)按 UTF-8 硬解会乱码。策略:
// 每个连接一个流式 UTF-8 解码器(fatal stream),被截断的多字节序列会自动
// 内部续接、不会误判;遇到真正非法序列才确认"非 UTF-8",切到 GBK 模式并保持
// (不少 GBK 双字节组合恰好是合法 UTF-8,如 0xD7B4,所以一旦判定 GBK 不回跳)。
// GBK 模式下用 carry 续接 2 字节字符在分包处的孤立尾字节。
const utf8Decoders = new Map(); // connId -> { dec, gbk, carry }

function decodeTermData(connId, data) {
  if (typeof data === 'string') return data;
  if (!(data instanceof Buffer)) return String(data);
  let st = utf8Decoders.get(connId);
  if (!st) { st = { dec: new TextDecoder('utf-8', { fatal: true }), gbk: false, carry: Buffer.alloc(0) }; utf8Decoders.set(connId, st); }

  // GBK 模式:稳定按 GBK 解码
  if (st.gbk) {
    const full = st.carry.length ? Buffer.concat([st.carry, data]) : data;
    if (full.length === 1 && full[0] >= 0x80) {
      st.carry = Buffer.from(full);
      return '';
    }
    let out = iconv.decode(full, 'gbk');
    if (out.includes('\uFFFD') && full.length > 1 && full[full.length - 1] >= 0x80) {
      const head = iconv.decode(full.subarray(0, full.length - 1), 'gbk');
      if (!head.includes('\uFFFD')) {
        st.carry = Buffer.from([full[full.length - 1]]);
        return head;
      }
    }
    st.carry = Buffer.alloc(0);
    return out;
  }

  // UTF-8(stream:截断的多字节序列自动内部续接)
  try {
    return st.dec.decode(data, { stream: true });
  } catch (e) {
    // 非法 UTF-8 -> 转 GBK 模式,当前包按 GBK 解
    st.gbk = true;
    st.dec = null;
    const full = st.carry.length ? Buffer.concat([st.carry, data]) : data;
    if (full.length === 1 && full[0] >= 0x80) {
      st.carry = Buffer.from(full);
      return '';
    }
    let out = iconv.decode(full, 'gbk');
    if (out.includes('\uFFFD') && full.length > 1 && full[full.length - 1] >= 0x80) {
      const head = iconv.decode(full.subarray(0, full.length - 1), 'gbk');
      if (!head.includes('\uFFFD')) {
        st.carry = Buffer.from([full[full.length - 1]]);
        return head;
      }
    }
    st.carry = Buffer.alloc(0);
    return out;
  }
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