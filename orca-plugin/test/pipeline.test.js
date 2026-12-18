// 처리 흐름: 전달 폴더의 수정 이벤트 → 패널 재생 계획(replay.play)·번호·기록·브라우저 칸.
// 화면은 그리지 않는다. 가짜 deps로 무엇을 보내고 부르는지만 본다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createPipeline, webMarks } = require('../lib/pipeline');
const { buildEvent } = require('../shared/edit-hook');
const { loadMarks, marksFile, writeJsonAtomic } = require('../shared/lib/marks');
const H = require('../shared/lib/history');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const SETTINGS = {
  enabled: true, typingReplay: true, typingSpeed: 45, highlightSeconds: 6, openBrowser: true, numberBadges: true,
  numberReferences: true, agentsClaudeCode: true, agentsCodex: true, historyMaxRequests: 100, historyDays: 15,
};

function setup(over = {}) {
  const home = tmp('alv-pipe-');
  const root = fs.realpathSync.native(tmp('alv-proj-')); // git이 돌려주는 모양(Windows 긴 이름, macOS /private/var)
  execFileSync('git', ['init', '-q', root]); // 프로젝트 기준 폴더 = git 최상위(실제 프로젝트처럼)
  const rec = { posts: [], broadcasts: [], ensured: [], browser: [], opened: 0 };
  const settings = { ...SETTINGS, ...(over.settings || {}) };
  let focused = over.focused === undefined ? 'ws1' : over.focused;
  const deps = {
    home,
    settings: () => settings,
    post: (event, payload) => rec.posts.push([event, payload]),
    focused: () => focused,
    workspaceFor: async (r) => (over.workspaceFor ? over.workspaceFor(r) : 'ws1'),
    proxies: {
      ensure: async (origin, r) => { rec.ensured.push([origin, r]); return { origin: 'http://127.0.0.1:60001', viewers: 0 }; },
      broadcast: (r, ev) => rec.broadcasts.push([r, ev]),
    },
    browser: { ensure: async (a) => { rec.browser.push(a); return over.browserResult || { action: 'created', url: 'http://127.0.0.1:60001/' }; } },
    openPanel: async () => { rec.opened++; },
    log: () => {},
    ...(over.deps || {}),
  };
  return { home, root, rec, settings, deps, p: createPipeline(deps), setFocused: (v) => { focused = v; } };
}

/** 파일을 쓰고(수정 후 내용), 그 수정의 이벤트를 전달 폴더에 넣는다 */
async function drop(home, { file, after, old, neu, ts = Date.now(), agent, subagent, preview = null, tool = 'Edit', cwd = path.dirname(file), orca }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, after);
  const input = { tool_name: tool, cwd, session_id: 'sess-1', tool_input: { file_path: file, old_string: old, new_string: neu } };
  const ev = await buildEvent(input, { AGENT_LIVE_VIEW_PREVIEW_URL: 'http://localhost:5173/' });
  Object.assign(ev, { ts, preview_url: preview });
  if (agent) ev.agent = agent;
  if (subagent) ev.subagent = subagent;
  if (orca) ev.orca = orca;
  writeJsonAtomic(path.join(home, 'inbox', `${String(ts).padStart(13, '0')}-1-${Math.floor(Math.random() * 1e6)}.json`), ev);
  return ev;
}
const plays = (rec) => rec.posts.filter(([e]) => e === 'replay.play').map(([, p]) => p);

test('Edit 하나 → replay.play 하나: ops를 이어 적용하면 after, steps의 text를 이으면 ins', async () => {
  const { home, root, rec, p } = setup();
  const file = path.join(root, 'notes.txt');
  await drop(home, { file, after: 'a\nhi there\nc\n', old: 'hello', neu: 'hi there' });
  await p.scan();
  const [play] = plays(rec);
  assert.equal(plays(rec).length, 1);
  assert.equal(play.before, 'a\nhello\nc\n');
  assert.equal(play.after, 'a\nhi there\nc\n');
  let text = play.before;
  for (const op of play.ops) {
    assert.equal(op.steps.map((s) => s.text).join(''), op.ins);
    assert.ok(op.steps.every((s) => s.delay > 0));
    text = text.slice(0, op.at) + op.ins + text.slice(op.at + op.del.length);
  }
  assert.equal(text, play.after);
  assert.equal(play.rel, 'notes.txt');
  assert.equal(play.agent, 'Claude Code');
  assert.equal(play.color, '#D97757');
  assert.equal(play.typing, true);
  assert.equal(play.large, false);
  assert.equal(play.highlightSeconds, 6);
  assert.equal(fs.readdirSync(path.join(home, 'inbox')).length, 0); // 읽은 이벤트는 지운다
});

