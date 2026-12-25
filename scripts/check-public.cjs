#!/usr/bin/env node
/**
 * check-public.cjs — 公开仓库脱敏门禁
 *
 * 用途：在推送到公开 GitHub 仓库前，扫描所有被 git 跟踪的文本文件，
 * 拦截厂商名、内网地址、本机路径、凭据等不应公开的内容。
 *
 * 用法：
 *   node scripts/check-public.cjs            # 有命中则退出码 1
 *   node scripts/check-public.cjs --json     # JSON 输出（CI 归档用）
 *   node scripts/check-public.cjs --all      # 连未跟踪文件一起扫（本地自查）
 *
 * 注意：本文件自身含 blocklist 关键词，扫描时自动跳过。
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SELF = path.relative(ROOT, __filename).split(path.sep).join('/');

// 跳过：生成物 / 二进制 / 本文件
const SKIP_FILES = new Set([
  SELF,
  'package-lock.json',
]);
const SKIP_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.zip', '.gz', '.7z', '.dmg', '.pkg', '.exe', '.msi', '.app',
  '.mp3', '.mp4', '.webm', '.wav', '.pdf', '.node', '.wasm',
]);

// 规则：id / 说明 / 正则 / 允许行（命中该正则的行视为正常，不再报）
const RULES = [
  // ── 厂商 / 设备型号 ──────────────────────────────────────────────
  {
    id: 'vendor-tv',
    desc: '电视厂商名',
    // 厂商关键词分开写，避免误伤普通英文单词；\b 限定为独立词
    re: /\b(hisense|skyworth|changhong|konka|tcl)\b|海信|创维|长虹|康佳/i,
  },
  {
    id: 'vendor-model',
    desc: '具体芯片/机型代号',
    re: /\bMT\s?96\d{2}\b|\bMT\s?58\d{2}\b|ro\.board\.platform|mt5877|mt9655/i,
  },
  {
    id: 'vendor-other',
    desc: '其他厂商名',
    re: /\b(sony|samsung|philips|xiaomi|huawei|haier|vidaa|xgimi|coocaa|ffalcon|hisiv)\b|飞利浦|小米|华为|海尔|夏普|松下|雷鸟|酷开/i,
    // Sony SIRC 是标准红外协议名，出现在 IR 协议下拉框里属于正常功能
    allow: /value="sony"|SIRC/i,
  },

  // ── 内网 / 主机 ──────────────────────────────────────────────────
  {
    id: 'private-ip-192',
    desc: '192.168.x.x 内网地址',
    re: /\b192\.168\.\d{1,3}\.\d{1,3}\b/,
    // Device Agent 的 USB RNDIS 默认网段（192.168.7.0/24）是协议常量，
    // 仅允许与 usb_net_ip / usb_net_dhcp_* 同行的这三个默认地址。
    allow: /usb_net_(?:ip|dhcp_start|dhcp_end)[^\n]*192\.168\.7\.(?:2|10|100)\b|192\.168\.7\.(?:2|10|100)\b[^\n]*usb_net_(?:ip|dhcp_start|dhcp_end)/,
  },
  {
    id: 'private-ip-10',
    desc: '10.x.x.x 内网地址',
    re: /(?<![\d.])10\.(?:1[0-9]{2}|[2-9]\d|\d{1,2})\.\d{1,3}\.\d{1,3}\b/,
    // SeeleLink 官方内网 OTA 只读静态镜像（106 主源 / 177 镜像）
    allow: /10\.18\.224\.(?:106|177)\b/,
  },
  {
    id: 'private-ip-172',
    desc: '172.16-31.x.x 内网地址',
    re: /(?<![\d.])172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/,
  },
  {
    id: 'private-host',
    desc: '内部主机 / 域名 / 用户名',
    re: /\b(raidenmei|seele-1\d\d|xinyude|Mac-Studio|gaowei15)\b/i,
  },

  // ── 本机路径 ─────────────────────────────────────────────────────
  {
    id: 'local-path-unix',
    desc: '本机绝对路径',
    re: /\/Users\/mei\b|\/data_1n1\b|\/data_1n2\b/,
  },
  {
    id: 'local-path-win',
    desc: 'Windows 本机绝对路径',
    re: /\b[DEF]:\\(?:workspace|openclaw|Users\\(?!Public)|tool|tools)\b/i,
    allow: /path\.join\('D:', 'workspace', 'tools', 'platform-tools'\)/, // 通用兜底探测，不含个人信息
  },
  {
    id: 'workdir-name',
    desc: '内部工作目录名',
    re: /\b(openclaw_workspace|seele-workspace)\b/i,
  },

  // ── 凭据 ─────────────────────────────────────────────────────────
  {
    id: 'secret-key',
    desc: '疑似 API key',
    re: /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/,
  },
  {
    id: 'secret-bearer',
    desc: '硬编码 Bearer token',
    re: /Bearer\s+[A-Za-z0-9._~+/-]{24,}/,
    allow: /Bearer\s+(?:<|\$\{|token|xxx|your)/i,
  },
  {
    id: 'secret-private-key',
    desc: '私钥块',
    re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/,
  },
  {
    id: 'secret-password-literal',
    desc: '明文密码赋值',
    re: /(?:password|passwd|pwd)\s*[:=]\s*["'][^"'\s]{6,}["']/i,
    allow: /(?:password|passwd|pwd)\s*[:=]\s*["'](?:\*+|x+|your|<|\$\{|changeme|example|placeholder|test)/i,
  },
];

function runGit(args) {
  const env = { ...process.env };
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env });
  } catch (e) {
    // macOS: xcode-select 指向未同意许可的 Xcode 时 git 会被拦，
    // 自动回退到 CommandLineTools（仅本进程，不改系统设置）。
    const msg = String((e && (e.stderr || e.message)) || '');
    if (process.platform === 'darwin' && msg.includes('Xcode license')) {
      const clt = '/Library/Developer/CommandLineTools';
      try {
        return execFileSync('git', args, {
          cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
          env: { ...env, DEVELOPER_DIR: clt },
        });
      } catch (e2) { /* fall through */ }
    }
    throw e;
  }
}

