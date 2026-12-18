'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createStaticServer, createStatics, resolveFile, broadFolder } = require('../lib/static-files');

function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-static-')));
  const put = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  put('index.html', '<h1>home</h1>');
  put('docs/한글 페이지.html', '<p>hi</p>');
  put('site/index.html', '<p>site</p>');
  put('style.css', 'body{}');
  put('.env', 'SECRET=1');
  put('.git/config', '[core]');
  put('keys/id_rsa', 'KEY');
  put('certs/server.pem', 'PEM');
  put('data/app.sqlite', 'DB');
  put('config/credentials.json', '{}');
  put('config/secrets.yaml', 'k: v');
  put('notes.docx', 'DOC');
  return { root, put };
}

/** Host를 직접 정해 요청한다(DNS 리바인딩 흉내) */
function get(origin, p, { host, method = 'GET' } = {}) {
  const u = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: p, method, headers: host ? { host } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], cache: res.headers['cache-control'], body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('파일 서버: HTML·CSS를 형식에 맞게, 캐시 없이 내보내고 폴더는 index.html', async (t) => {
  const { root } = project();
  const s = await createStaticServer(root);
  t.after(() => s.close());
  const home = await get(s.origin, '/index.html');
  assert.deepEqual([home.status, home.type, home.cache, home.body], [200, 'text/html; charset=utf-8', 'no-store', '<h1>home</h1>']);
  assert.equal((await get(s.origin, '/style.css')).type, 'text/css; charset=utf-8');
  assert.equal((await get(s.origin, '/site/')).body, '<p>site</p>');
  assert.equal((await get(s.origin, '/')).body, '<h1>home</h1>');
  assert.equal((await get(s.origin, `/docs/${encodeURIComponent('한글 페이지.html')}`)).body, '<p>hi</p>');
});

test('파일 서버: 숨김 파일·비밀 파일·웹 형식이 아닌 파일·폴더 밖(인코딩한 .. 포함)은 404', async (t) => {
  const { root } = project();
  const s = await createStaticServer(root);
  t.after(() => s.close());
  for (const p of ['/.env', '/.git/config', '/keys/id_rsa', '/certs/server.pem', '/data/app.sqlite', '/config/credentials.json', '/config/secrets.yaml', '/notes.docx', '/../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/docs/..%2F.env', '/nope.html', '/keys/']) {
    assert.equal((await get(s.origin, p)).status, 404, p);
  }
});

test('파일 서버: 다른 Host(DNS 리바인딩)는 403, GET·HEAD 말고는 405', async (t) => {
  const { root } = project();
  const s = await createStaticServer(root);
  t.after(() => s.close());
  const port = new URL(s.origin).port;
  assert.equal((await get(s.origin, '/index.html', { host: `evil.example:${port}` })).status, 403);
  assert.equal((await get(s.origin, '/index.html', { host: `localhost:${port}` })).status, 200);
  assert.equal((await get(s.origin, '/index.html', { method: 'POST' })).status, 405);
  const head = await get(s.origin, '/index.html', { method: 'HEAD' });
  assert.deepEqual([head.status, head.body], [200, '']);
});

test('파일 서버: 프로젝트 밖이나 숨김 파일을 가리키는 링크는 따라가지 않는다', { skip: process.platform === 'win32' }, () => {
  const { root } = project();
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-out-')));
  fs.writeFileSync(path.join(outside, 'secret.html'), 'x');
  fs.symlinkSync(path.join(outside, 'secret.html'), path.join(root, 'out.html'));
  fs.symlinkSync(path.join(root, '.env'), path.join(root, 'env.html'));
  fs.symlinkSync(path.join(root, 'docs'), path.join(root, 'docs-link'));
  assert.equal(resolveFile(root, '/out.html'), null);
  assert.equal(resolveFile(root, '/env.html'), null);
  assert.equal(resolveFile(root, `/docs-link/${encodeURIComponent('한글 페이지.html')}`), path.join(root, 'docs', '한글 페이지.html'));
});

test('urlFor: 프로젝트마다 서버 하나, 경로는 인코딩, 프로젝트 밖 파일은 null', async (t) => {
  const { root } = project();
  const statics = createStatics();
  t.after(() => statics.closeAll());
  assert.equal(await statics.originOf(root), null);
  const a = await statics.urlFor(root, path.join(root, 'docs', '한글 페이지.html'));
  const b = await statics.urlFor(root, path.join(root, 'index.html'));
  assert.equal(new URL(a).origin, new URL(b).origin);
  assert.equal(new URL(a).pathname, `/docs/${encodeURIComponent('한글 페이지.html')}`);
  assert.equal(await statics.originOf(root), new URL(a).origin);
  assert.equal(await statics.urlFor(root, path.join(path.dirname(root), 'other.html')), null);
  assert.equal((await get(new URL(a).origin, new URL(a).pathname)).body, '<p>hi</p>');
});

test('넓은 폴더: 뿌리·홈과 그 위·임시 폴더 자체·홈 바로 아래 Downloads 같은 곳', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-home-')));
  for (const d of ['Downloads', 'Desktop', 'projects/site']) fs.mkdirSync(path.join(home, d), { recursive: true });
  const tmp = [os.tmpdir()];
  const broad = (d) => broadFolder(d, { home, tmp });
  assert.equal(broad(path.parse(home).root), true);
  assert.equal(broad(home), true);
  assert.equal(broad(path.dirname(home)), true);
  assert.equal(broad(os.tmpdir()), true);
  assert.equal(broad(path.join(home, 'Downloads')), true);
  assert.equal(broad(path.join(home, 'Desktop')), true);
  assert.equal(broad(path.join(home, 'projects')), false);
  assert.equal(broad(path.join(home, 'projects', 'site')), false);
});

test('넓은 폴더의 파일 서버는 고친 HTML만 내보낸다(옆 파일·CSS는 404)', async (t) => {
  const { root } = project();
  const statics = createStatics({ isBroad: () => true });
  t.after(() => statics.closeAll());
  const a = new URL(await statics.urlFor(root, path.join(root, 'index.html')));
  assert.equal((await get(a.origin, '/index.html')).status, 200);
  assert.equal((await get(a.origin, '/style.css')).status, 404);
  assert.equal((await get(a.origin, '/site/')).status, 404);
  const b = new URL(await statics.urlFor(root, path.join(root, 'site', 'index.html')));
  assert.equal(b.origin, a.origin);
  assert.equal((await get(a.origin, '/site/index.html')).body, '<p>site</p>');
});
