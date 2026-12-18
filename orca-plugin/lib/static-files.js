// 개발 서버 없는 HTML 보기: 프로젝트 폴더를 내보내는 작은 파일 서버. 중계 서버(shared/lib/proxy.js)가 이 주소를
// 개발 서버처럼 앞에서 받아 번호 스크립트를 끼우므로, 웹 화면·번호는 개발 서버가 있을 때와 같은 길로 간다.
// - 이 컴퓨터(127.0.0.1)에서만 받고, Host가 자기 주소가 아니면 403(DNS 리바인딩으로 다른 사이트가 읽지 못하게)
// - GET·HEAD만. 폴더 목록은 없고 폴더는 index.html만
// - 실제 경로(링크를 따라간 뒤)가 프로젝트 폴더 안이어야 하고, 그 안에서 점으로 시작하는 이름(.env·.git·.ssh…)과
//   비밀 파일(id_rsa·*.pem·*.key·credentials.json…)은 내보내지 않는다. 웹에서 쓰는 형식(TYPES)만 내보낸다
// - 홈·그 위·파일 시스템 뿌리·임시 폴더 자체·홈 바로 아래의 Downloads 같은 넓은 폴더면 고친 HTML 파일만 내보낸다
//   (같은 주소의 페이지 스크립트가 옆 파일을 읽을 수 있으므로, 넓은 폴더를 통째로 열지 않는다)
// - 고칠 때마다 다시 읽도록 캐시하지 않는다
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const HTML_RE = /\.html?$/i;
const SECRET_NAME = /^(id_rsa.*|id_ed25519.*|id_ecdsa.*|id_dsa.*|.*\.(pem|key|p12|pfx|keystore|jks)|credentials(\..*)?|secrets?\.(json|ya?ml|toml|env|txt)|service[-_]?account.*\.json)$/i;
const HOME_BROAD = /^(desktop|documents|downloads|library|movies|music|pictures|public|onedrive.*|icloud.*|dropbox|google drive)$/i;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.gltf': 'model/gltf+json', '.glb': 'model/gltf-binary',
};
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** 통째로 내보내기엔 넓은 폴더인가: 파일 시스템 뿌리, 홈과 그 위, 임시 폴더 자체, 홈 바로 아래의 Downloads·Documents 같은 곳 */
function broadFolder(dir, { home = os.homedir(), tmp = [os.tmpdir(), '/tmp', '/var/tmp'] } = {}) {
  const base = realOr(dir);
  if (path.parse(base).root === base) return true;
  const h = home ? realOr(home) : null;
  if (h && (base === h || h.startsWith(base + path.sep))) return true;
  if (tmp.some((t) => realOr(t) === base)) return true;
  return !!h && path.dirname(base) === h && HOME_BROAD.test(path.basename(base));
}

/** 내보내도 되는 실제 경로인가: base 안이고, base 아래 이름 중 점으로 시작하거나 비밀 키 이름인 것이 없다 */
function allowed(base, real) {
  if (real !== base && !real.startsWith(base + path.sep)) return false;
  const parts = path.relative(base, real).split(path.sep).filter(Boolean);
  return !parts.some((p) => p.startsWith('.')) && !(parts.length && SECRET_NAME.test(parts[parts.length - 1]));
}
const servable = (file) => Object.prototype.hasOwnProperty.call(TYPES, path.extname(file).toLowerCase());

/** 요청 주소 → 내보낼 파일의 실제 경로(없거나 막히면 null). only: 이 파일들만(넓은 폴더) */
function resolveFile(base, url, only = null) {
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
  if (!st.isFile() || !servable(file)) return null;
  return only && !only.has(file) ? null : file;
}

/** @param {{ only?: Set<string>|null }} [opts] only: 내보낼 파일(실제 경로)만. 넓은 폴더에서 쓴다
 *  @returns {Promise<{ origin: string, close(): void }>} */
function createStaticServer(root, { only = null } = {}) {
  const base = fs.realpathSync(root);
  const server = http.createServer((req, res) => {
    const end = (code, text) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(text); };
    const port = server.address().port;
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return end(403, 'Forbidden');
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(405, 'Method Not Allowed');
    const file = resolveFile(base, req.url, only);
    if (!file) return end(404, 'Not Found');
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()],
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
function createStatics({ createServer = createStaticServer, isBroad = broadFolder, log = () => {} } = {}) {
  const byRoot = new Map(); // 기준 폴더 → { p: Promise<서버>, only: Set|null }

  function serverFor(root) {
    let e = byRoot.get(root);
    if (!e) {
      const only = isBroad(root) ? new Set() : null;
      e = { p: createServer(root, { only }), only };
      byRoot.set(root, e);
      e.p.then((s) => log(`파일 서버${only ? '(고친 HTML만)' : ''}: ${root} → ${s.origin}`), (err) => { byRoot.delete(root); log(`파일 서버 실패: ${err.message}`); });
    }
    return e;
  }

  /** 그 파일을 여는 주소. 파일이 기준 폴더 밖이면 null */
  async function urlFor(root, file) {
    const rel = path.relative(root, file);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    const e = serverFor(root);
    if (e.only) e.only.add(realOr(file));
    const s = await e.p;
    return `${s.origin}/${rel.split(path.sep).map(encodeURIComponent).join('/')}`;
  }

  /** 이미 띄운 파일 서버의 주소(없으면 null): 같은 프로젝트의 CSS·JS를 고치면 열린 화면을 다시 읽는 데 쓴다 */
  async function originOf(root) {
    const e = byRoot.get(root);
    if (!e) return null;
    try { return (await e.p).origin; } catch { return null; }
  }

  function closeAll() {
    for (const e of byRoot.values()) e.p.then((s) => s.close(), () => {});
    byRoot.clear();
  }

  return { urlFor, originOf, closeAll };
}

module.exports = { createStaticServer, createStatics, resolveFile, broadFolder, HTML_RE };