function listTrackedFiles(includeUntracked) {
  try {
    const args = includeUntracked
      ? ['ls-files', '--cached', '--others', '--exclude-standard', '-z']
      : ['ls-files', '-z'];
    const out = runGit(args);
    return out.split('\0').filter(Boolean);
  } catch (e) {
    console.error('[check-public] 无法读取 git 文件列表:', e.message);
    process.exit(2);
  }
}

function isProbablyText(file) {
  const ext = path.extname(file).toLowerCase();
  if (SKIP_EXT.has(ext)) return false;
  if (SKIP_FILES.has(file)) return false;
  return true;
}

function scan() {
  const files = listTrackedFiles(process.argv.includes('--all')).filter(isProbablyText);
  const hits = [];
  const ruleCounts = {};

  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    let content;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) continue;
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) continue; // 二进制
      content = buf.toString('utf8');
    } catch {
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (const rule of RULES) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!rule.re.test(line)) continue;
        if (rule.allow && rule.allow.test(line)) continue;
        hits.push({
          file: rel,
          line: i + 1,
          rule: rule.id,
          desc: rule.desc,
          // 截断并打码，避免把敏感值本身再写进日志
          snippet: line.trim().slice(0, 160).replace(/[A-Za-z0-9_-]{20,}/g, '***'),
        });
        ruleCounts[rule.id] = (ruleCounts[rule.id] || 0) + 1;
      }
    }
  }

  return { files: files.length, hits, ruleCounts };
}

const result = scan();

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`[check-public] 已扫描 ${result.files} 个文件`);
  if (result.hits.length === 0) {
    console.log('[check-public] ✅ 未发现敏感内容');
  } else {
    console.log(`[check-public] ❌ 命中 ${result.hits.length} 处，按类别：`);
    for (const [id, n] of Object.entries(result.ruleCounts)) {
      console.log(`  - ${id}: ${n}`);
    }
    console.log('');
    for (const h of result.hits) {
      console.log(`${h.file}:${h.line}  [${h.rule}]  ${h.snippet}`);
    }
    console.log('\n请修正上述内容后重试。规则定义见 scripts/check-public.cjs。');
  }
}

process.exit(result.hits.length === 0 ? 0 : 1);
