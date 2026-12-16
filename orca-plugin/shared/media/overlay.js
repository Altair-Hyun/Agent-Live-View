// Agent Live View display script: runs only in pages opened through the relay address.
// Changed places get a green box (fades after 6s) and a number badge (stays until the next request),
// and the bottom-right panel lists "Changed this time". Drawn in a Shadow DOM so the page's styles are untouched.
(() => {
  if (window.__agentLiveView) return;
  window.__agentLiveView = true;

  const FLASH_MS = 6000, FADE_MS = 1500, RETRY_MS = 2500;
  const host = document.createElement('agent-live-view-overlay');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
<style>
  :host { all: initial; }
  .layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; }
  .box { position: fixed; box-sizing: border-box; border-radius: 6px; outline: 2px solid transparent;
         outline-offset: 2px; background: transparent; transition: outline-color ${FADE_MS}ms ease, background-color ${FADE_MS}ms ease; }
  .box.flash { outline-color: rgba(46, 204, 113, 0.95); background: rgba(46, 204, 113, 0.12); transition: none; }
  .badge { position: fixed; min-width: 20px; height: 20px; padding: 0 5px; box-sizing: border-box; border-radius: 10px;
           color: #fff; font: 600 11.5px/20px -apple-system, system-ui, sans-serif; text-align: center;
           box-shadow: 0 1px 3px rgba(0,0,0,.3); border: 1.5px solid #fff; }
  .tag { position: fixed; color: #fff; font: 600 10.5px/16px -apple-system, system-ui, sans-serif; padding: 0 6px;
         border-radius: 4px 4px 4px 0; white-space: nowrap; opacity: 1; transition: opacity ${FADE_MS}ms ease; }
  .tag.gone { opacity: 0; }
  .panel { position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; pointer-events: auto; max-width: 320px;
           background: #fff; color: #1f1f1f; border: 1px solid rgba(0,0,0,.12); border-radius: 10px;
           box-shadow: 0 6px 20px rgba(0,0,0,.15); font: 12.5px/1.45 -apple-system, system-ui, sans-serif; overflow: hidden; }
  .head { display: flex; align-items: center; gap: 8px; padding: 7px 10px; cursor: pointer; user-select: none; font-weight: 600; }
  .head .dot { width: 7px; height: 7px; border-radius: 50%; background: #2ecc71; }
  .head .chev { margin-left: auto; color: #888; font-weight: 400; }
  .rows { border-top: 1px solid rgba(0,0,0,.08); max-height: 40vh; overflow: auto; }
  .panel.folded .rows { display: none; }
  .row { display: flex; gap: 8px; align-items: flex-start; padding: 6px 10px; cursor: pointer; }
  .row:hover { background: rgba(0,0,0,.04); }
  .row .num { flex: none; min-width: 18px; height: 18px; border-radius: 9px; color: #fff; text-align: center; font: 600 11px/18px -apple-system, system-ui, sans-serif; }
  .row .txt { min-width: 0; }
  .row .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row .where { color: #777; font-size: 11px; }
  .row.none .label::after { content: ' (no on-screen element)'; color: #999; font-size: 11px; }
  @media (prefers-color-scheme: dark) {
    .panel { background: #252526; color: #e6e6e6; border-color: rgba(255,255,255,.12); }
    .row:hover { background: rgba(255,255,255,.06); } .row .where { color: #9a9a9a; }
    .rows { border-top-color: rgba(255,255,255,.08); }
  }
</style>
<div class="layer"></div>
<div class="panel" hidden><div class="head"><span class="dot"></span><span class="title"></span><span class="chev">▾</span></div><div class="rows"></div></div>`;
  const layer = root.querySelector('.layer');
  const panel = root.querySelector('.panel');
  const rowsEl = root.querySelector('.rows');
  root.querySelector('.head').addEventListener('click', () => panel.classList.toggle('folded'));

  /** @type {Map<number, {mark: object, els: Element[], nodes: HTMLElement[], flashUntil: number, triedUntil: number}>} */
  const state = new Map();

  const norm = (s) => s.replace(/\s+/g, ' ').trim();

  function findElements(mark) {
    // Try texts from the most specific (whole changed line) down; use the first one that matches. Prefer exact matches.
    for (const t of mark.texts || []) {
      const want = norm(t);
      const exact = [], partial = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement;
        if (!el || host.contains(el) || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName)) continue;
        const v = norm(n.nodeValue);
        if (v === want) exact.push(el); else if (v.includes(want)) partial.push(el);
      }
      const found = exact.length ? exact : partial;
      if (found.length) return outermost(found);
    }
    const found = [];
    for (const s of mark.selectors || []) {
      try { document.querySelectorAll(s).forEach((el) => found.push(el)); } catch { /* not a valid CSS selector in the browser */ }
    }
    return outermost(found);
  }

  function outermost(list) {
    const u = [...new Set(list)];
    return u.filter((el) => !u.some((o) => o !== el && o.contains(el)));
  }

  function nodesFor(entry) {
    for (const n of entry.nodes) n.remove();
    entry.nodes = [];
    const { mark } = entry;
    entry.els.forEach((el, i) => {
      const box = document.createElement('div'); box.className = 'box';
      const badge = document.createElement('div'); badge.className = 'badge';
      badge.style.background = mark.color; badge.textContent = String(mark.n);
      const parts = [box, badge];
      if (i === 0) {
        const tag = document.createElement('div'); tag.className = 'tag';
        tag.style.background = mark.color; tag.textContent = mark.agent || '';
        parts.push(tag);
      }
      for (const p of parts) layer.appendChild(p);
      entry.nodes.push(...parts);
    });
  }

  function place() {
    const now = Date.now();
    const stacked = new Map(); // When several numbers share an element, line the badges up side by side
    const sorted = [...state.values()].sort((a, b) => a.mark.n - b.mark.n);
    for (const entry of sorted) {
      const flashing = now < entry.flashUntil;
      let k = 0;
      for (const el of entry.els) {
        const box = entry.nodes[k++], badge = entry.nodes[k++];
        const tag = entry.els.indexOf(el) === 0 ? entry.nodes[k++] : null;
        const r = el.getBoundingClientRect();
        const visible = el.isConnected && r.width + r.height > 0;
        for (const n of [box, badge, tag]) if (n) n.style.display = visible ? '' : 'none';
        if (!visible) continue;
        Object.assign(box.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` });
        box.classList.toggle('flash', flashing);
        const slot = stacked.get(el) || 0;
        stacked.set(el, slot + 1);
        const bx = Math.max(2, r.left - 13) + slot * 23, by = Math.max(2, r.top - 13);
        Object.assign(badge.style, { left: `${bx}px`, top: `${by}px` });
        if (tag) {
          Object.assign(tag.style, { left: `${bx + 24}px`, top: `${Math.max(2, r.top - 21)}px` });
          tag.classList.toggle('gone', !flashing);
        }
      }
    }
  }

  function refind(entry) {
    const els = findElements(entry.mark);
    const same = els.length === entry.els.length && els.every((e, i) => e === entry.els[i]);
    if (!same) { entry.els = els; nodesFor(entry); }
  }

  function renderPanel() {
    const list = [...state.values()].sort((a, b) => a.mark.n - b.mark.n);
    panel.hidden = !list.length;
    root.querySelector('.title').textContent = `Changed this time (${list.length})`;
    rowsEl.textContent = '';
    for (const entry of list) {
      const { mark } = entry;
      const row = document.createElement('div'); row.className = 'row';
      if (!entry.els.length && Date.now() > entry.triedUntil) row.classList.add('none');
      const num = document.createElement('div'); num.className = 'num'; num.style.background = mark.color; num.textContent = String(mark.n);
      const txt = document.createElement('div'); txt.className = 'txt';
      const label = document.createElement('div'); label.className = 'label'; label.textContent = mark.label;
      const where = document.createElement('div'); where.className = 'where';
      where.textContent = `${mark.where} · ${mark.agent || ''}`;
      txt.append(label, where);
      row.append(num, txt);
      row.addEventListener('click', () => flash([mark.n], true));
      rowsEl.appendChild(row);
    }
  }

  function flash(numbers, scroll) {
    const until = Date.now() + FLASH_MS - FADE_MS;
    let first = null;
    for (const n of numbers) {
      const e = state.get(n);
      if (!e) continue;
      e.flashUntil = until;
      if (!first && e.els[0]) first = e.els[0];
    }
    if (scroll && first) {
      const r = first.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  function apply(ev) {
    if (ev.type === 'reset') {
      for (const e of state.values()) for (const n of e.nodes) n.remove();
      state.clear();
      renderPanel();
      return;
    }
    if (ev.type !== 'marks') return;
    const keep = new Set(ev.marks.map((m) => m.n));
    for (const [n, e] of state) if (!keep.has(n)) { for (const x of e.nodes) x.remove(); state.delete(n); }
    for (const mark of ev.marks) {
      let e = state.get(mark.n);
      if (!e) { e = { mark, els: [], nodes: [], flashUntil: 0, triedUntil: Date.now() + RETRY_MS }; state.set(mark.n, e); }
      e.mark = mark;
      refind(e);
    }
    if (ev.flash && ev.flash.length) {
      for (const n of ev.flash) { const e = state.get(n); if (e) e.triedUntil = Date.now() + RETRY_MS; }
      flash(ev.flash, true);
      pendingScroll = ev.flash;
    }
    // 이번 수정(또는 수정 뒤 처음 연결한 화면)의 번호 요소를 찾으면 "후" 화면으로 저장한다
    if (!window.__agentLiveViewStatic && ev.marks.length && ((ev.flash && ev.flash.length) || ev.initial)) {
      pendingCapture = ev.initial ? ev.marks.map((m) => m.n) : ev.flash;
    }
    renderPanel();
  }

  // Right after a screen refresh (HMR), the element may not be updated yet: retry for up to 2.5s, and also on DOM changes
  let pendingScroll = null;
  let pendingCapture = null;
  let mutTimer = 0;
  new MutationObserver((muts) => {
    if (muts.every((m) => host.contains(m.target))) return;
    clearTimeout(mutTimer);
    mutTimer = setTimeout(() => { for (const e of state.values()) refind(e); renderPanel(); }, 80);
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });

  setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const e of state.values()) {
      if (now < e.triedUntil && (!e.els.length || e.els.some((x) => !x.isConnected))) { refind(e); changed = true; }
    }
    if (pendingScroll) {
      const e = pendingScroll.map((n) => state.get(n)).find((x) => x && x.els.length);
      if (e) { flash(pendingScroll, true); pendingScroll = null; }
      else if (pendingScroll.every((n) => !state.get(n) || now > state.get(n).triedUntil)) pendingScroll = null;
    }
    // 번호의 요소를 찾았거나 찾기를 그만둔 때 = 이번 수정이 화면에 반영된 때: "후" 화면으로 저장
    if (pendingCapture) {
      const found = pendingCapture.some((n) => state.get(n) && state.get(n).els.length);
      if (found || pendingCapture.every((n) => !state.get(n) || now > state.get(n).triedUntil)) { pendingCapture = null; sendCapture('after'); }
    }
    if (changed) renderPanel();
  }, 200);

  (function loop() { place(); requestAnimationFrame(loop); })();

  const mount = () => document.documentElement.appendChild(host);
  if (document.body) mount(); else addEventListener('DOMContentLoaded', mount);

  // ── 화면 저장: 지금 화면을 통째로(구조 + 지금 적용된 스타일 규칙) 떠서 중계 서버로 보낸다 ──
  // 스크립트는 빼고(다시 열 때 페이지가 바뀌지 않게), 우리 표시(번호 네모)도 뺀다(다시 열 때 기록의 번호로 새로 그림).
  function capture() {
    const live = document.documentElement;
    const doc = live.cloneNode(true);
    const pair = (sel) => [[...live.querySelectorAll(sel)], [...doc.querySelectorAll(sel)]];
    const cssOf = (sheet) => { try { return [...sheet.cssRules].map((r) => r.cssText).join('\n'); } catch { return null; } };
    const [ls, lc] = pair('link[rel~="stylesheet"], style');
    ls.forEach((el, i) => {
      const text = el.sheet ? cssOf(el.sheet) : null;
      if (text == null) { if (el.href) lc[i].setAttribute('href', el.href); return; } // 다른 출처: 주소 그대로
      const st = document.createElement('style');
      st.textContent = text;
      if (el.media && el.media.mediaText) st.setAttribute('media', el.media.mediaText);
      lc[i].replaceWith(st);
    });
    const head = doc.querySelector('head') || doc;
    for (const sh of document.adoptedStyleSheets || []) {
      const st = document.createElement('style'); st.textContent = cssOf(sh) || ''; head.appendChild(st);
    }
    const [is, ic] = pair('input, textarea, select');
    is.forEach((el, i) => {
      const c = ic[i];
      if (el.tagName === 'TEXTAREA') c.textContent = el.value;
      else if (el.tagName === 'SELECT') [...c.options].forEach((o, k) => o.toggleAttribute('selected', !!(el.options[k] && el.options[k].selected)));
      else if (el.type === 'checkbox' || el.type === 'radio') c.toggleAttribute('checked', el.checked);
      else if (el.type !== 'password') c.setAttribute('value', el.value); // 비밀번호는 담지 않는다
    });
    const [cs, cc] = pair('canvas');
    cs.forEach((el, i) => {
      try {
        const img = document.createElement('img');
        img.src = el.toDataURL(); img.width = el.width; img.height = el.height;
        img.setAttribute('style', el.getAttribute('style') || ''); img.className = el.className;
        cc[i].replaceWith(img);
      } catch { /* 다른 출처 그림이 그려진 캔버스 */ }
    });
    doc.querySelectorAll('script, noscript, base, agent-live-view-overlay, link[rel="modulepreload"]').forEach((n) => n.remove());
    return { html: `<!DOCTYPE html>${doc.outerHTML}`, path: location.pathname + location.search, scrollX, scrollY, w: innerWidth, h: innerHeight };
  }

  function sendCapture(kind) {
    try {
      fetch('/__agent_live_view__/snapshot', { method: 'POST', body: JSON.stringify({ kind, ...capture() }) }).catch(() => {});
    } catch { /* 저장 실패는 화면에 영향 없음 */ }
  }

  const STATIC = window.__agentLiveViewStatic;
  if (STATIC) {
    // 저장한 화면을 다시 여는 중: 기록의 번호만 그리고, 서버와는 연결하지 않는다
    // 브라우저가 지난 스크롤 위치를 되살리지 않게 하고, 그림이 늦게 들어와도 저장 때 위치로 간다
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    const back = () => scrollTo(STATIC.scrollX, STATIC.scrollY);
    // 이 스크립트는 <head>에서 돈다: 번호는 본문이 생긴 뒤에 그린다(위 mount와 같은 방식)
    const draw = () => { apply({ type: 'marks', marks: STATIC.marks || [], flash: [] }); back(); };
    if (document.body) draw(); else addEventListener('DOMContentLoaded', draw);
    addEventListener('load', () => { back(); requestAnimationFrame(back); });
  } else {
    const es = new EventSource('/__agent_live_view__/events');
    es.onmessage = (m) => {
      try {
        const ev = JSON.parse(m.data);
        if (ev.type === 'capture') sendCapture(ev.kind); else apply(ev);
      } catch { /* ignore */ }
    };
  }
})();
