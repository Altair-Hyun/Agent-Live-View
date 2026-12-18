// 브라우저 칸 여는 규칙: 연결된 화면이 있으면 그대로, 지난 중계 주소의 탭이 있으면 다시 쓰기, 없으면 오른쪽 분할로 새로.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBrowser } = require('../lib/browser');

function memStorage(init = {}) {
  const data = { ...init };
  return { data, get: async (k) => (k in data ? data[k] : null), set: async (k, v) => { data[k] = v; } };
}
function fakeCli({ tabs = [], create = true, gotoOk = true } = {}) {
  const calls = [];
  return {
    calls,
    tabList: async (root) => { calls.push(['tabList', root]); return tabs; },
    tabCreate: async (url, root) => { calls.push(['tabCreate', url, root]); return create; },
    goto: async (page, url) => { calls.push(['goto', page, url]); return gotoOk; },
    openPanel: async () => true,
  };
}
const proxy = (origin = 'http://127.0.0.1:60001', viewers = 0) => ({ origin, viewers });

test('원격 주소나 http(s)가 아닌 주소면 none, CLI 호출 없음', async () => {
  const cli = fakeCli();
  const b = createBrowser({ cli, storage: memStorage() });
  for (const devUrl of ['https://example.com/', 'file:///x/index.html', 'not a url']) {
    assert.deepEqual(await b.ensure({ root: '/r', devUrl, proxy: proxy() }), { action: 'none', url: null });
  }
  assert.equal(cli.calls.length, 0);
});

test('연결된 화면이 있으면 none, CLI 호출 없음', async () => {
  const cli = fakeCli();
  const b = createBrowser({ cli, storage: memStorage() });
  assert.deepEqual(await b.ensure({ root: '/r', devUrl: 'http://localhost:5173/', proxy: proxy(undefined, 1) }), { action: 'none', url: null });
  assert.equal(cli.calls.length, 0);
});

test('없으면 오른쪽 분할로 created: 개발 서버의 경로·쿼리를 중계 주소에 붙이고, 중계 origin을 기억한다', async () => {
  const cli = fakeCli();
  const storage = memStorage();
  const b = createBrowser({ cli, storage });
  const r = await b.ensure({ root: '/r', devUrl: 'http://localhost:5173/app?x=1', proxy: proxy() });
  assert.deepEqual(r, { action: 'created', url: 'http://127.0.0.1:60001/app?x=1' });
  assert.deepEqual(cli.calls, [['tabList', '/r'], ['tabCreate', 'http://127.0.0.1:60001/app?x=1', '/r']]);
  assert.deepEqual(storage.data.relayOrigins, ['http://127.0.0.1:60001']);
});

test('지난번 중계 주소의 탭이 있으면 goto로 reused, 새로 만들지 않는다(워커가 다시 켜져 포트가 바뀐 경우)', async () => {
  const cli = fakeCli({ tabs: [{ page: 'pX', url: 'https://example.com/' }, { page: 'p1', url: 'http://127.0.0.1:59999/app' }] });
  const b = createBrowser({ cli, storage: memStorage({ relayOrigins: ['http://127.0.0.1:59999'] }) });
  const r = await b.ensure({ root: '/r', devUrl: 'http://127.0.0.1:5173/app', proxy: proxy() });
  assert.deepEqual(r, { action: 'reused', url: 'http://127.0.0.1:60001/app' });
  assert.deepEqual(cli.calls.slice(1), [['goto', 'p1', 'http://127.0.0.1:60001/app']]);
});

test('cli가 없으면 fallback과 주소(패널이 복사 안내를 띄운다)', async () => {
  const b = createBrowser({ cli: null, storage: memStorage() });
  assert.deepEqual(await b.ensure({ root: '/r', devUrl: 'http://[::1]:3000/', proxy: proxy() }), { action: 'fallback', url: 'http://127.0.0.1:60001/' });
});

