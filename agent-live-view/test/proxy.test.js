// Relay address (proxy) tests: real local servers, no VS Code
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const { createProxy } = require('../lib/proxy');

function startTarget() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/') {
        const html = '<html><head><title>t</title></head><body>hi';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': String(Buffer.byteLength(html)) });
        res.end(html);
        return;
      }
      if (req.url === '/redirect') { res.writeHead(302, { location: `http://127.0.0.1:${srv.address().port}/` }); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ host: req.headers.host, enc: req.headers['accept-encoding'] || null }));
    });
    // Mimics an HMR (WebSocket) upgrade: returns the request line and Host in its reply
    srv.on('upgrade', (req, socket) => {
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n${req.url}|${req.headers.host}`);
      socket.on('data', (d) => socket.write(d));
    });
    const close = srv.close.bind(srv);
    srv.close = () => { close(); srv.closeAllConnections(); };
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

const get = (url) => new Promise((resolve, reject) => {
  http.get(url, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ res, body }));
  }).on('error', reject);
});

test('proxy: injects the display script only into HTML and fixes the length', async () => {
  const target = await startTarget();
  const origin = `http://127.0.0.1:${target.address().port}`;
  const p = await createProxy(origin, () => 'window.__fa = 1;');
  try {
    const { res, body } = await get(`${p.origin}/`);
    assert.match(body, /<script src="\/__agent_live_view__\/overlay\.js"><\/script><\/head>/);
    assert.equal(Number(res.headers['content-length']), Buffer.byteLength(body));
    const api = JSON.parse((await get(`${p.origin}/api`)).body);
    assert.equal(api.host, new URL(origin).host, 'forwards the original server Host');
    assert.equal(api.enc, 'identity', 'requests uncompressed responses');
    const js = await get(`${p.origin}/__agent_live_view__/overlay.js`);
    assert.equal(js.body, 'window.__fa = 1;');
    assert.match(js.res.headers['content-type'], /javascript/);
  } finally { p.close(); target.close(); }
});

test('proxy: rewrites redirect addresses to the relay address', async () => {
  const target = await startTarget();
  const p = await createProxy(`http://127.0.0.1:${target.address().port}`, () => '');
  try {
    const { res } = await get(`${p.origin}/redirect`);
    assert.equal(res.headers.location, `${p.origin}/`);
  } finally { p.close(); target.close(); }
});

test('proxy: passes the HMR (WebSocket) connection through both ways', async () => {
  const target = await startTarget();
  const origin = `http://127.0.0.1:${target.address().port}`;
  const p = await createProxy(origin, () => '');
  try {
    const port = new URL(p.origin).port;
    const reply = await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.write(`GET /hmr?x=1 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
      });
      let buf = '';
      s.on('data', (d) => {
        buf += d;
        if (buf.includes('|') && !buf.includes('PING')) s.write('PING');
        if (buf.includes('PING')) { s.destroy(); resolve(buf); }
      });
    });
    assert.match(reply, /101 Switching Protocols/);
    assert.match(reply, new RegExp(`/hmr\\?x=1\\|${new URL(origin).host.replace('.', '\\.')}`));
    assert.match(reply, /PING$/);
  } finally { p.close(); target.close(); }
});

test('proxy: sends change notices to connected pages (SSE), and the latest state to a new connection', async () => {
  const target = await startTarget();
  const p = await createProxy(`http://127.0.0.1:${target.address().port}`, () => '');
  try {
    p.broadcast({ type: 'marks', marks: [{ n: 1 }], flash: [1] });
    const got = await new Promise((resolve) => {
      http.get(`${p.origin}/__agent_live_view__/events`, (res) => {
        assert.match(res.headers['content-type'], /text\/event-stream/);
        let buf = '';
        res.on('data', (c) => {
          buf += c;
          const events = buf.split('\n\n').filter((e) => e.startsWith('data: ')).map((e) => JSON.parse(e.slice(6)));
          if (events.length === 1) p.broadcast({ type: 'reset' });
          if (events.length === 2) { res.destroy(); resolve(events); }
        });
      });
    });
    assert.deepEqual(got[0], { type: 'marks', marks: [{ n: 1 }], flash: [], initial: true }, 'a new connection gets the current numbers only, with no flash, marked initial (saved as the "after" screen)');
    assert.deepEqual(got[1], { type: 'reset' });
  } finally { p.close(); target.close(); }
});

test('proxy: counts connected pages (viewers), and drops them when they disconnect', async () => {
  const target = await startTarget();
  const p = await createProxy(`http://127.0.0.1:${target.address().port}`, () => '');
  try {
    assert.equal(p.viewers, 0);
    const res = await new Promise((resolve) => http.get(`${p.origin}/__agent_live_view__/events`, (r) => r.once('data', () => resolve(r))));
    assert.equal(p.viewers, 1, 'an open page counts as a viewer');
    res.destroy();
    for (let i = 0; i < 50 && p.viewers; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(p.viewers, 0, 'a closed page is no longer counted');
  } finally { p.close(); target.close(); }
});

test('proxy: 페이지가 보낸 화면을 받고, 저장한 화면을 다시 보여 준다', async () => {
  const target = await startTarget();
  const got = [];
  const p = await createProxy(`http://127.0.0.1:${target.address().port}`, () => '', {
    onSnapshot: (s) => got.push(s),
    getScreen: (key) => (key === 'r1/after'
      ? { snap: { html: '<!DOCTYPE html><html><head><title>t</title></head><body>old</body></html>', path: '/app/?x=1', scrollY: 40 }, marks: [{ n: 1, label: '</script><b>' }] }
      : null),
  });
  const body = JSON.stringify({ kind: 'after', html: '<html></html>', path: '/' });
  const status = await new Promise((resolve, reject) => {
    const req = http.request(`${p.origin}/__agent_live_view__/snapshot`, { method: 'POST' }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end(body);
  });
  assert.equal(status, 204);
  assert.deepEqual(got, [{ kind: 'after', html: '<html></html>', path: '/' }]);

  const { res, body: page } = await get(`${p.origin}/__agent_live_view__/screen/r1/after`);
  assert.equal(res.statusCode, 200);
  assert.match(page, /<head><base href="\/app\/\?x=1"><script>window.__agentLiveViewStatic=/);
  assert.match(page, /"scrollY":40/);
  assert.doesNotMatch(page, /<\/script><b>/, '번호 글자 속 </script>가 스크립트를 끊지 않게');
  assert.match(page, /<script src="\/__agent_live_view__\/overlay\.js"><\/script>/);
  assert.equal((await get(`${p.origin}/__agent_live_view__/screen/zz/after`)).res.statusCode, 404);
  p.close(); target.close();
});
