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

/** Host·Origin 헤더를 직접 정해 보내는 요청 */
const send = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request(url, { method, headers }, (res) => {
    let b = '';
    res.on('data', (c) => { b += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: b }));
  });
  req.on('error', reject);
  req.end(body);
});

/** 날것의 WebSocket 연결 요청을 보내고, 서버가 끊을 때까지 받은 답 */
const rawUpgrade = (port, headers) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1', () => {
    s.write(`GET /hmr HTTP/1.1\r\n${headers.map((h) => `${h}\r\n`).join('')}Upgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
  });
  let buf = '';
  s.on('data', (d) => { buf += d; if (buf.includes('|')) s.destroy(); });
  s.on('close', () => resolve(buf));
  s.on('error', () => resolve(buf));
});

test('proxy: 다른 Host로 온 요청(DNS 리바인딩)은 403이고 개발 서버로 넘기지 않는다', async () => {
  const target = await startTarget();
  const p = await createProxy(`http://127.0.0.1:${target.address().port}`, () => 'overlay');
  try {
    const port = new URL(p.origin).port;
    for (const url of [`${p.origin}/api`, `${p.origin}/`, `${p.origin}/__agent_live_view__/overlay.js`, `${p.origin}/__agent_live_view__/events`]) {
      const r = await send(url, { headers: { host: `evil.example:${port}` } });
      assert.equal(r.status, 403, url);
      assert.doesNotMatch(r.body, /host|overlay|<html/);
    }
    assert.equal((await send(`${p.origin}/api`, { headers: { host: `localhost:${port}` } })).status, 200);
    assert.equal((await send(`${p.origin}/api`)).status, 200); // 127.0.0.1:<포트>
  } finally { p.close(); target.close(); }
});

test('proxy: 다른 사이트(Origin)에서 온 요청은 403, 중계 주소 자신의 Origin은 통과', async () => {
  const target = await startTarget();
  const got = [];
  const p = await createProxy(`http://127.0.0.1:${target.address().port}`, () => '', { onSnapshot: (s) => got.push(s) });
  try {
    const port = new URL(p.origin).port;
    const snap = JSON.stringify({ kind: 'after', html: '<script>x</script>' });
    assert.equal((await send(`${p.origin}/__agent_live_view__/snapshot`, { method: 'POST', headers: { origin: 'https://evil.example' }, body: snap })).status, 403);
    assert.equal((await send(`${p.origin}/api`, { headers: { origin: 'null' } })).status, 403);
    assert.deepEqual(got, [], '다른 사이트가 보낸 화면은 받지 않는다');
    assert.equal((await send(`${p.origin}/api`, { headers: { origin: p.origin } })).status, 200);
    assert.equal((await send(`${p.origin}/api`, { headers: { origin: `http://localhost:${port}` } })).status, 200);
    assert.equal((await send(`${p.origin}/__agent_live_view__/snapshot`, { method: 'POST', headers: { origin: p.origin }, body: snap })).status, 204);
    assert.equal(got.length, 1);
  } finally { p.close(); target.close(); }
});

test('proxy: 다른 Host나 Origin의 WebSocket 연결은 거절하고 개발 서버로 잇지 않는다', async () => {
  const target = await startTarget();
  const p = await createProxy(`http://127.0.0.1:${target.address().port}`, () => '');
  try {
    const port = new URL(p.origin).port;
    for (const headers of [[`Host: evil.example:${port}`], [`Host: 127.0.0.1:${port}`, 'Origin: https://evil.example']]) {
      const reply = await rawUpgrade(port, headers);
      assert.match(reply, /^HTTP\/1\.1 403/, headers.join(' '));
      assert.doesNotMatch(reply, /101 Switching Protocols/);
    }
    assert.match(await rawUpgrade(port, [`Host: 127.0.0.1:${port}`, `Origin: ${p.origin}`]), /101 Switching Protocols/);
  } finally { p.close(); target.close(); }
});

test('relayUrl puts the dev page path and query on the relay address', () => {
  const { relayUrl } = require('../lib/proxy');
  assert.equal(relayUrl('http://localhost:3000/a/b?c=1', 'http://127.0.0.1:5555'), 'http://127.0.0.1:5555/a/b?c=1');
});

test('relayUrl keeps a path that starts with // on the relay address', () => {
  const { relayUrl } = require('../lib/proxy');
  const url = relayUrl('http://localhost:3000//evil.example/x?y=1', 'http://127.0.0.1:5555');
  assert.equal(new URL(url).origin, 'http://127.0.0.1:5555');
  assert.equal(url, 'http://127.0.0.1:5555//evil.example/x?y=1');
});
