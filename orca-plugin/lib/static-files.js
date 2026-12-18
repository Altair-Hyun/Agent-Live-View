// 개발 서버 없는 HTML 보기: 프로젝트 폴더를 내보내는 작은 파일 서버. 중계 서버(shared/lib/proxy.js)가 이 주소를
// 개발 서버처럼 앞에서 받아 번호 스크립트를 끼우므로, 웹 화면·번호는 개발 서버가 있을 때와 같은 길로 간다.
// - 이 컴퓨터(127.0.0.1)에서만 받고, Host가 자기 주소가 아니면 403(DNS 리바인딩으로 다른 사이트가 읽지 못하게)
// - GET·HEAD만. 폴더 목록은 없고 폴더는 index.html만
// - 실제 경로(링크를 따라간 뒤)가 프로젝트 폴더 안이어야 하고, 그 안에서 점으로 시작하는 이름(.env·.git·.ssh…)과
//   비밀 키 파일(id_rsa·*.pem·*.key…)은 내보내지 않는다
// - 고칠 때마다 다시 읽도록 캐시하지 않는다
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const HTML_RE = /\.html?$/i;
const SECRET_NAME = /^(id_rsa.*|id_ed25519.*|id_ecdsa.*|id_dsa.*|.*\.(pem|key|p12|pfx|keystore|jks))$/i;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.pdf': 'application/pdf',
};

/** 내보내도 되는 실제 경로인가: base 안이고, base 아래 이름 중 점으로 시작하거나 비밀 키 이름인 것이 없다 */
function allowed(base, real) {
  if (real !== base && !real.startsWith(base + path.sep)) return false;
  const parts = path.relative(base, real).split(path.sep).filter(Boolean);
  return !parts.some((p) => p.startsWith('.')) && !(parts.length && SECRET_NAME.test(parts[parts.length - 1]));
}

/** 요청 주소 → 내보낼 파일의 실제 경로(없거나 막히면 null) */
function resolveFile(base, url) {
  let parts;
  try { parts = decodeURIComponent(new URL(url, 'http://local').pathname).split('/').filter(Boolean); } catch { return null; }
  if (parts.some((p) => p.startsWith('.') || p.includes('\\') || p.includes('\0'))) return null; // ..·숨김 이름·Windows 구분자
  const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
  let file = real(path.join(base, ...parts));
  if (!file || !allowed(base, file)) return null;
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  if (st.isDirectory()) {
    file = real(path.join(file, 'index.html'));
    if (!file || !allowed(base, file)) return null;
    try { st = fs.statSync(file); } catch { return null; }
  }
  return st.isFile() ? file : null;
}

/** @returns {Promise<{ origin: string, close(): void }>} */
function createStaticServer(root) {
  const base = fs.realpathSync(root);
  const server = http.createServer((req, res) => {
    const end = (code, text) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(text); };
    const port = server.address().port;
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return end(403, 'Forbidden');
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(405, 'Method Not Allowed');
    const file = resolveFile(base, req.url);
    if (!file) return end(404, 'Not Found');
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      get origin() { return `http://127.0.0.1:${server.address().port}`; },
      close() { server.close(); server.closeAllConnections?.(); },
    }));
  });
}

/** 프로젝트(기준 폴더)마다 파일 서버 하나 */
function createStatics({ createServer = createStaticServer, log = () => {} } = {}) {
  const byRoot = new Map(); // 기준 폴더 → Promise<서버>

  function serverFor(root) {
    let p = byRoot.get(root);
    if (!p) {
      p = createServer(root);
      byRoot.set(root, p);
      p.then((s) => log(`파일 서버: ${root} → ${s.origin}`), (e) => { byRoot.delete(root); log(`파일 서버 실패: ${e.message}`); });
    }
    return p;
  }

  /** 그 파일을 여는 주소. 파일이 기준 폴더 밖이면 null */
  async function urlFor(root, file) {
    const rel = path.relative(root, file);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    const s = await serverFor(root);
    return `${s.origin}/${rel.split(path.sep).map(encodeURIComponent).join('/')}`;
  }

  /** 이미 띄운 파일 서버의 주소(없으면 null): 같은 프로젝트의 CSS·JS를 고치면 열린 화면을 다시 읽는 데 쓴다 */
  async function originOf(root) {
    const p = byRoot.get(root);
    if (!p) return null;
    try { return (await p).origin; } catch { return null; }
  }

  function closeAll() {
    for (const p of byRoot.values()) p.then((s) => s.close(), () => {});
    byRoot.clear();
  }

  return { urlFor, originOf, closeAll };
}

module.exports = { createStaticServer, createStatics, resolveFile, HTML_RE };
