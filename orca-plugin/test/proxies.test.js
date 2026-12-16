// 중계 서버 묶음: 개발 서버 주소마다 하나, 같은 프로젝트로 번호 보내기.
// Orca 첫 버전은 화면 저장(snapshot)과 저장 화면 보여 주기를 켜지 않는다: 아무 웹 페이지나 중계 주소로
// 화면을 보내 심어 둘 수 있기 때문이다(공유 proxy.js에 인증이 없음). 실제 중계 서버로 확인한다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createProxies } = require('../lib/proxies');
const { createProxy } = require('../shared/lib/proxy');

function devServer() {
  const s = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html><head></head><body>dev</body></html>'); });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r(s)));
}
function request(url, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: body ? { 'content-type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('개발 서버 주소마다 중계 서버 하나: 같은 주소는 같은 서버, HTML에 표시 스크립트를 끼운다', async () => {
  const dev = await devServer();
  const origin = `http://127.0.0.1:${dev.address().port}`;
  const px = createProxies({ createProxy, overlaySource: () => '/* overlay */' });
  try {
    const a = await px.ensure(origin, '/r');
    const b = await px.ensure(origin, '/r');
    assert.equal(a, b);
    const page = await request(`${a.origin}/`);
    assert.match(page.body, /<script src="\/__agent_live_view__\/overlay\.js"><\/script><\/head>/);
    assert.equal((await request(`${a.origin}/__agent_live_view__/overlay.js`)).body, '/* overlay */');
  } finally { px.closeAll(); dev.close(); }
});

test('화면 저장 요청은 받기만 하고 버리며, 저장 화면 주소는 404', async () => {
  const dev = await devServer();
  const origin = `http://127.0.0.1:${dev.address().port}`;
  const seen = [];
  const px = createProxies({ createProxy, overlaySource: () => '', onAnything: (x) => seen.push(x) });
  try {
    const p = await px.ensure(origin, '/r');
    const post = await request(`${p.origin}/__agent_live_view__/snapshot`, { method: 'POST', body: JSON.stringify({ kind: 'after', html: '<script>alert(1)</script>' }) });
    assert.equal(post.status, 204);
    const screen = await request(`${p.origin}/__agent_live_view__/screen/123-abc/after`);
    assert.equal(screen.status, 404);
    assert.doesNotMatch(screen.body, /alert/);
  } finally { px.closeAll(); dev.close(); }
});

test('broadcast는 그 프로젝트의 중계 서버에만 간다', async () => {
  const sent = [];
  const fake = async (origin) => ({ origin: `relay-of-${origin}`, viewers: 0, broadcast: (ev) => sent.push([origin, ev]), close() {} });
  const px = createProxies({ createProxy: fake, overlaySource: () => '' });
  await px.ensure('http://localhost:1', '/a');
  await px.ensure('http://localhost:2', '/b');
  px.broadcast('/b', { type: 'reset' });
  assert.deepEqual(sent, [['http://localhost:2', { type: 'reset' }]]);
});

test('createProxy에는 화면 저장·저장 화면 처리기를 넘기지 않는다', async () => {
  const args = [];
  const fake = async (...a) => { args.push(a); return { origin: 'x', viewers: 0, broadcast() {}, close() {} }; };
  const px = createProxies({ createProxy: fake, overlaySource: () => '' });
  await px.ensure('http://localhost:1', '/a');
  assert.equal(args[0].length, 2);
});
