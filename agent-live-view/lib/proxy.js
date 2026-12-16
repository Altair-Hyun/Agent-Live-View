// Relay address (proxy): sits in front of the dev server
// - Inserts one display script (overlay.js) into HTML responses
// - Passes HMR (WebSocket) connections through unchanged
// - Sends change notices to the page with SSE (server push)
// - Receives screen snapshots from the page (POST snapshot) and shows saved ones again (GET screen/…)
// Accepts connections only from this computer (127.0.0.1), and only requests addressed to the relay itself:
// a Host other than 127.0.0.1/localhost:<port> (DNS rebinding) or an Origin from another site gets 403.
// Without this, the relay would also undo the dev server's own Host check, because it rewrites Host when forwarding.
'use strict';
const http = require('http');
const net = require('net');

const PREFIX = '/__agent_live_view__/';
const TAG = `<script src="${PREFIX}overlay.js"></script>`;

/** 저장한 화면 → 다시 보여 줄 HTML. 스크립트는 우리 표시 스크립트(번호 네모를 다시 그림)와 스크롤 되돌리기뿐. */
function screenHtml(snap, marks) {
  const data = JSON.stringify({ marks: marks || [], scrollX: snap.scrollX || 0, scrollY: snap.scrollY || 0 }).replace(/</g, '\\u003c');
  // <base>: 그림 같은 상대 주소를 저장 당시 페이지 기준으로(지금 중계 주소의 개발 서버로) 풀게 한다
  const head = `<base href="${String(snap.path || '/').replace(/"/g, '&quot;')}"><script>window.__agentLiveViewStatic=${data}</script>${TAG}`;
  return /<head[^>]*>/i.test(snap.html) ? snap.html.replace(/<head[^>]*>/i, (m) => m + head) : head + snap.html;
}

/**
 * @param {string} target Dev server address (e.g. http://127.0.0.1:5199)
 * @param {() => string} overlaySource Display script contents (read on every request)
 * @param {{ onSnapshot?: (snap: object) => void, getScreen?: (key: string) => ({ snap: object, marks: object[] } | null) }} [screens]
 *   onSnapshot: 페이지가 떠 보낸 화면을 받는다. getScreen: 저장한 화면을 찾아 준다(주소 screen/<key>).
 * @returns {Promise<{ origin: string, viewers: number, broadcast(ev: object): void, close(): void }>}
 */
function createProxy(target, overlaySource, screens = {}) {
  const t = new URL(target);
  const clients = new Set();
  let lastMarks = null;

  const server = http.createServer((req, res) => {
    if (!trusted(req)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    if (req.url === `${PREFIX}overlay.js`) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(overlaySource());
      return;
    }
    if (req.method === 'POST' && req.url === `${PREFIX}snapshot`) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try { if (screens.onSnapshot) screens.onSnapshot(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { /* 깨진 화면은 버림 */ }
        res.writeHead(204); res.end();
      });
      return;
    }
    if (req.method === 'GET' && req.url.startsWith(`${PREFIX}screen/`)) {
      const found = screens.getScreen ? screens.getScreen(decodeURIComponent(req.url.slice(`${PREFIX}screen/`.length).split('?')[0])) : null;
      if (!found) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('저장한 화면이 없습니다'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(screenHtml(found.snap, found.marks));
      return;
    }
    if (req.url === `${PREFIX}events`) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': connected\n\n');
      // 새로 연결된 화면에 지금 번호를 다시 보낸다. initial: 이 화면은 수정이 끝난 뒤 열렸으니 "후" 화면으로 저장할 만하다
      if (lastMarks) res.write(`data: ${JSON.stringify({ ...lastMarks, flash: [], initial: true })}\n\n`);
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
    if (!trusted(req)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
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

  /** 중계 주소 자신에게 온 요청인가: Host는 127.0.0.1·localhost:<포트>, Origin이 있으면 그 주소(http/ws)여야 한다 */
  function trusted(req) {
    const port = server.address().port;
    const ok = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!ok.has(String(req.headers.host || '').toLowerCase())) return false;
    const from = req.headers.origin;
    if (from === undefined) return true; // 주소창으로 연 페이지, 같은 주소의 일반 요청
    try {
      const u = new URL(from);
      return (u.protocol === 'http:' || u.protocol === 'ws:') && ok.has(u.host.toLowerCase());
    } catch { return false; } // 'null' 등
  }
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

/** 개발 서버 주소의 경로·쿼리를 중계 주소에 옮겨 적는다.
 *  new URL(경로, origin)은 '//evil.example/x'를 다른 호스트로 읽으므로 pathname·search만 바꾼다. */
function relayUrl(devUrl, relayOrigin) {
  const d = new URL(devUrl);
  const u = new URL(relayOrigin);
  u.pathname = d.pathname;
  u.search = d.search;
  return u.href;
}

module.exports = { createProxy, screenHtml, relayUrl, PREFIX };
