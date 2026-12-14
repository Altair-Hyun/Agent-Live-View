// Relay address (proxy): sits in front of the dev server
// - Inserts one display script (overlay.js) into HTML responses
// - Passes HMR (WebSocket) connections through unchanged
// - Sends change notices to the page with SSE (server push)
// Accepts connections only from this computer (127.0.0.1).
'use strict';
const http = require('http');
const net = require('net');

const PREFIX = '/__agent_live_view__/';
const TAG = `<script src="${PREFIX}overlay.js"></script>`;

/**
 * @param {string} target Dev server address (e.g. http://127.0.0.1:5199)
 * @param {() => string} overlaySource Display script contents (read on every request)
 * @returns {Promise<{ origin: string, viewers: number, broadcast(ev: object): void, close(): void }>}
 */
function createProxy(target, overlaySource) {
  const t = new URL(target);
  const clients = new Set();
  let lastMarks = null;

  const server = http.createServer((req, res) => {
    if (req.url === `${PREFIX}overlay.js`) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(overlaySource());
      return;
    }
    if (req.url === `${PREFIX}events`) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': connected\n\n');
      if (lastMarks) res.write(`data: ${JSON.stringify({ ...lastMarks, flash: [] })}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    const headers = { ...req.headers, host: t.host, 'accept-encoding': 'identity' };
    const up = http.request({ hostname: t.hostname, port: t.port, path: req.url, method: req.method, headers }, (ur) => {
      const h = { ...ur.headers };
      if (h.location) h.location = h.location.replace(t.origin, origin());
      if (!/^text\/html/i.test(h['content-type'] || '')) {
        res.writeHead(ur.statusCode, h);
        ur.pipe(res);
        return;
      }
      const chunks = [];
      ur.on('data', (c) => chunks.push(c));
      ur.on('end', () => {
        let html = Buffer.concat(chunks).toString('utf8');
        html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${TAG}</head>`) : TAG + html;
        const body = Buffer.from(html, 'utf8');
        delete h['transfer-encoding'];
        h['content-length'] = String(body.length);
        res.writeHead(ur.statusCode, h);
        res.end(body);
      });
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });

  // WebSocket and other upgrades: replace Host and pipe the raw connection straight through
  server.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(Number(t.port), t.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        lines.push(`${k}: ${k.toLowerCase() === 'host' ? t.host : req.rawHeaders[i + 1]}`);
      }
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    // When either side closes, close both (the dev server socket may be half-open and never close on its own)
    const kill = () => { socket.destroy(); upstream.destroy(); };
    for (const s of [socket, upstream]) { s.on('error', kill); s.on('close', kill); s.on('end', kill); }
  });

  const origin = () => `http://127.0.0.1:${server.address().port}`;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      get origin() { return origin(); },
      // 번호 네모를 받으려고 연결해 있는 페이지 수(= 지금 떠 있는 브라우저 화면 수)
      get viewers() { return clients.size; },
      broadcast(ev) {
        if (ev.type === 'marks') lastMarks = ev;
        if (ev.type === 'reset') lastMarks = null;
        const line = `data: ${JSON.stringify(ev)}\n\n`;
        for (const c of clients) c.write(line);
      },
      close() {
        for (const c of clients) c.end();
        server.close();
        server.closeAllConnections?.();
      },
    }));
  });
}

module.exports = { createProxy };
