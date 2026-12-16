// 중계 서버 묶음: 개발 서버 주소(origin)마다 하나를 띄우고, 프로젝트 단위로 번호를 보낸다.
// 화면 저장(POST snapshot)과 저장 화면 보여 주기(GET screen/…) 처리기는 넘기지 않는다.
// 공유 proxy.js는 그 요청을 인증하지 않아, 아무 웹 페이지나 중계 주소로 HTML을 보내 심어 두고 그 주소에서 실행되게 할 수 있다.
// Orca 첫 버전에는 그 화면을 쓰는 기능(요청 기록 화면)이 없으므로 끈다. 다시 켤 때는 중계 서버마다 비밀 값을 붙여 확인해야 한다.
'use strict';

/**
 * @param {{ createProxy: (origin: string, overlaySource: () => string) => Promise<{ origin: string, viewers: number, broadcast(ev: object): void, close(): void }>,
 *           overlaySource: () => string, log?: (s: string) => void }} deps
 */
function createProxies({ createProxy, overlaySource, log = () => {} }) {
  const byOrigin = new Map(); // 개발 서버 origin → { proxy, root }

  async function ensure(origin, root) {
    let p = byOrigin.get(origin);
    if (!p) {
      p = { proxy: await createProxy(origin, overlaySource), root };
      byOrigin.set(origin, p);
      log(`중계 주소: ${origin} → ${p.proxy.origin}`);
    }
    p.root = root;
    return p.proxy;
  }

  function broadcast(root, ev) {
    for (const p of byOrigin.values()) if (p.root === root) p.proxy.broadcast(ev);
  }

  function closeAll() {
    for (const p of byOrigin.values()) { try { p.proxy.close(); } catch { /* 이미 닫힘 */ } }
    byOrigin.clear();
  }

  return { ensure, broadcast, closeAll };
}

module.exports = { createProxies };
