// 패널 배너 결정(순수): 훅 등록 상태 → 문구와 버튼.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { hookBanner } = require('../panel/banners');

test('hookBanner: broken > none > outdated 순서, 모두 current면 null', () => {
  assert.deepEqual(hookBanner([{ state: 'outdated' }, { state: 'current' }]), { text: 'Bash 수정도 보려면 훅을 다시 등록해 주세요', button: '다시 등록' });
  assert.equal(hookBanner([{ state: 'broken' }, { state: 'outdated' }]).text, '훅이 가리키는 Node.js를 찾을 수 없습니다.');
  assert.equal(hookBanner([{ state: 'broken' }, { state: 'outdated' }]).button, '다시 등록');
  assert.equal(hookBanner([{ state: 'none' }, { state: 'outdated' }]).button, '등록');
  assert.equal(hookBanner([{ state: 'unreadable' }]).text, '에이전트 훅이 등록되지 않았습니다. 등록해야 수정이 여기에 보입니다.');
  assert.equal(hookBanner([{ state: 'current' }]), null);
  assert.equal(hookBanner([]).button, null);
  assert.match(hookBanner([]).text, /설정 폴더/);
  assert.equal(hookBanner(null), null);
});

// ── 패널 스크립트(replay.js)를 가짜 DOM에서 돌린다: banners.js를 못 읽었어도 나머지 안내는 그린다 ──
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function fakeEl(tag = 'div') {
  const el = {
    tag, children: [], className: '', value: '', readOnly: false, disabled: false, title: '',
    style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, setAttribute() {}, select() {},
    appendChild(c) { this.children.push(c); return c; },
    get textContent() { return this._text || this.children.map((c) => c.textContent || '').join(''); },
    set textContent(v) { this._text = String(v); this.children = []; },
  };
  return el;
}

/** replay.js를 window.AlvBanners 없이 띄우고, 워커가 보낸 'state'를 넣은 뒤 그려진 안내 줄 글자들 */
async function panelBanners(withBanners) {
  const els = {};
  const handlers = {};
  const window = {
    AlvPlayer: require('../panel/player'), AlvHighlight: require('../panel/highlight'),
    AlvBanners: withBanners ? require('../panel/banners') : undefined,
    orca: { plugin: { on: (e, f) => { handlers[e] = f; }, request: () => new Promise(() => {}) } }, // hello 답은 오지 않는 셈
  };
  const ctx = {
    window, console, Date, Math, JSON, Promise, Set, Map, Array, String, Number,
    document: {
      getElementById: (id) => (els[id] = els[id] || fakeEl()), createElement: (t) => fakeEl(t),
      createTextNode: (t) => ({ textContent: t }), documentElement: { style: { setProperty() {} } }, addEventListener() {},
    },
    requestAnimationFrame: () => 0, setInterval: () => 0, setTimeout: () => 0, clearTimeout: () => {},
    performance: { now: () => 0 }, navigator: {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'panel', 'replay.js'), 'utf8'), ctx);
  handlers.state({ hooks: [{ agent: 'Claude Code', state: 'outdated' }], fallbackUrl: 'http://127.0.0.1:1/' });
  return els.banners.children.map((d) => d.children[0].textContent);
}

test('패널: banners.js를 못 읽었으면 훅 안내만 빼고 나머지 안내(웹 화면 주소)는 그린다', async () => {
  assert.deepEqual(await panelBanners(true), ['Bash 수정도 보려면 훅을 다시 등록해 주세요', '웹 화면 칸을 자동으로 열지 못했습니다:']);
  assert.deepEqual(await panelBanners(false), ['웹 화면 칸을 자동으로 열지 못했습니다:']);
});
