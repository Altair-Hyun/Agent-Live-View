// 웹 화면(브라우저 칸) 여는 규칙 — VS Code 버전의 ensureBrowser와 같은 생각:
//  1) 로컬 http(s) 개발 서버만  2) 중계 서버에 연결된 화면이 있으면 아무것도 안 함(HMR이 갱신)
//  3) 지난 중계 주소(워커가 다시 켜지면 포트가 바뀜)를 연 탭이 있으면 새 주소로 goto  4) 없으면 오른쪽 분할로 새로
//  5) CLI가 없거나 실패하면 fallback: 패널이 주소 복사 안내를 띄운다
'use strict';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const KEY = 'relayOrigins';
const MAX = 20;

/**
 * @param {{ cli: object|null, storage: { get(key): Promise<any>, set(key, value): Promise<void> }, log?: (s: string) => void }} deps
 */
function createBrowser({ cli, storage, log = () => {} }) {
  async function remember(origin) {
    let list = [];
    try { list = (await storage.get(KEY)) || []; } catch { /* 처음 */ }
    const next = [origin, ...list.filter((o) => o !== origin)].slice(0, MAX);
    try { await storage.set(KEY, next); } catch (e) { log(`중계 주소 기억 실패: ${e.message}`); }
    return next;
  }

  const originOf = (u) => { try { return new URL(u).origin; } catch { return null; } };

  /** @returns {Promise<{ action: 'none'|'reused'|'created'|'fallback', url: string|null }>} */
  async function ensure({ root, devUrl, proxy }) {
    const none = { action: 'none', url: null };
    let d;
    try { d = new URL(devUrl); } catch { return none; }
    if (!/^https?:$/.test(d.protocol) || !LOCAL_HOSTS.has(d.hostname)) return none;
    if (proxy.viewers > 0) return none;
    // 중계 주소에 경로·쿼리만 바꿔 끼운다. new URL(경로, origin)은 '//evil.example/x' 같은 경로를 다른 호스트로 읽는다
    const u = new URL(proxy.origin);
    u.pathname = d.pathname;
    u.search = d.search;
    if (u.origin !== new URL(proxy.origin).origin) return none;
    const url = u.href;
    const known = await remember(proxy.origin);
    if (!cli) return { action: 'fallback', url };
    const hit = (await cli.tabList(root)).find((t) => known.includes(originOf(t.url)));
    if (hit) return { action: (await cli.goto(hit.page, url)) ? 'reused' : 'fallback', url };
    return { action: (await cli.tabCreate(url, root)) ? 'created' : 'fallback', url };
  }

  return { ensure };
}

module.exports = { createBrowser, LOCAL_HOSTS };
