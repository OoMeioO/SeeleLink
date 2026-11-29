#!/usr/bin/env node
/**
 * publish-github.cjs — 把当前工作树导出为「一条干净提交」并推送到公开 GitHub 仓库
 *
 * 为什么不用现有历史：
 *   Gitee 上的历史提交可能包含厂商名、内网地址等敏感信息。公开仓库只允许
 *   出现当前这一份经过脱敏的代码，因此每次发布都在临时仓库里重新初始化，
 *   只提交 git 跟踪的文件，然后 force-push 覆盖 GitHub main。
 *
 * 用法：
 *   node scripts/publish-github.cjs                 # 预演（只扫描 + 统计，不推送）
 *   node scripts/publish-github.cjs --push          # 推送单条提交到 GitHub main
 *   node scripts/publish-github.cjs --push --tag    # 同时创建并推送 v<version> tag
 *
 * 环境变量：
 *   SEELELINK_GITHUB_URL  目标仓库，默认 https://github.com/OoMeioO/SeeleLink.git
 */

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REMOTE = process.env.SEELELINK_GITHUB_URL || 'https://github.com/OoMeioO/SeeleLink.git';
const DO_PUSH = process.argv.includes('--push');
const DO_TAG = process.argv.includes('--tag');
const KEEP = process.argv.includes('--keep');

// macOS 上若 xcode-select 指向未同意许可的 Xcode，git 会直接报错。
// 这里自动回退到 CommandLineTools（不改系统设置，只影响本脚本子进程）。
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
function gitEnv() {
  if (process.platform !== 'darwin') return GIT_ENV;
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT, env: GIT_ENV, stdio: 'ignore' });
    return GIT_ENV;
  } catch {
    const clt = '/Library/Developer/CommandLineTools';
    if (fs.existsSync(clt)) return { ...GIT_ENV, DEVELOPER_DIR: clt };
    return GIT_ENV;
  }
}
const ENV = gitEnv();

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: ROOT, env: ENV, encoding: 'utf8', ...opts }).trim();
}

function fail(msg) {
  console.error(`\n[publish-github] ❌ ${msg}\n`);
  process.exit(1);
}

// 1) 脱敏门禁
console.log('[publish-github] 运行脱敏扫描…');
const scan = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-public.cjs')], {
  cwd: ROOT, env: ENV, stdio: 'inherit',
});
if (scan.status !== 0) fail('脱敏扫描未通过，已中止推送');

// 2) 版本
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = String(pkg.version || '').trim();
if (!version) fail('package.json 缺少 version');
const tag = `v${version}`;

// 3) 收集跟踪文件
let tracked;
try {
  tracked = sh('git', ['ls-files', '-z']).split('\0').filter(Boolean);
} catch (e) {
  fail(`无法读取 git 文件列表：${e.message}`);
}
if (tracked.length === 0) fail('没有可发布的文件');

// 4) 导出到临时仓库
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seelelink-public-'));
let totalBytes = 0;
for (const rel of tracked) {
  const src = path.join(ROOT, rel);
  const dst = path.join(tmp, rel);
  let stat;
  try { stat = fs.statSync(src); } catch { continue; }
  if (!stat.isFile()) continue;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  // 保留可执行位（pkg postinstall、脚本等）
  fs.chmodSync(dst, stat.mode & 0o777);
  totalBytes += stat.size;
}

const run = (cmd, args, cwd = tmp) => execFileSync(cmd, args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

run('git', ['init', '-q', '-b', 'main']);
run('git', ['add', '-A']);
run('git', ['-c', 'user.name=SeeleLink Release', '-c', 'user.email=release@seelelink.local', 'commit', '-q', '-m', `SeeleLink ${tag}`]);
const commit = run('git', ['rev-parse', 'HEAD']).trim();

console.log(`[publish-github] 待发布：${tracked.length} 个文件，${(totalBytes / 1024 / 1024).toFixed(1)} MB`);
console.log(`[publish-github] 版本：${tag}`);
console.log(`[publish-github] 临时提交：${commit.slice(0, 12)}`);
console.log(`[publish-github] 目标：${REMOTE} (main)`);

if (!DO_PUSH) {
  console.log('\n[publish-github] 预演完成。确认无误后加 --push 正式推送（会 force-push 覆盖远端 main）。');
  if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
}

// 5) 推送
try {
  run('git', ['remote', 'add', 'origin', REMOTE]);
  run('git', ['push', '--force', 'origin', 'main:main']);
  if (DO_TAG) {
    run('git', ['-c', 'user.name=SeeleLink Release', '-c', 'user.email=release@seelelink.local', 'tag', '-a', tag, '-m', `SeeleLink ${tag}`]);
    run('git', ['push', 'origin', tag]);
  }
  console.log(`\n[publish-github] ✅ 已推送 ${tag}${DO_TAG ? '（含 tag，已触发 GitHub Actions 发布）' : '（未推 tag，不会触发发布）'}`);
  console.log(`[publish-github] https://github.com/${REMOTE.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '')}/actions`);
} catch (e) {
  const detail = (e.stderr || e.stdout || e.message || '').toString().trim();
  fail(`推送失败：${detail || '请先执行 gh auth login 或配置 git 凭据'}`);
} finally {
  if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });
}
