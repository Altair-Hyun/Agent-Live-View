// Agent Live View 재생 패널: 워커가 보낸 재생 계획(replay.play)을 받아, 에이전트가 고친 내용을 한 글자씩 다시 친다.
//  - 이름 붙은 커서(에이전트 색), 지울 글자는 잠깐 빨갛게, 끝나면 바뀐 줄을 초록으로 강조하고 줄 끝에 번호
//  - 한 요청에서 고친 파일마다 탭, 지금 보는 워크스페이스의 수정만 재생(나머지는 결과만)
//  - 파일 내용은 사용자의 코드이므로 늘 이스케이프해서 그린다. 보이는 줄만 그린다(큰 파일도 부드럽게)
(function () {
  'use strict';
  const P = window.AlvPlayer;
  const HL = window.AlvHighlight;
  const orca = window.orca;
  const $ = (id) => document.getElementById(id);
  const view = $('view'), canvas = $('canvas'), tabsEl = $('tabs'), bannersEl = $('banners'), foot = $('foot'), statusEl = $('status');
  const tabbarEl = $('tabbar'), moreBtn = $('more'), menuEl = $('filemenu'), menuInput = $('filefind'), menuList = $('filelist');

  const FADE_STEPS = [0.30, 0.24, 0.18, 0.13, 0.08, 0.04];
  const FADE_MS = 1500;
  const PING_MS = 5000;
  const HEX = /^#[0-9a-fA-F]{3,8}$/;
  const safeColor = (c) => (HEX.test(c || '') ? c : '#A855F7');
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  const basename = (f) => String(f || '').split(/[\\/]/).pop();
  function hexA(hex, a) {
    let h = hex.slice(1);
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  const tabs = new Map(); // `${root}\0${file}` → 탭
  let activeKey = null;
  let focused = null;     // 지금 보는 워크스페이스(경로)
  let hooksState = null;  // [{ agent, state }]
  let fallbackUrl = null;
  let note = null;        // 잠깐 보여 줄 안내
  let noteTimer = null;
  const queue = [];
  let pumping = false;
  let dirty = true;
  let lineHeight = 19;

  const keyOf = (p) => `${p.root}\u0000${p.file}`;
  const shown = (t) => t.workspaceId == null || t.workspaceId === focused;

  function upsertTab(p) {
    const key = keyOf(p);
    let t = tabs.get(key);
    if (!t) { t = { key, root: p.root, file: p.file, text: '', caret: null, sel: null, hl: null }; tabs.set(key, t); }
    Object.assign(t, {
      rel: p.rel || basename(p.file), label: p.label || p.agent || 'Agent', color: safeColor(p.color),
      workspaceId: p.workspaceId == null ? null : p.workspaceId, marks: Array.isArray(p.marks) ? p.marks : [],
      lang: HL.langOf(p.file), tooBig: p.after == null,
    });
    return t;
  }

  // ── 탭 ──
  let revealedKey = null; // 마지막으로 보이게 옮겨 둔 탭: 같은 탭이면 사용자가 휠로 옮긴 자리를 건드리지 않는다
  function renderTabs() {
    const list = [...tabs.values()].filter(shown);
    if (activeKey && !list.some((t) => t.key === activeKey)) activeKey = null;
    if (!activeKey && list.length) activeKey = list[list.length - 1].key;
    tabsEl.textContent = '';
    let activeBtn = null;
    for (const t of list) {
      const b = document.createElement('button');
      b.className = 'tab';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(t.key === activeKey));
      b.style.setProperty('--tab-color', t.color);
      b.title = t.rel;
      b.appendChild(document.createElement('i'));
      b.appendChild(document.createTextNode(`${basename(t.rel)} · ${t.label}`));
      b.addEventListener('click', () => { activeKey = t.key; revealedKey = null; renderTabs(); dirty = true; });
      tabsEl.appendChild(b);
      if (t.key === activeKey) activeBtn = b;
    }
    tabbarEl.hidden = !list.length;
    moreBtn.textContent = `전체 ${list.length} ▾`;
    updateMore();
    if (activeBtn && activeKey !== revealedKey) { revealTab(activeBtn, revealedKey !== null); revealedKey = activeKey; } // 재생이 넘어갈 때만 부드럽게
    if (!menuEl.hidden) renderMenu();
    view.classList.toggle('is-empty', !list.length);
    dirty = true;
  }

  /** 탭이 다 보이지 않으면 가운데로 옮긴다(재생이 다른 파일로 넘어가도 지금 탭이 화면 밖에 남지 않게) */
  function revealTab(b, smooth) {
    const left = b.offsetLeft, right = left + b.offsetWidth;
    const from = tabsEl.scrollLeft, to = from + tabsEl.clientWidth;
    if (left >= from && right <= to) return;
    tabsEl.scrollTo({ left: left - (tabsEl.clientWidth - b.offsetWidth) / 2, behavior: smooth ? 'smooth' : 'auto' });
  }

  /** 「전체 N ▾」는 탭이 넘칠 때만(목록을 연 동안은 그대로 둔다) */
  function updateMore() {
    moreBtn.hidden = menuEl.hidden && tabsEl.scrollWidth <= tabsEl.clientWidth + 1;
  }

  // ── 전체 파일 목록 ──
  let menuItems = [];
  let menuIndex = 0;
  const span = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; return s; };

  /** 찾기 칸에 친 글자(소문자)와 이 파일이 맞는가. 대소문자를 가리지 않고 경로 어디든 */
  function matchFile(t, q) {
    return !q || t.rel.toLowerCase().includes(q);
  }

  function renderMenu() {
    const q = menuInput.value.trim().toLowerCase();
    menuItems = [...tabs.values()].filter(shown).filter((t) => matchFile(t, q));
    menuIndex = Math.min(Math.max(0, menuIndex), Math.max(0, menuItems.length - 1));
    menuList.textContent = '';
    if (!menuItems.length) { menuList.appendChild(span('fm-empty', '맞는 파일이 없습니다')); return; }
    menuItems.forEach((t, i) => {
      const row = document.createElement('div');
      row.className = t.key === activeKey ? 'fm-row is-active' : 'fm-row';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(i === menuIndex));
      row.style.setProperty('--tab-color', t.color);
      row.title = `${t.rel} · ${t.label}`;
      const name = basename(t.rel);
      const dir = t.rel.slice(0, t.rel.length - name.length).replace(/[\\/]+$/, '');
      row.append(document.createElement('i'), span('fm-name', name), span('fm-dir', dir));
      if (t.marks.length) { const c = span('fm-count', String(t.marks.length)); c.title = `바뀐 곳 ${t.marks.length}`; row.appendChild(c); }
      row.addEventListener('mousedown', (e) => e.preventDefault()); // 찾기 칸의 입력 위치를 잃지 않게
      row.addEventListener('click', () => pickMenu(t));
      menuList.appendChild(row);
    });
    const sel = menuList.children[menuIndex];
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }

  function openMenu() {
    menuEl.hidden = false;
    moreBtn.setAttribute('aria-expanded', 'true');
    menuInput.value = '';
    menuIndex = Math.max(0, [...tabs.values()].filter(shown).findIndex((t) => t.key === activeKey));
    renderMenu();
    menuInput.focus();
  }
  function closeMenu() {
    if (menuEl.hidden) return;
    menuEl.hidden = true;
    moreBtn.setAttribute('aria-expanded', 'false');
    updateMore();
  }
  function pickMenu(t) {
    activeKey = t.key;
    revealedKey = null;
    closeMenu();
    renderTabs();
    dirty = true;
  }

  moreBtn.addEventListener('click', () => (menuEl.hidden ? openMenu() : closeMenu()));
  menuInput.addEventListener('input', () => { menuIndex = 0; renderMenu(); });
  menuInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { menuIndex += e.key === 'ArrowDown' ? 1 : -1; renderMenu(); }
    else if (e.key === 'Enter') { if (menuItems[menuIndex]) pickMenu(menuItems[menuIndex]); }
    else if (e.key === 'Escape') { closeMenu(); moreBtn.focus(); }
    else return;
    e.preventDefault();
  });
  document.addEventListener('mousedown', (e) => {
    if (!menuEl.hidden && !menuEl.contains(e.target) && !moreBtn.contains(e.target)) closeMenu();
  });
  // 세로 휠을 가로 이동으로(스크롤바를 숨겨 두어 마우스로는 옮길 방법이 없었다). 트랙패드의 가로 밀기는 그대로 둔다
  tabsEl.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    tabsEl.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    e.preventDefault();
  }, { passive: false });
  // 사이드바 폭이 바뀌면 「전체」 버튼을 다시 정하고 지금 탭을 화면 안에 둔다
  if (window.ResizeObserver) {
    new ResizeObserver(() => {
      updateMore();
      const b = tabsEl.querySelector('[aria-selected="true"]');
      if (b) revealTab(b);
    }).observe(tabsEl);
  }

  // ── 코드 ──
  /** 글 안의 위치 → { line, col } (0부터) */
  function lc(text, offset) {
    let line = 0, last = -1;
    for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) { line++; last = i; }
    return { line, col: offset - last - 1 };
  }

  /** 한 줄 → 색칠한 HTML. 커서 자리에 커서·이름표, 선택 구간은 빨간 배경 */
  function lineHtml(line, lang, caretCol, selFrom, selTo, tag, color) {
    const caretHtml = `<span class="caret" style="--caret:${color}"><span class="tag">${esc(tag)}</span></span>`;
    const cuts = [caretCol, selFrom, selTo].filter((c) => c != null);
    let pos = 0, out = '';
    for (const tk of HL.tokenize(line, lang)) {
      let s = 0;
      while (s < tk.text.length) {
        let end = tk.text.length;
        for (const c of cuts) if (c > pos && c < pos + (end - s)) end = s + (c - pos);
        const piece = tk.text.slice(s, end);
        if (caretCol === pos) out += caretHtml;
        let h = esc(piece);
        if (tk.cls) h = `<span class="${tk.cls}">${h}</span>`;
        if (selFrom != null && selTo > selFrom && pos >= selFrom && pos + piece.length <= selTo) h = `<span class="sel">${h}</span>`;
        out += h;
        pos += piece.length;
        s = end;
      }
    }
    if (caretCol != null && caretCol === pos) out += caretHtml; // 줄 끝(또는 빈 줄)의 커서
    return out;
  }

  /**
   * 줄 끝 번호 배지. SVG로 그려 숫자를 정확히 가운데에 둔다: CSS 글자 정렬은 글꼴마다 위아래로 어긋난다.
   * 한 자리는 원, 두 자리 이상은 알약 모양. 숫자의 높이(대문자 높이 ≈ 글자 크기의 0.7)를 기준으로 세로 가운데를 맞춘다.
   */
  function badgeSvg(n, color) {
    const label = String(n);
    const h = Math.max(16, Math.round(lineHeight * 0.88));
    const fs = Math.round(h * 0.62 * 2) / 2;
    const w = label.length <= 1 ? h : Math.round(h + (label.length - 1) * fs * 0.62);
    return `<svg class="badge" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}번">`
      + `<rect width="${w}" height="${h}" rx="${h / 2}" fill="${color}"/>`
      + `<text x="${w / 2}" y="${(h / 2 + fs * 0.355).toFixed(2)}" text-anchor="middle" font-size="${fs}" fill="#fff">${esc(label)}</text></svg>`;
  }

  /** 끝난 뒤 강조의 지금 진하기(0이면 없음): 설정 초 동안 보이고 마지막 1.5초에 여섯 단계로 옅어진다 */
  function hlAlpha(t, now) {
    if (!t.hl) return 0;
    const age = now - t.hl.t0;
    const hold = Math.max(0, t.hl.ms - FADE_MS);
    if (age < hold) return FADE_STEPS[0];
    const i = Math.floor((age - hold) / (FADE_MS / FADE_STEPS.length));
    return i < FADE_STEPS.length ? FADE_STEPS[i] : 0;
  }

  function renderCode(now) {
    const t = activeKey && tabs.get(activeKey);
    if (!t) { canvas.innerHTML = ''; canvas.style.height = '0px'; return; }
    if (t.tooBig) {
      canvas.style.height = 'auto';
      canvas.innerHTML = `<div class="big">파일이 커서 내용을 보여 주지 않습니다 · ${esc(t.rel)}</div>`;
      return;
    }
    const text = t.text || '';
    const lines = text.split('\n');
    canvas.style.height = `${lines.length * lineHeight + 8}px`;
    const top = view.scrollTop, h = view.clientHeight || 400;
    const first = Math.max(0, Math.floor(top / lineHeight) - 10);
    const last = Math.min(lines.length - 1, Math.ceil((top + h) / lineHeight) + 10);
    const caret = t.caret == null ? null : lc(text, t.caret);
    const s0 = t.sel ? lc(text, t.sel[0]) : null, s1 = t.sel ? lc(text, t.sel[1]) : null;
    const badges = new Map();
    for (const m of t.marks) {
      const l = (Number(m.line) || 1) - 1;
      if (!badges.has(l)) badges.set(l, []);
      badges.get(l).push(m);
    }
    const alpha = hlAlpha(t, now);
    let html = '';
    for (let i = first; i <= last; i++) {
      const line = lines[i];
      const caretCol = caret && caret.line === i ? caret.col : null;
      let selFrom = null, selTo = null;
      if (s0 && i >= s0.line && i <= s1.line) { selFrom = i === s0.line ? s0.col : 0; selTo = i === s1.line ? s1.col : line.length; }
      const lit = alpha > 0 && t.hl.lines.has(i);
      const bg = lit
        ? `background:rgba(46,204,113,${alpha});box-shadow:inset 3px 0 0 rgba(46,204,113,${Math.min(0.9, alpha * 3).toFixed(2)})`
        : (caretCol != null ? `background:${hexA(t.color, 0.07)}` : '');
      const b = (badges.get(i) || []).map((m) => badgeSvg(m.n, safeColor(m.color))).join('');
      html += `<div class="ln" style="top:${i * lineHeight}px;${bg}"><span class="no">${i + 1}</span><span class="tx">${lineHtml(line, t.lang, caretCol, selFrom, selTo, t.label, t.color)}</span>${b}</div>`;
    }
    canvas.innerHTML = html;
  }

  /** 커서가 화면 밖이면 가운데로(이미 보이면 움직이지 않는다) */
  function follow(t) {
    if (t.caret == null) return;
    scrollToLine(lc(t.text, t.caret).line, true);
  }
  function scrollToLine(line, onlyIfOutside) {
    const y = line * lineHeight, top = view.scrollTop, h = view.clientHeight || 400;
    if (onlyIfOutside && y >= top + lineHeight && y <= top + h - 2 * lineHeight) return;
    view.scrollTop = Math.max(0, y - h / 2);
  }

  function frame() {
    const now = performance.now();
    const t = activeKey && tabs.get(activeKey);
    const fading = !!(t && t.hl && now - t.hl.t0 < t.hl.ms);
    if (t && t.hl && !fading) { t.hl = null; dirty = true; }
    if (dirty || fading) { renderCode(now); dirty = false; }
    requestAnimationFrame(frame);
  }

  // ── 재생 ──
  const NOTE_HOLD_MS = 4000; // 묶음 안내를 적어도 이만큼 둔다
  let noteUntil = 0;
  function setBusy(text, color) {
    foot.classList.add('busy');
    foot.style.setProperty('--caret', color);
    statusEl.textContent = text;
  }
  function setIdle() {
    if (Date.now() < noteUntil) { // 묶음 안내는 남은 시간만큼 두었다가 비운다
      setTimeout(() => { if (!pumping && Date.now() >= noteUntil) setIdle(); }, noteUntil - Date.now() + 20);
      return;
    }
    foot.classList.remove('busy');
    statusEl.textContent = '대기 중';
  }

  async function play(p) {
    const prev = tabs.get(keyOf(p));
    const prevMarks = prev ? prev.marks : [];
    const t = upsertTab(p);
    if (p.newRequest) for (const [k, x] of tabs) if (x.root === p.root && k !== t.key) tabs.delete(k); // 지난 요청의 탭 정리
    if (!P.shouldAnimate(p, focused) || t.tooBig) {
      t.text = p.after == null ? '' : p.after;
      t.caret = null; t.sel = null;
      renderTabs();
      return;
    }
    if (P.takesFocus(p)) activeKey = t.key; // 묶음의 둘째 파일부터는 화면을 옮기지 않는다
    renderTabs();
    const frames = P.timeline(p, { speed: P.speedFor(queue.length) });
    const batchNote = P.batchNote(p);
    if (batchNote) { setBusy(batchNote, t.color); noteUntil = Date.now() + NOTE_HOLD_MS; } // 뒤 파일이 곧 이어도 안내를 둔다
    else if (!p.batch) { noteUntil = 0; setBusy(`${t.label} 입력 중… ${basename(t.rel)}`, t.color); } // 묶음의 뒤 파일은 안내를 그대로 둔다
    t.hl = null;
    const finalMarks = t.marks;
    t.marks = p.newRequest ? [] : prevMarks; // 이번 번호는 재생이 끝난 뒤 붙인다(VS Code와 같음)
    for (const f of frames) {
      t.text = f.text; t.caret = f.caret; t.sel = f.sel;
      if (activeKey === t.key) follow(t);
      dirty = true;
      if (f.delay) await sleep(f.delay);
    }
    t.caret = null; t.sel = null;
    t.marks = finalMarks;
    const lines = p.ops && p.highlightSeconds > 0 ? P.changedLines(p.after, p.ops) : [];
    if (lines.length) {
      t.hl = { lines: new Set(lines), t0: performance.now(), ms: p.highlightSeconds * 1000 };
      if (frames.length === 1 && activeKey === t.key) scrollToLine(lines[0], true); // 재생을 건너뛰었어도 바뀐 곳으로
    }
    dirty = true;
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const p = queue.shift();
        try { await play(p); } catch (e) { console.error('[Agent Live View] 재생 오류', e); }
      }
    } finally {
      pumping = false;
      setIdle();
    }
  }

  // ── 안내 줄 ──
  function button(label, onClick, secondary) {
    const b = document.createElement('button');
    b.textContent = label;
    if (secondary) b.className = 'secondary';
    b.addEventListener('click', () => onClick(b));
    return b;
  }
  function banner(text, parts = [], extraClass = '') {
    const d = document.createElement('div');
    d.className = `banner ${extraClass}`.trim();
    const m = document.createElement('span');
    m.className = 'msg';
    m.textContent = text;
    d.appendChild(m);
    for (const p of parts) d.appendChild(p);
    bannersEl.appendChild(d);
  }
  function showNote(text) {
    note = text;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { note = null; renderBanners(); }, 8000);
    renderBanners();
  }

  async function registerHooks(btn) {
    btn.disabled = true;
    try {
      const r = await orca.plugin.request('hooks.register');
      showNote(r && r.message ? r.message : '훅을 등록했습니다.');
    } catch (e) {
      showNote(`훅 등록 실패: ${e && e.message ? e.message : e}`);
    } finally { btn.disabled = false; }
  }

  function renderBanners() {
    bannersEl.textContent = '';
    if (note) banner(note, [], 'note');
    const hb = hooksState && window.AlvBanners ? window.AlvBanners.hookBanner(hooksState) : null; // banners.js를 못 읽었으면 이 안내만 뺀다
    if (hb) banner(hb.text, hb.button ? [button(hb.button, registerHooks)] : []);
    if (fallbackUrl) {
      const input = document.createElement('input');
      input.readOnly = true;
      input.value = fallbackUrl;
      const copy = button('복사', async () => {
        try { await navigator.clipboard.writeText(fallbackUrl); showNote('주소를 복사했습니다. Orca 브라우저 탭에 붙여 넣어 주세요.'); } catch { input.select(); showNote('주소를 선택했습니다. Cmd/Ctrl+C로 복사해 주세요.'); }
      });
      const parts = [input, copy];
      if (orca && orca.shell && orca.shell.openExternal) {
        parts.push(button('외부 브라우저로 열기', async () => { try { await orca.shell.openExternal(fallbackUrl); } catch { /* 취소 */ } }, true));
      }
      banner('웹 화면 칸을 자동으로 열지 못했습니다:', parts);
    }
  }

  // ── 글꼴 ──
  function applyTypography(ty) {
    if (!ty) return;
    const size = Number(ty.fontSize) || 12;
    const lhRaw = Number(ty.lineHeight) || 0;
    lineHeight = lhRaw > 8 ? Math.round(lhRaw) : Math.round(size * (lhRaw || 1.6));
    const root = document.documentElement.style;
    root.setProperty('--alv-font-size', `${size}px`);
    root.setProperty('--alv-line', `${lineHeight}px`);
    if (ty.cssFontFamily) root.setProperty('--alv-mono', ty.cssFontFamily);
    dirty = true;
  }

  // ── 시작 ──
  view.addEventListener('scroll', () => { dirty = true; }, { passive: true });
  renderTabs();
  renderBanners();
  requestAnimationFrame(frame);
  if (!orca || !orca.plugin) return; // Orca 밖(일반 브라우저)에서 열면 빈 화면만

  orca.plugin.on('replay.play', (p) => { queue.push(p); pump(); });
  orca.plugin.on('replay.reset', (r) => { for (const t of tabs.values()) if (t.root === (r && r.root)) t.marks = []; dirty = true; });
  orca.plugin.on('focus', (f) => { focused = f && f.workspaceId != null ? f.workspaceId : null; renderTabs(); });
  orca.plugin.on('state', (s) => {
    if (s && 'hooks' in s) hooksState = s.hooks;
    if (s && 'fallbackUrl' in s) fallbackUrl = s.fallbackUrl;
    renderBanners();
  });
  if (orca.on) {
    orca.on('theme', () => { dirty = true; });
    try { orca.on('editor.typography.changed', applyTypography); } catch { /* 오래된 Orca */ }
  }
  if (orca.host && orca.host.call) orca.host.call('editor.readTypography').then(applyTypography).catch(() => {});

  orca.plugin.request('panel.hello').then((r) => {
    focused = r && r.focused != null ? r.focused : null;
    hooksState = (r && r.hooks) || [];
    fallbackUrl = (r && r.fallbackUrl) || null;
    for (const p of (r && r.plays) || []) { const t = upsertTab(p); t.text = p.after == null ? '' : p.after; }
    renderTabs();
    renderBanners();
  }).catch(() => { showNote('워커에 연결하지 못했습니다. 플러그인 로그를 확인해 주세요.'); });
  setInterval(() => { orca.plugin.request('panel.ping').catch(() => {}); }, PING_MS);
})();
