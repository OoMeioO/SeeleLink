/**
 * SSH path-follow cd absolute path fix (run seelelink-crash-cd-20261225).
 *
 * Regression: clicking a folder in the SSH follow file panel sent `cd <name>`
 * (relative to the remote shell cwd, not the panel cwd), so cd failed whenever
 * the shell cwd differed from the panel path (e.g. panel `/` vs shell `~`).
 * Main now resolves the clicked name/`..`/`~` to an absolute path and sends
 * `cd -- '<abs>'\r` with POSIX single-quote escaping.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { readFileSync } from 'fs';
import { join } from 'path';

const require = createRequire(import.meta.url);
const {
  getRemoteHome,
  normalizeRemotePath,
  resolveRemotePath,
  quoteRemotePath,
  buildFollowCdCommand,
  planFollowCd,
  parseCdTargetFromLine,
  parseCdTargetFromOutput,
} = require('../../electron/ssh-follow.cjs');

const ROOT = join(__dirname, '..', '..');
const MAIN = readFileSync(join(ROOT, 'electron', 'main.cjs'), 'utf8');
const APP = readFileSync(join(ROOT, 'src', 'ui', 'App.tsx'), 'utf8');
const INSPECTOR = readFileSync(join(ROOT, 'src', 'ui', 'components', 'Inspector.tsx'), 'utf8');

describe('ssh-follow: resolveRemotePath', () => {
  it('resolves plain directory names against the panel cwd', () => {
    expect(resolveRemotePath('/home/tester', 'project', 'tester')).toBe('/home/tester/project');
    expect(resolveRemotePath('/home/tester', 'project', 'tester')).toBe('/home/tester/project');
    expect(resolveRemotePath('/', 'home', 'tester')).toBe('/home');
    expect(resolveRemotePath('/home', 'tester', 'tester')).toBe('/home/tester');
  });

  it('resolves deep paths and collapses . / .. without escaping root', () => {
    expect(resolveRemotePath('/home/tester', 'a/b/c/d/e', 'tester')).toBe('/home/tester/a/b/c/d/e');
    expect(resolveRemotePath('/home/tester/project', '..', 'tester')).toBe('/home/tester');
    expect(resolveRemotePath('/home/tester', '../..', 'tester')).toBe('/');
    expect(resolveRemotePath('/', '..', 'tester')).toBe('/');
    expect(resolveRemotePath('/home/tester', './a/./b/../c', 'tester')).toBe('/home/tester/a/c');
  });

  it('resolves ~ and ~/... to the connection user home', () => {
    expect(resolveRemotePath('/tmp', '~', 'tester')).toBe('/home/tester');
    expect(resolveRemotePath('/tmp', '~/', 'tester')).toBe('/home/tester');
    expect(resolveRemotePath('/tmp', '~/project', 'tester')).toBe('/home/tester/project');
    expect(resolveRemotePath('/tmp', '~', 'root')).toBe('/root');
    expect(resolveRemotePath('/tmp', '~alice/docs', 'tester')).toBe('/home/alice/docs');
    expect(getRemoteHome('')).toBe('/');
  });

  it('accepts absolute targets and empty/root targets', () => {
    expect(resolveRemotePath('/home/tester', '/var/log', 'tester')).toBe('/var/log');
    expect(resolveRemotePath('/home/tester', '/', 'tester')).toBe('/');
    expect(resolveRemotePath('/home/tester', '', 'tester')).toBe('/home/tester');
    expect(resolveRemotePath(undefined, 'home', 'tester')).toBe('/home');
  });

  it('preserves spaces, quotes, shell metacharacters and CJK in names', () => {
    expect(resolveRemotePath('/home/tester', 'My Project', 'tester')).toBe('/home/tester/My Project');
    expect(resolveRemotePath('/home/tester', "it's a dir", 'tester')).toBe("/home/tester/it's a dir");
    expect(resolveRemotePath('/home/tester', 'a"b$c;d*e&f', 'tester')).toBe('/home/tester/a"b$c;d*e&f');
    expect(resolveRemotePath('/home/tester', '中文目录', 'tester')).toBe('/home/tester/中文目录');
    expect(resolveRemotePath('/home/tester', '-rf', 'tester')).toBe('/home/tester/-rf');
    expect(normalizeRemotePath('/a//b/')).toBe('/a/b');
  });
});

describe('ssh-follow: shell-safe absolute cd command', () => {
  it('always quotes with single quotes and escapes embedded single quotes', () => {
    expect(quoteRemotePath('/home/tester/project')).toBe("'/home/tester/project'");
    expect(quoteRemotePath("/home/tester/it's")).toBe("'/home/tester/it'\\''s'");
    expect(quoteRemotePath('/home/tester/a b')).toBe("'/home/tester/a b'");
    expect(buildFollowCdCommand('/home/tester/a b')).toBe("cd -- '/home/tester/a b'");
  });

  it('produces exact stream bytes cd -- \'<abs>\'\\r for tricky names', () => {
    const cases: Array<[string, string, string]> = [
      ['/home/tester', 'project', "cd -- '/home/tester/project'\r"],
      ['/home/tester', 'My Project', "cd -- '/home/tester/My Project'\r"],
      ['/home/tester', "it's", "cd -- '/home/tester/it'\\''s'\r"],
      ['/home/tester', 'a"b', "cd -- '/home/tester/a\"b'\r"],
      ['/home/tester', '$HOME', "cd -- '/home/tester/$HOME'\r"],
      ['/home/tester', 'a;b', "cd -- '/home/tester/a;b'\r"],
      ['/home/tester', 'a*b', "cd -- '/home/tester/a*b'\r"],
      ['/home/tester', 'a&b', "cd -- '/home/tester/a&b'\r"],
      ['/home/tester', '中文 目录', "cd -- '/home/tester/中文 目录'\r"],
      ['/home/tester', '..', "cd -- '/home'\r"],
      ['/home/tester/project', '..', "cd -- '/home/tester'\r"],
      ['/', '..', "cd -- '/'\r"],
      ['/tmp', '~', "cd -- '/home/tester'\r"],
      ['/tmp', '~/sub dir', "cd -- '/home/tester/sub dir'\r"],
      ['/', 'home', "cd -- '/home'\r"],
      ['/home/tester', 'a/b/c/d/e', "cd -- '/home/tester/a/b/c/d/e'\r"],
      ['/home/tester', "x'; rm -rf / #", "cd -- '/home/tester/x'\\''; rm -rf / #'\r"],
      ['/home/tester', '-rf', "cd -- '/home/tester/-rf'\r"],
    ];
    for (const [cwd, target, expected] of cases) {
      expect(planFollowCd(cwd, target, 'tester').line, `${cwd} + ${target}`).toBe(expected);
      expect(planFollowCd(cwd, target, 'tester').path.startsWith('/')).toBe(true);
    }
  });

  it('rejects NUL bytes', () => {
    expect(() => planFollowCd('/home/tester', 'bad\0name', 'tester')).toThrow(/invalid path/);
  });
});

describe('ssh-follow: echoed cd parsing (maybeFollowSshCwd)', () => {
  it('parses plain, --, single/double quoted and escaped cd lines', () => {
    expect(parseCdTargetFromLine('cd /tmp')).toBe('/tmp');
    expect(parseCdTargetFromLine('  cd  /var/log  ')).toBe('/var/log');
    expect(parseCdTargetFromLine("cd -- '/home/My Project'")).toBe('/home/My Project');
    expect(parseCdTargetFromLine('cd -- "/home/a b"')).toBe('/home/a b');
    expect(parseCdTargetFromLine("cd 'it'\\''s'")).toBe("it's");
    expect(parseCdTargetFromLine('cd ../sibling')).toBe('../sibling');
    expect(parseCdTargetFromLine('cd')).toBe('~');
    expect(parseCdTargetFromLine('cd --')).toBe('~');
    expect(parseCdTargetFromLine('cd /tmp && ls')).toBe('/tmp');
    expect(parseCdTargetFromLine('cd /tmp; pwd')).toBe('/tmp');
  });

  it('ignores non-cd lines and prose starting with cd', () => {
    expect(parseCdTargetFromLine('ls -la')).toBeNull();
    expect(parseCdTargetFromLine('cd is a shell builtin')).toBeNull();
    expect(parseCdTargetFromLine('cdrom /mnt')).toBeNull();
    expect(parseCdTargetFromLine("cd 'unterminated")).toBeNull();
  });

  it('finds the last cd in an ANSI/CRLF output chunk', () => {
    const out = '\x1b[32muser@host\x1b[0m:~$ ls\r\ncd /tmp\r\ncd -- \'/home/My Project\'\r\n';
    expect(parseCdTargetFromOutput(out)).toBe('/home/My Project');
    expect(parseCdTargetFromOutput('nothing here\r\n')).toBeNull();
  });
});

describe('ssh-follow: main.cjs wiring', () => {
  it('uses planFollowCd in ssh:followCd, writes plan.line, updates followCwd + broadcasts', () => {
    const handler = MAIN.slice(MAIN.indexOf("ipcMain.handle('ssh:followCd'"), MAIN.indexOf("ipcMain.handle('followPath:getConfig'"));
    expect(handler).toContain('planFollowCd(conn.followCwd || \'/\', dir, conn.username || \'\')');
    expect(handler).toContain('conn.stream.write(plan.line)');
    expect(handler).toContain('conn.followCwd = plan.path');
    expect(handler).toContain('broadcastSshDir(connId, plan.path)');
    expect(handler).not.toContain('dir.includes(\' \')');
    expect(handler).not.toContain('`cd ${dir}`');
    expect(MAIN).toContain("require('./ssh-follow.cjs')");
  });

  it('keeps maybeFollowSshCwd on the shared parser and updates followCwd/broadcast', () => {
    expect(MAIN).toContain('const target = parseCdTargetFromOutput(text);');
    expect(MAIN).toContain('const next = resolveRemotePath(cwd0, target, conn.username || \'\');');
    expect(MAIN).toContain('conn.followCwd = next;');
    expect(MAIN).toContain('broadcastSshDir(connId, next);');
    expect(MAIN).not.toContain('line.match(/^\\s*cd\\s+(\\S+)\\s*$/)');
  });

  it('both classic right panel and Omni Inspector still delegate relative names to main', () => {
    expect(APP).toContain("window.electronAPI?.sshFollowCd?.(activeSshTab.connId, it.name)");
    expect(APP).toContain("window.electronAPI?.sshFollowCd?.(activeSshTab.connId, '..')");
    expect(APP).toContain('onFollowCd={(dir) => { void window.electronAPI?.sshFollowCd?.(inspectorSession.connId, dir); }}');
    expect(INSPECTOR).toContain('if (it.type === \'dir\') onFollowCd?.(it.name);');
  });

  it('close handler logs its trigger source before deciding quit vs hide-to-tray', () => {
    expect(MAIN).toContain('Window close requested (quitting=${quitting}, minimizeToTray=${minimizeToTray})');
    expect(MAIN).toContain("log('Window hidden to tray');");
  });
});