test('번호를 1부터 매겨 Orca 홈에 저장하고, numberBadges면 broadcast에 marks와 flash를 보낸다', async () => {
  const { home, root, rec, p } = setup();
  const file = path.join(root, 'style.css');
  await drop(home, { file, after: 'one\nTWO\nthree\nFOUR\n', old: 'two\nthree\nfour', neu: 'TWO\nthree\nFOUR' });
  await p.scan();
  const marks = loadMarks(root, home);
  assert.deepEqual(marks.map((m) => m.n), [1, 2]);
  assert.deepEqual(marks.map((m) => m.where), ['style.css:2', 'style.css:4']);
  assert.ok(marks.every((m) => m.agent === 'Claude Code' && m.color === '#D97757'));
  const [[r, ev]] = rec.broadcasts;
  assert.equal(r, root);
  assert.equal(ev.type, 'marks');
  assert.deepEqual(ev.flash, [1, 2]);
  assert.deepEqual(plays(rec)[0].marks, [{ n: 1, line: 2, color: '#D97757' }, { n: 2, line: 4, color: '#D97757' }]);
});

test('numberBadges가 꺼져 있어도 번호는 저장하고 broadcast는 하지 않는다', async () => {
  const { home, root, rec, p } = setup({ settings: { numberBadges: false } });
  await drop(home, { file: path.join(root, 'n.css'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  assert.equal(loadMarks(root, home).length, 1);
  assert.equal(rec.broadcasts.length, 0);
  assert.deepEqual(plays(rec)[0].marks, []); // 패널 줄 끝 번호도 감춘다(VS Code와 같음)
});

test('enabled가 꺼져 있으면 아무것도 보내지 않고 이벤트 파일은 지운다', async () => {
  const { home, root, rec, p } = setup({ settings: { enabled: false } });
  await drop(home, { file: path.join(root, 'n.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  assert.equal(rec.posts.length, 0);
  assert.equal(fs.readdirSync(path.join(home, 'inbox')).length, 0);
});

test('agentsCodex가 꺼져 있으면 Codex 이벤트를 버리고 Claude Code 이벤트는 재생한다', async () => {
  const { home, root, rec, p } = setup({ settings: { agentsCodex: false } });
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b', ts: 1_000_000 + Date.now(), agent: 'Codex' });
  await drop(home, { file: path.join(root, 'c.txt'), after: 'd\n', old: 'c', neu: 'd', ts: 2_000_000 + Date.now() });
  await p.scan();
  assert.deepEqual(plays(rec).map((x) => x.rel), ['c.txt']);
});

test('1분 넘은 이벤트는 지우고 재생하지 않는다', async () => {
  const { home, root, rec, p } = setup();
  await drop(home, { file: path.join(root, 'n.txt'), after: 'b\n', old: 'a', neu: 'b', ts: Date.now() - 61_000 });
  await p.scan();
  assert.equal(plays(rec).length, 0);
  assert.equal(fs.readdirSync(path.join(home, 'inbox')).length, 0);
});

test('하위 에이전트: label이 "Claude Code · reviewer"', async () => {
  const { home, root, rec, p } = setup();
  await drop(home, { file: path.join(root, 'n.txt'), after: 'b\n', old: 'a', neu: 'b', subagent: 'reviewer' });
  await p.scan();
  assert.equal(plays(rec)[0].label, 'Claude Code · reviewer');
  assert.equal(loadMarks(root, home)[0].agent, 'Claude Code · reviewer');
});

test('연달아 온 두 이벤트는 ts 순서대로 재생되고 번호도 이어진다', async () => {
  const { home, root, rec, p } = setup();
  const now = Date.now();
  await drop(home, { file: path.join(root, 'second.txt'), after: 'y\n', old: 'x', neu: 'y', ts: now - 1000 });
  await drop(home, { file: path.join(root, 'first.txt'), after: 'q\n', old: 'p', neu: 'q', ts: now - 2000 });
  await p.scan();
  assert.deepEqual(plays(rec).map((x) => x.rel), ['first.txt', 'second.txt']);
  assert.deepEqual(plays(rec).map((x) => x.marks.map((m) => m.n)), [[1], [2]]);
});

test('Orca 워크스페이스가 아니면 workspaceId null, 재생은 하고 브라우저·패널 열기는 없다', async () => {
  const { home, root, rec, p } = setup({ workspaceFor: () => null });
  await drop(home, { file: path.join(root, 'src', 'App.jsx'), after: '<b>Save PDF</b>\n', old: 'Save', neu: 'Save PDF', preview: 'http://localhost:5173/' });
  await p.scan();
  assert.equal(plays(rec).length, 1);
  assert.equal(plays(rec)[0].workspaceId, null);
  assert.equal(rec.ensured.length, 0);
  assert.equal(rec.browser.length, 0);
  assert.equal(rec.opened, 0);
});

test('UI 파일인데 preview_url이 null이면 중계 서버도 브라우저도 부르지 않는다', async () => {
  const { home, root, rec, p } = setup();
  await drop(home, { file: path.join(root, 'src', 'App.jsx'), after: '<b>Save PDF</b>\n', old: 'Save', neu: 'Save PDF', preview: null });
  await p.scan();
  assert.equal(plays(rec).length, 1);
  assert.equal(rec.ensured.length, 0);
  assert.equal(rec.browser.length, 0);
});

test('UI 파일과 개발 서버: 그 origin의 중계 서버를 띄우고 브라우저 칸을 연다', async () => {
  const { home, root, rec, p } = setup({ workspaceFor: () => root });
  await drop(home, { file: path.join(root, 'src', 'App.jsx'), after: '<b>Save PDF</b>\n', old: 'Save', neu: 'Save PDF', preview: 'http://localhost:5173/app' });
  await p.scan();
  assert.deepEqual(rec.ensured, [['http://localhost:5173', root]]);
  assert.deepEqual(rec.browser, [{ root, devUrl: 'http://localhost:5173/app', proxy: { origin: 'http://127.0.0.1:60001', viewers: 0 } }]);
});

test('개발 서버 없는 HTML: 파일 서버 주소로 브라우저 칸을 열고(reload), 같은 프로젝트의 CSS는 열린 화면을 다시 읽는다', async () => {
  const urls = [];
  const calls = [];
  const statics = {
    urlFor: async (r, f) => { urls.push([r, f]); return 'http://127.0.0.1:61000/web/index.html'; },
    originOf: async () => (urls.length ? 'http://127.0.0.1:61000' : null),
  };
  const browser = {
    ensure: async (a) => { calls.push(['ensure', a]); return { action: 'created', url: a.devUrl }; },
    reload: async (a) => { calls.push(['reload', a]); return true; },
  };
  const { home, root, rec, p } = setup({ workspaceFor: () => root, deps: { statics, browser } });
  const relay = { origin: 'http://127.0.0.1:60001', viewers: 0 };
  // 아직 연 HTML이 없으면 CSS를 고쳐도 아무것도 열지 않는다
  await drop(home, { file: path.join(root, 'web', 'style.css'), after: 'b{color:red}\n', old: 'blue', neu: 'red' });
  await p.scan();
  assert.deepEqual(calls, []);
  const html = path.join(root, 'web', 'index.html');
  await drop(home, { file: html, after: '<b>Save PDF</b>\n', old: 'Save', neu: 'Save PDF' });
  await p.scan();
  assert.deepEqual(urls, [[root, html]]);
  assert.deepEqual(rec.ensured, [['http://127.0.0.1:61000', root]]);
  assert.deepEqual(calls, [['ensure', { root, devUrl: 'http://127.0.0.1:61000/web/index.html', proxy: relay, reload: true }]]);
  await drop(home, { file: path.join(root, 'web', 'style.css'), after: 'b{color:green}\n', old: 'red', neu: 'green' });
  await p.scan();
  assert.deepEqual(calls[1], ['reload', { root, proxy: relay }]);
  assert.equal(calls.length, 2);
});

test('개발 서버 없는 HTML이라도 웹 화면 열기를 끄면 파일 서버를 띄우지 않는다', async () => {
  let asked = 0;
  const statics = { urlFor: async () => { asked++; return 'http://127.0.0.1:61000/a.html'; }, originOf: async () => null };
  const { home, root, rec, p } = setup({ workspaceFor: () => root, settings: { openBrowser: false }, deps: { statics } });
  await drop(home, { file: path.join(root, 'a.html'), after: '<b>Save PDF</b>\n', old: 'Save', neu: 'Save PDF' });
  await p.scan();
  assert.equal(asked, 0);
  assert.equal(rec.browser.length, 0);
});

test('Windows 경로의 rel은 "src/App.jsx"', async () => {
  const { home, rec, p } = setup({ deps: { path: path.win32, projectRoot: () => 'C:\\proj' } });
  const file = 'C:\\proj\\src\\App.jsx';
  const ev = { v: 1, agent: 'Claude Code', subagent: null, session: { id: 's', transcript: null }, tool: 'Edit', cwd: 'C:\\proj', file,
    edits: [{ old: 'a', new: 'b' }], original: null, patch: null, snapshots: { [file]: 'b\r\n' }, preview_url: null, ts: Date.now() };
  writeJsonAtomic(path.join(home, 'inbox', `${String(ev.ts).padStart(13, '0')}-1-1.json`), ev);
  await p.scan();
  assert.equal(plays(rec)[0].rel, 'src/App.jsx');
  assert.equal(plays(rec)[0].after, 'b\n'); // 줄바꿈은 \n으로 맞춘다
});

test('보고 있는 워크스페이스의 첫 수정에서만 패널을 꺼내고, 새 요청 뒤 다시 한 번', async () => {
  const { home, root, rec, p } = setup();
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  await drop(home, { file: path.join(root, 'c.txt'), after: 'd\n', old: 'c', neu: 'd' });
  await p.scan();
  assert.equal(rec.opened, 1);
  fs.unlinkSync(marksFile(root, home)); // 질문 훅이 새 질문에서 번호를 비운 것
  p.checkResets();
  await drop(home, { file: path.join(root, 'e.txt'), after: 'f\n', old: 'e', neu: 'f' });
  await p.scan();
  assert.equal(rec.opened, 2);
});

test('세션 폴더 밖 다른 워크스페이스의 파일을 고치면, 재생은 에이전트가 도는 워크스페이스에 붙고 패널을 꺼낸다', async () => {
  // ws1에서 도는 에이전트(세션 폴더 root)가 다른 저장소인 ws2의 파일을 고친 경우
  const other = fs.realpathSync.native(tmp('alv-other-'));
  execFileSync('git', ['init', '-q', other]);
  const { home, root, rec, p } = setup({ workspaceFor: (f) => (f.startsWith(other) ? 'ws2' : 'ws1') });
  await drop(home, { file: path.join(other, 'status.py'), after: 'b\n', old: 'a', neu: 'b', cwd: root });
  await p.scan();
  assert.equal(plays(rec)[0].workspaceId, 'ws1');
  assert.equal(rec.opened, 1);
});

test('세션 폴더가 Orca 워크스페이스가 아니면, 고친 파일의 워크스페이스를 쓴다', async () => {
  const { home, root, rec, p } = setup({ workspaceFor: (f) => (f.startsWith(root) ? 'ws2' : null) });
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b', cwd: os.homedir() });
  await p.scan();
  assert.equal(plays(rec)[0].workspaceId, 'ws2');
});

test('다른 워크스페이스의 수정은 패널을 꺼내지 않는다', async () => {
  const { home, root, rec, p } = setup({ workspaceFor: () => 'ws2' });
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  assert.equal(plays(rec)[0].workspaceId, 'ws2');
  assert.equal(rec.opened, 0);
});

test('번호 파일이 사라지면 화면 뜨기·번호 지우기·replay.reset, 다음 재생은 newRequest: true', async () => {
  const { home, root, rec, p } = setup();
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  assert.equal(plays(rec)[0].newRequest, false);
  rec.broadcasts.length = 0;
  fs.unlinkSync(marksFile(root, home));
  p.checkResets();
  assert.deepEqual(rec.broadcasts.map(([, ev]) => ev.type), ['capture', 'reset']);
  assert.deepEqual(rec.posts.at(-1), ['replay.reset', { root }]);
  p.checkResets(); // 두 번 알리지 않는다
  assert.equal(rec.posts.filter(([e]) => e === 'replay.reset').length, 1);
  await drop(home, { file: path.join(root, 'c.txt'), after: 'd\n', old: 'c', neu: 'd' });
  await p.scan();
  assert.equal(plays(rec).at(-1).newRequest, true);
  assert.deepEqual(plays(rec).at(-1).marks.map((m) => m.n), [1]);
});

test('보낼 메시지가 한도를 넘는 큰 파일은 large: true, before·ops는 null, after는 그대로', async () => {
  const { home, root, rec, p } = setup();
  const big = `${'x'.repeat(130_000)}\nNEW\n`; // 전·후 합쳐 약 26만 바이트
  await drop(home, { file: path.join(root, 'big.txt'), after: big, old: 'OLD', neu: 'NEW' });
  await p.scan();
  const [play] = plays(rec);
  assert.equal(play.large, true);
  assert.equal(play.before, null);
  assert.equal(play.ops, null);
  assert.equal(play.after, big);
  assert.equal(loadMarks(root, home).length, 1); // 번호는 그래도 매긴다
});

test('typingReplay가 꺼져 있으면 typing: false', async () => {
  const { home, root, rec, p } = setup({ settings: { typingReplay: false } });
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  assert.equal(plays(rec)[0].typing, false);
});

test('browser가 fallback을 주면 state에 fallbackUrl을 보낸다', async () => {
  const { home, root, rec, p } = setup({ browserResult: { action: 'fallback', url: 'http://127.0.0.1:60001/app' } });
  await drop(home, { file: path.join(root, 'src', 'App.jsx'), after: '<b>Save PDF</b>\n', old: 'Save', neu: 'Save PDF', preview: 'http://localhost:5173/app' });
  await p.scan();
  assert.deepEqual(rec.posts.find(([e]) => e === 'state'), ['state', { fallbackUrl: 'http://127.0.0.1:60001/app' }]);
  assert.equal(p.fallbackUrl(), 'http://127.0.0.1:60001/app');
});

test('current()는 지금 요청의 파일마다 마지막 결과만, 재생 없이(typing: false) 돌려준다', async () => {
  const { home, root, p } = setup();
  const file = path.join(root, 'a.txt');
  const t0 = Date.now();
  await drop(home, { file, after: 'b\n', old: 'a', neu: 'b', ts: t0 });
  await p.scan();
  // 시각을 정해 준다: 같은 밀리초면 파일 이름의 난수가 순서를 정해 번호가 뒤바뀔 수 있다(macOS CI에서 실제로 났음)
  await drop(home, { file, after: 'c\n', old: 'b', neu: 'c', ts: t0 + 1 });
  await drop(home, { file: path.join(root, 'z.txt'), after: 'y\n', old: 'x', neu: 'y', ts: t0 + 2 });
  await p.scan();
  const cur = p.current();
  assert.deepEqual(cur.map((x) => [x.rel, x.after, x.typing]).sort(), [['a.txt', 'c\n', false], ['z.txt', 'y\n', false]]);
  assert.deepEqual(cur.find((x) => x.rel === 'a.txt').marks.map((m) => m.n), [1, 2]);
  fs.unlinkSync(marksFile(root, home));
  p.checkResets();
  assert.deepEqual(p.current(), []);
});

test('기록: 수정이 요청 기록에 남고, 페이지가 보낸 "후" 화면이 그 요청에 붙는다', async () => {
  const { home, root, p } = setup();
  await drop(home, { file: path.join(root, 'src', 'App.jsx'), after: '<b>Save PDF</b>\n', old: 'Save', neu: 'Save PDF', preview: 'http://localhost:5173/' });
  await p.scan();
  const [rec] = H.list(root, home);
  assert.deepEqual(Object.keys(rec.files), ['src/App.jsx']);
  assert.equal(rec.preview, 'http://localhost:5173');
  p.onSnapshot('http://localhost:5173', { kind: 'after', html: '<p>after</p>', path: '/', scrollX: 0, scrollY: 0 });
  const saved = H.find(rec.id, home);
  assert.ok(saved.screens.after);
  const screen = p.getScreen(`${rec.id}/after`);
  assert.equal(screen.snap.html, '<p>after</p>');
  assert.deepEqual(screen.marks.map((m) => m.n), [1]);
  assert.equal(p.getScreen(`${rec.id}/before`), null);
});

test('메시지 크기로 정한다: 한도(250 KiB)를 넘으면 large(결과만), 결과만으로도 넘으면 after도 null — 언제나 256 KiB 미만', async () => {
  const { home, root, rec, p } = setup();
  const ko = `${'가'.repeat(50_000)}\n새\n`; // 약 15만 바이트: 전·후와 재생 단계를 합치면 넘음
  await drop(home, { file: path.join(root, 'ko.txt'), after: ko, old: '옛', neu: '새' });
  const huge = `${'가'.repeat(90_000)}\n새\n`; // 약 27만 바이트: 결과만으로 넘음
  await drop(home, { file: path.join(root, 'huge.txt'), after: huge, old: '옛', neu: '새', ts: Date.now() + 1 });
  await p.scan();
  const [a, b] = plays(rec);
  assert.equal(a.large, true);
  assert.equal(a.after, ko);
  assert.equal(b.large, true);
  assert.equal(b.after, null);
  for (const x of [a, b]) assert.ok(Buffer.byteLength(JSON.stringify(x)) < 256 * 1024);
});

test('새 파일을 통째로 쓰면(Write) 재생 단계까지 합친 크기로 판단한다', async () => {
  const { home, root, rec, p } = setup();
  const file = path.join(root, 'big.js');
  const body = `${'const x = "a";\n'.repeat(7000)}`; // 약 11만 바이트, 전은 빈 파일
  fs.writeFileSync(file, body);
  const ev = { v: 1, agent: 'Claude Code', session: { id: 's', transcript: null }, tool: 'Write', cwd: root, file, edits: null, original: '', patch: null, snapshots: { [file]: body }, preview_url: null, ts: Date.now() };
  writeJsonAtomic(path.join(home, 'inbox', `${String(ev.ts).padStart(13, '0')}-1-9.json`), ev);
  await p.scan();
  const [play] = plays(rec);
  assert.ok(Buffer.byteLength(JSON.stringify(play)) < 256 * 1024);
  assert.equal(play.large, true);
  assert.equal(play.after, body);
});

test('빈 전달 폴더로 먼저 scan해도(워커가 켜질 때) 그다음 이벤트를 재생한다', async () => {
  const { home, root, rec, p } = setup();
  await p.scan(); // 아무것도 없을 때
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  assert.equal(plays(rec).length, 1);
});

test('바뀐 파일이 없는 이벤트 뒤에도 다음 이벤트를 재생한다', async () => {
  const { home, root, rec, p } = setup();
  const ts = Date.now() - 10;
  const empty = { v: 1, agent: 'Claude Code', tool: 'Edit', cwd: root, file: path.join(root, 'gone.txt'), edits: [], snapshots: {}, preview_url: null, ts };
  writeJsonAtomic(path.join(home, 'inbox', `${String(ts).padStart(13, '0')}-1-1.json`), empty);
  await p.scan();
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  assert.equal(plays(rec).length, 1);
});

test('화면 파일이 아닌 수정(.md)은 웹 화면으로 번호를 보내지 않고 패널로만 재생한다', async () => {
  const { home, root, rec, p } = setup();
  await drop(home, { file: path.join(root, 'docs', 'notes.md'), after: '# B\n', old: '# A', neu: '# B' });
  await p.scan();
  assert.equal(plays(rec).length, 1);
  assert.deepEqual(rec.broadcasts, []);
  assert.deepEqual(loadMarks(root, home).map((m) => m.n), [1]); // 번호 자체는 매긴다("1번"으로 말할 수 있게)
});

test('웹 화면에는 화면 파일 번호만 간다: .md(1번) 다음 App.jsx(2번)이면 2번만', async () => {
  const { home, root, rec, p } = setup();
  const now = Date.now();
  await drop(home, { file: path.join(root, 'README.md'), after: 'b\n', old: 'a', neu: 'b', ts: now - 2000 });
  await drop(home, { file: path.join(root, 'src', 'App.jsx'), after: '<b>Save PDF</b>\n', old: 'Save', neu: 'Save PDF', ts: now - 1000 });
  await p.scan();
  assert.equal(rec.broadcasts.length, 1);
  const [[, ev]] = rec.broadcasts;
  assert.deepEqual(ev.marks.map((m) => m.n), [2]);
  assert.deepEqual(ev.flash, [2]);
  assert.deepEqual(webMarks(loadMarks(root, home)).map((m) => m.n), [2]);
});

test('git 하위 폴더를 워크스페이스로 열었으면 브라우저 칸은 그 워크스페이스에, 번호는 git 최상위 기준', async () => {
  const { home, root, rec, p } = setup({ workspaceFor: (file) => (file.startsWith(path.join(root, 'web')) ? path.join(root, 'web') : null) });
  await drop(home, { file: path.join(root, 'web', 'App.jsx'), after: '<b>Save PDF</b>\n', old: 'Save', neu: 'Save PDF', preview: 'http://localhost:5173/' });
  await p.scan();
  assert.equal(plays(rec)[0].workspaceId, path.join(root, 'web'));
  assert.equal(rec.browser[0].root, path.join(root, 'web'));
  assert.deepEqual(rec.ensured, [['http://localhost:5173', root]]);
  assert.equal(plays(rec)[0].rel, 'web/App.jsx');
});

test('세션 폴더 밖 프로젝트의 번호도, 그 세션의 새 질문에서 함께 새 요청이 된다', async () => {
  const { home, root, rec, p } = setup();
  const other = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-other-')));
  execFileSync('git', ['init', '-q', other]);
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await drop(home, { file: path.join(other, 'x.txt'), after: 'y\n', old: 'x', neu: 'y', ts: Date.now() + 1 });
  await p.scan();
  fs.unlinkSync(marksFile(root, home)); // 질문 훅은 세션 cwd(root)의 번호만 지운다
  p.checkResets();
  const resets = rec.posts.filter(([e]) => e === 'replay.reset').map(([, x]) => x.root).sort();
  assert.deepEqual(resets, [root, other].sort());
  assert.equal(fs.existsSync(marksFile(other, home)), false);
  await drop(home, { file: path.join(other, 'x.txt'), after: 'z\n', old: 'y', neu: 'z' });
  await p.scan();
  assert.equal(plays(rec).at(-1).newRequest, true);
  assert.deepEqual(plays(rec).at(-1).marks.map((m) => m.n), [1]);
});

test('파일 경로가 링크(심볼릭 링크·Windows 8.3 짧은 이름)로 와도 실제 경로로 맞춰 rel·번호가 프로젝트 기준과 맞는다', async () => {
  const { home, root, rec, p } = setup();
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-link-')), 'proj');
  fs.symlinkSync(root, link, 'junction'); // Windows는 관리자 권한 없이 되는 junction, 다른 OS는 심볼릭 링크
  await drop(home, { file: path.join(link, 'notes.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  assert.equal(plays(rec)[0].rel, 'notes.txt');
  assert.equal(plays(rec)[0].root, root);
  assert.equal(loadMarks(root, home).length, 1);
});

test('Orca가 알려 준 카드가 cwd보다 먼저다', async () => {
  const { home, root, rec, p } = setup({ workspaceFor: () => 'ws2', deps: { agentWorkspace: async (o) => (o.session === 'S1' ? 'ws1' : null) } });
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b', cwd: root, orca: { session: 'S1', pane: null } });
  await p.scan();
  assert.equal(plays(rec)[0].workspaceId, 'ws1');
});

test('Orca 카드를 못 찾으면 cwd → 파일 순서', async () => {
  const seen = [];
  const { home, root, rec, p } = setup({ workspaceFor: () => 'ws2', deps: { agentWorkspace: async (o) => { seen.push(o); return null; } } });
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b', cwd: root, orca: { session: 'S9', pane: null } });
  await p.scan();
  assert.deepEqual(seen, [{ session: 'S9', pane: null }]);
  assert.equal(plays(rec)[0].workspaceId, 'ws2');
});

test('agentWorkspace가 던져도 cwd → 파일 순서로 이어 간다', async () => {
  const { home, root, rec, p } = setup({ workspaceFor: () => 'ws2', deps: { agentWorkspace: async () => { throw new Error('boom'); } } });
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b', cwd: root, orca: { session: 'S1', pane: null } });
  await p.scan();
  assert.equal(plays(rec)[0].workspaceId, 'ws2');
});

test('이벤트에 orca가 없으면 agentWorkspace를 부르지 않는다', async () => {
  let calls = 0;
  const { home, root, rec, p } = setup({ workspaceFor: () => 'ws2', deps: { agentWorkspace: async () => { calls++; return 'ws1'; } } });
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b', cwd: root });
  await p.scan();
  assert.equal(calls, 0);
  assert.equal(plays(rec)[0].workspaceId, 'ws2');
});

/** Bash 훅이 쓰는 모양의 이벤트(파일당 Write 하나 + bash 묶음 표시). 파일도 after로 쓴다 */
async function dropBash(home, { file, before, after, id = 'b1', count, total, index, ts }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, after);
  const ev = {
    v: 1, agent: 'Claude Code', session: { id: 'sess-1', transcript: null }, tool: 'Write', cwd: path.dirname(file), file,
    edits: null, original: before, patch: null, snapshots: { [file]: after }, preview_url: null, ts,
    bash: { id, command: 'sed -i s/a/b/ *.txt', count, index, ...(total === undefined ? {} : { total }) },
  };
  writeJsonAtomic(path.join(home, 'inbox', `${String(ts).padStart(13, '0')}-1-${Math.floor(Math.random() * 1e6)}.json`), ev);
  return ev;
}

test('Bash 수정 5개 이하: 타이핑 재생, batch 없음', async () => {
  const { home, root, rec, p } = setup();
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) await dropBash(home, { file: path.join(root, `f${i}.txt`), before: 'a\n', after: 'b\n', count: 5, index: i, ts: t0 + i });
  await p.scan();
  const all = plays(rec);
  assert.equal(all.length, 5);
  assert.ok(all.every((x) => x.typing === true && x.batch === null));
});

test('Bash 수정 6개 이상: typing false, batch {id, index, count, total}(total이 없는 이벤트는 count)', async () => {
  const { home, root, rec, p } = setup();
  const t0 = Date.now();
  for (let i = 0; i < 6; i++) await dropBash(home, { file: path.join(root, `f${i}.txt`), before: 'a\n', after: 'b\n', count: 6, index: i, ts: t0 + i });
  await p.scan();
  const all = plays(rec);
  assert.equal(all.length, 6);
  assert.ok(all.every((x) => x.typing === false));
  assert.deepEqual(all[2].batch, { id: 'b1', index: 2, count: 6, total: 6 });
});

test('Bash 수정이 상한에 걸렸으면 batch.total에 찾은 파일 수가 실린다', async () => {
  const { home, root, rec, p } = setup();
  const t0 = Date.now();
  for (let i = 0; i < 6; i++) await dropBash(home, { file: path.join(root, `f${i}.txt`), before: 'a\n', after: 'b\n', count: 6, total: 1000, index: i, ts: t0 + i });
  await p.scan();
  assert.deepEqual(plays(rec)[0].batch, { id: 'b1', index: 0, count: 6, total: 1000 });
});

test('Edit 같은 Bash 아닌 재생은 batch가 null', async () => {
  const { home, root, rec, p } = setup();
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b' });
  await p.scan();
  assert.equal(plays(rec)[0].batch, null);
});

test('Bash 이벤트의 전을 모르면(original: null) 결과만: 재생 단계·번호 없이, 요청 기록에도 남기지 않는다', async () => {
  const { home, root, rec, p } = setup();
  const file = path.join(root, 'package-lock.json');
  const after = '{\n  "lockfileVersion": 3\n}\n';
  await dropBash(home, { file, before: null, after, count: 1, index: 0, ts: Date.now() });
  await p.scan();
  const [play] = plays(rec);
  assert.equal(plays(rec).length, 1);
  assert.deepEqual([play.before, play.after, play.ops, play.marks], [after, after, [], []]);
  assert.equal(loadMarks(root, home).length, 0);
  assert.deepEqual(H.list(root, home), []); // 전이 빈 글인 "새 파일"로 기록되면 되돌리기가 파일을 비운다
});

test('Bash 이벤트의 후 내용이 마지막으로 보여 준 내용과 같으면 건너뛴다(동시 실행 중복)', async () => {
  const { home, root, rec, p } = setup();
  const file = path.join(root, 'a.txt');
  const t0 = Date.now();
  await dropBash(home, { file, before: 'a\n', after: 'b\n', id: 'b1', count: 1, index: 0, ts: t0 });
  await dropBash(home, { file, before: 'a\n', after: 'b\n', id: 'b2', count: 1, index: 0, ts: t0 + 1 });
  await p.scan();
  assert.equal(plays(rec).length, 1);
  assert.equal(loadMarks(root, home).length, 1);
});
