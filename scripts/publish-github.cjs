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
 *   node scripts/publish-github.cjs --check         # 对比当前工作树与 GitHub main（漂移时退出码 1）
 *   node scripts/publish-github.cjs --push          # 推送单条提交到 GitHub main
 *   node scripts/publish-github.cjs --push --tag    # 同时创建并推送 v<version> tag
 *
 * 防呆：
 *   --push 默认要求工作树干净、且本地 HEAD 与 Gitee origin/main 一致；
 *   确需跳过时用 --allow-dirty / --allow-unpushed。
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
const DO_CHECK = process.argv.includes('--check');
const ALLOW_DIRTY = process.argv.includes('--allow-dirty');
const ALLOW_UNPUSHED = process.argv.includes('--allow-unpushed');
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

// 2b) 防呆：GitHub 只能是 Gitee 已提交内容的镜像。
//   - --push 默认要求工作树干净（未提交改动会先出现在 GitHub、却没进 Gitee 历史）
//   - --push 默认要求本地 HEAD 与 Gitee origin/main 一致（未 push 的提交同理）
if (DO_PUSH && !ALLOW_DIRTY) {
  const dirty = sh('git', ['status', '--porcelain']).split('\n').map((s) => s.trim()).filter(Boolean);
  if (dirty.length) {
    fail('工作树有未提交改动，先提交并 push 到 Gitee（或加 --allow-dirty 显式覆盖）：\n  ' + dirty.join('\n  '));
  }
}
if (DO_PUSH && !ALLOW_UNPUSHED) {
  try {
    const upstream = sh('git', ['rev-parse', '--verify', 'origin/main']);
    const counts = sh('git', ['rev-list', '--left-right', '--count', 'HEAD...origin/main']).split(/\s+/).map(Number);
    const [ahead, behind] = counts;
    if (ahead > 0 || behind > 0) {
      fail(`本地 HEAD 与 Gitee origin/main 不一致（ahead ${ahead || 0}, behind ${behind || 0}）。先 push/pull Gitee，或加 --allow-unpushed 显式覆盖。\n  HEAD ${sh('git', ['rev-parse', '--short', 'HEAD'])} / origin/main ${upstream.slice(0, 7)}`);
    }
  } catch (e) {
    // 没有 origin/main 时跳过检查（例如全新克隆/离线）
    console.warn('[publish-github] 无法检查 Gitee origin/main，跳过上游一致性检查');
  }
}

// 3) 收集跟踪文件
let tracked;
try {
  tracked = sh('git', ['ls-files', '-z']).split('\0').filter(Boolean);
} catch (e) {
  fail(`无法读取 git 文件列表：${e.message}`);
}
if (tracked.length === 0) fail('没有可发布的文件');

// 保留 git 索引中的可执行位（例如 build/pkg-scripts/postinstall）。
// Windows 上 fs.stat 不一定会报告 execute bit，必须从 Gitee 仓库的索引读取。
const execFiles = new Set();
try {
  for (const line of sh('git', ['ls-files', '-s', '-z']).split('\0')) {
    const m = line.match(/^100755\s+\w+\s+\d+\t(.+)$/);
    if (m) execFiles.add(m[1]);
  }
} catch (e) {
  console.warn('[publish-github] 无法读取可执行位，按普通文件发布');
}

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
if (execFiles.size) {
  const list = [...execFiles].filter((f) => fs.existsSync(path.join(tmp, f)));
  if (list.length) run('git', ['update-index', '--chmod=+x', ...list]);
}
run('git', ['-c', 'user.name=SeeleLink Release', '-c', 'user.email=release@seelelink.local', 'commit', '-q', '-m', `SeeleLink ${tag}`]);
const commit = run('git', ['rev-parse', 'HEAD']).trim();

console.log(`[publish-github] 待发布：${tracked.length} 个文件，${(totalBytes / 1024 / 1024).toFixed(1)} MB`);
console.log(`[publish-github] 版本：${tag}`);
console.log(`[publish-github] 临时提交：${commit.slice(0, 12)}`);
console.log(`[publish-github] 目标：${REMOTE} (main)`);

// 4b) --check：对比当前工作树与 GitHub main，不推送
if (DO_CHECK) {
  let drift = '';
  try {
    run('git', ['remote', 'add', 'origin', REMOTE]);
    run('git', ['fetch', '-q', 'origin', 'main']);
    drift = run('git', ['diff', '--name-status', 'HEAD', 'origin/main']).trim();
  } catch (e) {
    const detail = (e.stderr || e.stdout || e.message || '').toString().trim();
    console.error(`\n[publish-github] ❌ 无法对比 GitHub main：${detail || e.message}`);
    if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
  }
  if (drift) {
    console.log('\n[publish-github] 与 GitHub main 的差异（本地工作树 → GitHub）：\n' + drift);
    console.log('\n[publish-github] 存在漂移。确认要发布时执行 --push。');
  } else {
    console.log('\n[publish-github] ✅ 与 GitHub main 完全一致，无漂移。');
  }
  if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(drift ? 1 : 0);
}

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
  console.log(`\n[publish-github] ✅ 已推送 ${tag}${DO_TAG ? '（含 tag；Actions 当前禁用，不会自动构建）' : '（未推 tag）'}`);
  console.log(`[publish-github] https://github.com/${REMOTE.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '')}/actions`);
} catch (e) {
  const detail = (e.stderr || e.stdout || e.message || '').toString().trim();
  fail(`推送失败：${detail || '请先执行 gh auth login 或配置 git 凭据'}`);
} finally {
  if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });
}
