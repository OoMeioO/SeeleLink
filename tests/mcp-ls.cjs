// mcp-ls.cjs — list MCP tools of a local/remote SeeleLink MCP server (SSE transport).
// usage: node mcp-ls.cjs [url]   (default http://127.0.0.1:9381/)
const http = require('http');

const url = new URL(process.argv[2] || 'http://127.0.0.1:9381/');
const METHOD = process.argv[3] || 'tools/list';

function rpc(port, hostname, method, params = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    const req = http.request({
      host: hostname, port, path: '/', method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      res.setEncoding('utf8');
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        // SSE can stream; take the last line that parses as JSON
        const lines = data.split('\n').filter(Boolean);
        let last = null;
        for (const line of lines) {
          const m = line.match(/^data: (.*)$/);
          if (m) { try { last = JSON.parse(m[1]); } catch (e) {} }
        }
        resolve(last || data);
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

(async () => {
  // initialize handshake required by MCP
  await rpc(url.port, url.hostname, 'initialize', {
    protocolVersion: '2024-11-05', capabilities: {},
    clientInfo: { name: 'mcp-ls', version: '1.0' },
  });
  const res = await rpc(url.port, url.hostname, METHOD);
  console.log(JSON.stringify(res, null, 2).slice(0, 16000));
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });