/**
 * ftp-e2e.cjs — end-to-end test for the zero-dependency FTP client
 * (electron/ftp-ipc.cjs).
 *
 * Spins up a minimal RFC-959 FTP server on 127.0.0.1:<random port>, then
 * exercises connect / login / pwd / cwd / mkdir / list (MLSD+LIST) /
 * upload / download / delete with binary-integrity verification.
 *
 * Run: node tests/ftp-e2e.cjs
 */
'use strict';

const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { FtpClient, createFtpOps } = require('../electron/ftp-ipc.cjs');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'seelelink-ftp-test-'));
let passed = 0;
let failed = 0;

function ok(cond, msg) {
  if (cond) { passed++; console.log('  PASS  ' + msg); }
  else { failed++; console.log('  FAIL  ' + msg); }
}

// ── Minimal FTP server ───────────────────────────────────────────────
function createFtpServer(onLog) {
  const dataServer = net.createServer();
  let dataHost = '127.0.0.1';
  let dataPort = 0;
  let dataConnPromise = null;   // promise resolving to the accepted data socket

  function openPassive() {
    // Each PASV spins a fresh data listener; the accepted socket resolves
    // dataConnPromise. This avoids cross-transfer slot reuse.
    return new Promise((resolve) => {
      const srv = net.createServer((sock) => {
        if (srv._resolve) { srv._resolve(sock); srv._resolve = null; }
      });
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        onLog && onLog('PASV port ' + port);
        dataConnPromise = new Promise((r) => { srv._resolve = r; });
        resolve({ port, close: () => { try { srv.close(); } catch (e) {} } });
      });
    });
  }

  function server() {
    const srv = net.createServer((sock) => {
      sock.setNoDelay(true);
      // 客户端可能随时断开(取消下载/关闭控制连接),不要让它冒泡成未捕获异常
      sock.on('error', () => {});
      let buf = '';
      sock.write('220 SeeleLink-Test FTP ready\r\n');

      const reply = (code, text) => sock.write(code + ' ' + text + '\r\n');

      const handle = async (line) => {
        const cmd = line.split(' ')[0].toUpperCase();
        const arg = line.slice(cmd.length).trim();

        try {
          switch (cmd) {
            case 'USER':
              reply('331', 'Password required');
              break;
            case 'PASS':
              reply('230', 'Logged in');
              break;
            case 'PWD':
              reply('257', '"' + cwd + '" is the current directory');
              break;
            case 'CWD': {
              if (arg === '/' || arg === '') { cwd = '/'; reply('250', 'OK'); break; }
              const next = path.resolve(ROOT + cwd, arg);
              if (next.startsWith(ROOT) && fs.existsSync(next) && fs.statSync(next).isDirectory()) {
                cwd = '/' + path.relative(ROOT, next).replace(/\\/g, '/') || '/';
                reply('250', 'Directory changed to ' + cwd);
              } else reply('550', 'No such directory');
              break;
            }
            case 'MKD': {
              const target = path.resolve(ROOT + cwd, arg);
              fs.mkdirSync(target, { recursive: true });
              reply('257', '"' + arg + '" created');
              break;
            }
            case 'TYPE':
              reply('200', 'Type set');
              break;
            case 'FEAT': {
              // basic-ftp 依据 MLST 特性启用 MLSD 目录列表(真实服务器同样如此)
              sock.write('211-Features:\r\n MLST type;size;modify;unix.mode;\r\n  MLSD\r\n211 End\r\n');
              break;
            }
            case 'PASV': {
              const { port, close } = await openPassive();
              pendingClose = close;
              const p1 = Math.floor(port / 256);
              const p2 = port % 256;
              reply('227', 'Entering Passive Mode (127,0,0,1,' + p1 + ',' + p2 + ')');
              break;
            }
            case 'MLSD':
            case 'LIST': {
              const dirPath = cwd === '/' ? ROOT : path.resolve(ROOT, '.' + cwd);
              const list = fs.readdirSync(dirPath, { withFileTypes: true });
              reply('150', 'Opening data connection');
              // The client opens its passive data connection right after PASV;
              // await it before pushing bytes.
              const sock = await dataConnPromise;
              const lines2 = list.map((d) => {
                const full = path.join(dirPath, d.name);
                const st = fs.statSync(full);
                if (cmd === 'MLSD') {
                  return 'type=' + (d.isDirectory() ? 'dir' : 'file') + ';size=' + st.size + ';modify=' +
                    '20260102030405; ' + d.name;
                }
                const perms = d.isDirectory() ? 'drwxr-xr-x' : '-rw-r--r--';
                const t = st.mtime;
                // 标准 Unix 风格: "Jan 02 03:04"（basic-ftp 的 Unix 解析器要求月份缩写）
                const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                const ts = MONTHS[t.getMonth()] + ' ' +
                  t.getDate().toString().padStart(2, '0') + ' ' +
                  t.getHours().toString().padStart(2, '0') + ':' +
                  t.getMinutes().toString().padStart(2, '0');
                return perms + ' 1 owner group ' + st.size + ' ' + ts + ' ' + d.name;
              });
              sock.write(lines2.join('\r\n') + '\r\n');
              sock.end();
              reply('226', 'Directory send OK');
              break;
            }
            case 'STOR': {
              const filePath = cwd === '/' ? path.join(ROOT, arg) : path.resolve(ROOT, '.' + cwd, arg);
              reply('150', 'Ok to send data');
              const dataSock = await dataConnPromise;
              const ws = fs.createWriteStream(filePath);
              dataSock.pipe(ws);
              dataSock.on('close', () => reply('226', 'Transfer complete'));
              break;
            }
            case 'RETR': {
              console.log('[Srv] RETR enter, arg=', arg, 'cwd=', cwd);
              const filePath = cwd === '/' ? path.join(ROOT, arg) : path.resolve(ROOT, '.' + cwd, arg);
              const st = fs.statSync(filePath);
              reply('150', 'Opening data connection (' + st.size + ' bytes)');
              console.log('[Srv] RETR 150 sent, awaiting dataConnPromise');
              const dataSock = await dataConnPromise;
              console.log('[Srv] RETR got dataSock, streaming');
              const rs = fs.createReadStream(filePath);
              rs.pipe(dataSock);
              rs.on('end', () => dataSock.end());
              dataSock.on('close', () => { console.log('[Srv] RETR close -> 226'); reply('226', 'Transfer complete'); });
              break;
            }
            case 'DELE': {
              const filePath = cwd === '/' ? path.join(ROOT, arg) : path.resolve(ROOT, '.' + cwd, arg);
              if (fs.existsSync(filePath)) { fs.unlinkSync(filePath); reply('250', 'File deleted'); }
              else reply('550', 'No such file');
              break;
            }
            case 'RMD': {
              const dirPath = cwd === '/' ? path.join(ROOT, arg) : path.resolve(ROOT, '.' + cwd, arg);
              if (fs.existsSync(dirPath)) { fs.rmdirSync(dirPath); reply('250', 'Directory removed'); }
              else reply('550', 'No such dir');
              break;
            }
            case 'QUIT':
              reply('221', 'Goodbye');
              try { if (pendingClose) pendingClose(); } catch (e) {}
              sock.end();
              break;
            default:
              reply('502', 'Command not implemented: ' + cmd);
          }
        } catch (e) {
          sock.write('451 Local error: ' + e.message + '\r\n');
        }
      };

      let cwd = '/';
      let pendingClose = null;

      sock.on('data', (d) => {
        buf += d.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\r\n')) !== -1) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (line.trim()) handle(line.trim());
        }
      });
    });
    return srv;
  }

  const srv = server();
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, ROOT }));
  });
}