test('tabCreate나 goto가 실패하면 fallback', async () => {
  const b1 = createBrowser({ cli: fakeCli({ create: false }), storage: memStorage() });
  assert.equal((await b1.ensure({ root: '/r', devUrl: 'http://localhost:1/', proxy: proxy() })).action, 'fallback');
  const b2 = createBrowser({ cli: fakeCli({ tabs: [{ page: 'p', url: 'http://127.0.0.1:60001/' }], gotoOk: false }), storage: memStorage() });
  assert.equal((await b2.ensure({ root: '/r', devUrl: 'http://localhost:1/', proxy: proxy() })).action, 'fallback');
});

test('기억은 최대 20개, 새것이 앞, 겹치지 않는다', async () => {
  const old = Array.from({ length: 20 }, (_, i) => `http://127.0.0.1:${50000 + i}`);
  const storage = memStorage({ relayOrigins: old });
  const b = createBrowser({ cli: fakeCli(), storage });
  await b.ensure({ root: '/r', devUrl: 'http://localhost:1/', proxy: proxy('http://127.0.0.1:50005') });
  assert.equal(storage.data.relayOrigins.length, 20);
  assert.equal(storage.data.relayOrigins[0], 'http://127.0.0.1:50005');
  assert.equal(storage.data.relayOrigins.filter((o) => o === 'http://127.0.0.1:50005').length, 1);
  await b.ensure({ root: '/r', devUrl: 'http://localhost:1/', proxy: proxy('http://127.0.0.1:61000') });
  assert.equal(storage.data.relayOrigins.length, 20);
  assert.equal(storage.data.relayOrigins[0], 'http://127.0.0.1:61000');
});

test('개발 서버 경로가 //로 시작해도(//evil.example/x) 중계 주소 밖으로 나가지 않는다', async () => {
  const cli = fakeCli();
  const b = createBrowser({ cli, storage: memStorage() });
  const r = await b.ensure({ root: '/r', devUrl: 'http://localhost:5173//evil.example/x?y=1', proxy: proxy() });
  assert.equal(r.action, 'created');
  assert.equal(new URL(r.url).origin, 'http://127.0.0.1:60001');
  assert.equal(r.url, 'http://127.0.0.1:60001//evil.example/x?y=1');
  assert.equal(new URL(cli.calls[1][1]).origin, 'http://127.0.0.1:60001');
});

test('reload: 파일 서버 화면은 이미 보고 있어도(viewers>0) 그 탭을 새 파일 주소로 다시 연다', async () => {
  const cli = fakeCli({ tabs: [{ page: 'p1', url: 'http://127.0.0.1:60001/a.html' }] });
  const b = createBrowser({ cli, storage: memStorage({ relayOrigins: ['http://127.0.0.1:60001'] }) });
  const r = await b.ensure({ root: '/r', devUrl: 'http://127.0.0.1:61000/docs/b.html', proxy: proxy(undefined, 1), reload: true });
  assert.deepEqual(r, { action: 'reused', url: 'http://127.0.0.1:60001/docs/b.html' });
  assert.deepEqual(cli.calls, [['tabList', '/r'], ['goto', 'p1', 'http://127.0.0.1:60001/docs/b.html']]);
});

test('reload(): 같은 중계 주소의 탭을 지금 주소 그대로 다시 읽고, 없거나 CLI가 없으면 false', async () => {
  const cli = fakeCli({ tabs: [{ page: 'pX', url: 'https://example.com/' }, { page: 'p1', url: 'http://127.0.0.1:60001/a.html?x=1' }] });
  const b = createBrowser({ cli, storage: memStorage() });
  assert.equal(await b.reload({ root: '/r', proxy: proxy() }), true);
  assert.deepEqual(cli.calls, [['tabList', '/r'], ['goto', 'p1', 'http://127.0.0.1:60001/a.html?x=1']]);
  assert.equal(await b.reload({ root: '/r', proxy: proxy('http://127.0.0.1:60002') }), false);
  assert.equal(await createBrowser({ cli: null, storage: memStorage() }).reload({ root: '/r', proxy: proxy() }), false);
});