async function main() {
  const { srv, port, ROOT } = await createFtpServer();
  console.log('FTP server on 127.0.0.1:' + port + '  root=' + ROOT);
  const client = new FtpClient((...a) => {});
  client.ftpDebug = true;
  let ops = null;

  try {
    // connect + login
    console.log('connect/login');
    await client.connect('127.0.0.1', port);
    await client.login('tester', 'secret');
    ok(client.connected, 'connected + logged in');

    // pwd
    let pwd = await client.pwd();
    ok(pwd === '/', 'pwd returns /, got: ' + pwd);

    // mkdir + cwd
    await client.mkdir('sub');
    await client.cd('sub');
    pwd = await client.pwd();
    ok(pwd === '/sub', 'cwd sub -> pwd /sub, got: ' + pwd);
    await client.cd('/');
    ok(client.cwd === '/', 'cwd / back to root, got: ' + client.cwd);

    // create binary file, upload
    const src = path.join(ROOT, 'payload.bin');
    const rand = crypto.randomBytes(1024 * 512); // 512 KB random binary
    fs.writeFileSync(src, rand);
    const fileToUp = path.join(ROOT, '..', 'payload-up.bin');
    fs.copyFileSync(src, fileToUp);
    // upload uses local file path + remote dir; use a temp local
    const localUpload = path.join(os.tmpdir(), 'seelelink-up-src.bin');
    fs.copyFileSync(src, localUpload);

    let progress = 0;
    const upRes = await client.upload(localUpload, '/payload.bin', (s) => { progress = s; });
    ok(upRes.ok === true, 'upload ok, code=' + upRes.code + ' sent=' + upRes.sent);
    ok(upRes.sent === rand.length, 'uploaded full size, sent=' + upRes.sent);
    ok(progress === rand.length, 'progress reached total, val=' + progress);
    const uploaded = fs.readFileSync(path.join(ROOT, 'payload.bin'));
    ok(uploaded.equals(rand), 'uploaded bytes match source (binary integrity)');

    // list (MLSD first)
    const items = await client.list('/');
    ok(Array.isArray(items) && items.length >= 2, 'list returns items: ' + JSON.stringify(items.map(i => i.name)));
    const pay = items.find((i) => i.name === 'payload.bin');
    ok(pay && pay.type === 'file' && pay.size === rand.length, 'listing sees payload.bin with correct size');
    const sub = items.find((i) => i.name === 'sub');
    ok(sub && sub.type === 'dir', 'listing sees sub dir');

    // download
    const localDl = path.join(ROOT, 'downloaded.bin');
    const dlRes = await client.download('/payload.bin', localDl, () => {});
    ok(dlRes.ok === true && dlRes.received === rand.length, 'download received ' + dlRes.received + ' bytes');
    const dlBytes = fs.readFileSync(localDl);
    ok(dlBytes.equals(rand), 'downloaded bytes match source (binary integrity)');

    // ops download: 同名文件下载两次 → 第二次自动加 " (1)" 后缀,不覆盖
    ops = createFtpOps({ log: () => {} });
    const connRes = await ops.connect('t-ops', { host: '127.0.0.1', port, username: 'tester', password: 'testpass' });
    ok(connRes.ok === true, 'ops connect ok');

    // 同名上传:必须直接返回 EEXIST,不能覆盖,也不能让 STOR 挂起
    const upConflict = await ops.upload('t-ops', src, '/');
    ok(upConflict.ok === false && upConflict.code === 'EEXIST', 'same-name upload rejected (EEXIST)');
    ok(fs.readFileSync(path.join(ROOT, 'payload.bin')).equals(rand), 'same-name upload did not overwrite remote file');

    const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seelelink-dl-'));
    const r1 = await ops.download('t-ops', '/payload.bin', dlDir, rand.length, 'dl-a');
    const r2 = await ops.download('t-ops', '/payload.bin', dlDir, rand.length, 'dl-b');
    ok(r1.ok && path.basename(r1.localPath) === 'payload.bin', 'first download keeps original name');
    ok(r2.ok && path.basename(r2.localPath) === 'payload (1).bin',
      'second same-name download gets (1) suffix, got ' + (r2.localPath && path.basename(r2.localPath)));
    ok(r1.ok && r2.ok && fs.readFileSync(r1.localPath).equals(rand) && fs.readFileSync(r2.localPath).equals(rand),
      'both same-name copies intact');
    ok(!fs.readdirSync(dlDir).some((n) => n.endsWith('.part')), 'no .part left after downloads');

    // 取消下载:立即取消,返回 cancelled 且不残留 .part
    const pCancel = ops.download('t-ops', '/payload.bin', dlDir, rand.length, 'dl-cancel');
    const cancelRes = ops.cancel('dl-cancel');
    const rCancel = await pCancel;
    ok(cancelRes.ok === true && rCancel.cancelled === true, 'cancel download returns cancelled=true');
    ok(!fs.readdirSync(dlDir).some((n) => n.endsWith('.part')), 'cancelled download leaves no .part');
    try { fs.rmSync(dlDir, { recursive: true, force: true }); } catch (e) {}

    // delete file + dir
    const delRes = await client.delFile('/payload.bin');
    ok(delRes.code === 250, 'delete file ok');
    await client.rmdir('/sub');
    const after = await client.list('/');
    ok(!after.find((i) => i.name === 'sub'), 'sub dir removed');

    // quit
    await client.quit();
    ok(!client.connected, 'disconnected after quit');
  } catch (e) {
    ok(false, 'EXCEPTION: ' + e.stack);
  } finally {
    try { if (ops) ops.cleanupAll(); } catch (e) {}
    try { client.disconnect(); } catch (e) {}
    try { srv.close(); } catch (e) {}
    try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch (e) {}
  }

  console.log('\npassed=' + passed + ' failed=' + failed);
  process.exit(failed === 0 ? 0 : 1);
}

main();