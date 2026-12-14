// Tests for box numbers, mapping changes to screen elements, and the prompt hook
// Run: node --test "agent-live-view/test/*.test.js" (from the repo root)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { diffOps } = require('../lib/replay');
const {
  extractNumbers, describeOp, formatContext, marksFile, loadMarks, saveMarks, resetMarks, loadPrefs, savePrefs,
} = require('../lib/marks');

const opsOf = (b, a) => diffOps(b, a);

test('extractNumbers: finds "N번" and circled numbers, deduped and in order', () => {
  assert.deepEqual(extractNumbers('2번 주황색으로 바꿔줘'), [2]);
  assert.deepEqual(extractNumbers('1번이랑 3 번, 그리고 1번 다시'), [1, 3]);
  assert.deepEqual(extractNumbers('② 글자 키워줘'), [2]);
  assert.deepEqual(extractNumbers('10분 뒤에 2층 버튼'), []);
  assert.deepEqual(extractNumbers(''), []);
});

test('extractNumbers: also understands "#N" (English), but not hex colors', () => {
  assert.deepEqual(extractNumbers('Make #2 orange'), [2]);
  assert.deepEqual(extractNumbers('#1 and # 3 look off, fix #1 first'), [1, 3]);
  assert.deepEqual(extractNumbers('use #2a2a2a or #123456 here'), []);
  assert.deepEqual(extractNumbers('#2 이랑 3번'), [2, 3]);
});

test('describeOp: a CSS change finds the selector of the rule it sits in', () => {
  const before = '.a {\n  color: red;\n}\n.page-bar-name {\n  font-weight: 600;\n}\n';
  const after = before.replace('600', '700');
  const [op] = opsOf(before, after);
  const m = describeOp('/p/src/styles.css', after, op);
  assert.equal(m.line, 5);
  assert.deepEqual(m.selectors, ['.page-bar-name']);
  assert.deepEqual(m.texts, []);
  assert.equal(m.label, '.page-bar-name');
});

test('describeOp: CSS inside @media uses the inner rule selector', () => {
  const before = '@media print {\n  .print-button { display: block; }\n}\n';
  const after = before.replace('block', 'none');
  const m = describeOp('/p/a.css', after, opsOf(before, after)[0]);
  assert.deepEqual(m.selectors, ['.print-button']);
});

test('describeOp: a JSX text change finds the new visible text and the className', () => {
  const before = 'x\n        <span className="page-bar-name">홍길동</span>\ny\n';
  const after = before.replace('홍길동<', '홍길동 · 훅 테스트<');
  const m = describeOp('/p/src/App.jsx', after, opsOf(before, after)[0]);
  assert.equal(m.line, 2);
  assert.deepEqual(m.texts, ['홍길동 · 훅 테스트', '· 훅 테스트'], 'whole line text first, then the inserted fragment');
  assert.deepEqual(m.selectors, ['.page-bar-name']);
  assert.equal(m.label, '홍길동 · 훅 테스트');
});

test('describeOp: a short inserted fragment ("저장") also searches with the whole line text', () => {
  const before = '<button>\n  PDF\n</button>\n';
  const after = '<button>\n  PDF 저장\n</button>\n';
  const m = describeOp('/p/App.jsx', after, opsOf(before, after)[0]);
  assert.deepEqual(m.texts, ['PDF 저장', '저장']);
});

test('describeOp: a deletion uses the class of the line it happened on', () => {
  const before = '<span className="page-bar-name">홍길동 · 훅 테스트</span>\n';
  const after = '<span className="page-bar-name">홍길동</span>\n';
  const m = describeOp('/p/App.jsx', after, opsOf(before, after)[0]);
  assert.deepEqual(m.texts, []);
  assert.deepEqual(m.selectors, ['.page-bar-name']);
});

test('describeOp: several classes and special characters become a safe selector', () => {
  const before = '<button class="btn">a</button>\n';
  const after = '<button class="btn md:px-4 primary">a</button>\n';
  const m = describeOp('/p/index.html', after, opsOf(before, after)[0]);
  assert.deepEqual(m.selectors, ['.btn.md\\:px-4.primary']);
});

test('describeOp: a logic-only change gets the file:line label and no screen targets', () => {
  const before = 'const n = 1;\n';
  const after = 'const n = 2;\n';
  const m = describeOp('/p/src/util.js', after, opsOf(before, after)[0]);
  assert.deepEqual(m.selectors, []);
  assert.deepEqual(m.texts, []);
  assert.equal(m.label, 'util.js:1');
});

test('formatContext: turns only the numbers asked for into context the agent can read', () => {
  const marks = [
    { n: 1, agent: 'Claude Code', file: '/p/src/App.jsx', line: 298, endLine: 298, label: '· 훅 테스트', selectors: ['.page-bar-name'], texts: ['· 훅 테스트'] },
    { n: 2, agent: 'Claude Code', file: '/p/src/styles.css', line: 84, endLine: 86, label: '.print-button', selectors: ['.print-button'], texts: [] },
  ];
  const ctx = formatContext(marks, [2], '/p');
  assert.match(ctx, /#2 = src\/styles\.css lines 84-86/);
  assert.match(ctx, /\.print-button/);
  assert.doesNotMatch(ctx, /App\.jsx/);
  assert.equal(formatContext(marks, [9], '/p'), '');
});

test('saveMarks/loadMarks/resetMarks: stores per project, and reset clears it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-'));
  const f = marksFile('/p/root', home);
  assert.equal(path.dirname(f), path.join(home, 'marks'));
  assert.deepEqual(loadMarks('/p/root', home), []);
  saveMarks('/p/root', [{ n: 1 }], home);
  assert.deepEqual(loadMarks('/p/root', home), [{ n: 1 }]);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(home, 'marks')).mode & 0o777, 0o700); // Windows는 권한 비트가 없음
  resetMarks('/p/root', home);
  assert.deepEqual(loadMarks('/p/root', home), []);
  fs.rmSync(home, { recursive: true });
});

// ── prompt hook (prompt-hook.js) ──
const HOOK = path.join(__dirname, '..', 'prompt-hook.js');
function runHook(input, home) {
  return execFileSync(process.execPath, [HOOK], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: { PATH: process.env.PATH, HOME: os.homedir(), AGENT_LIVE_VIEW_HOME: home },
    encoding: 'utf8',
  });
}

test('prompt hook: adds details for the number mentioned and resets the numbers', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-'));
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proj-')));
  saveMarks(proj, [{ n: 1, agent: 'Claude Code', file: `${proj}/src/App.jsx`, line: 3, endLine: 3, label: '제목', selectors: ['.t'], texts: ['제목'] }], home);
  const out = runHook({ cwd: proj, prompt: '1번 더 크게 해줘', hook_event_name: 'UserPromptSubmit' }, home);
  const json = JSON.parse(out);
  assert.equal(json.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(json.hookSpecificOutput.additionalContext, /#1 = src\/App\.jsx line 3/);
  assert.deepEqual(loadMarks(proj, home), [], 'numbers start over with the next request');
  fs.rmSync(home, { recursive: true }); fs.rmSync(proj, { recursive: true });
});

test('prompt hook: no number means no output, but the numbers still reset', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-'));
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proj-')));
  saveMarks(proj, [{ n: 1, file: `${proj}/a.js`, line: 1, endLine: 1, label: 'a', selectors: [], texts: [] }], home);
  assert.equal(runHook({ cwd: proj, prompt: '테스트 돌려줘' }, home), '');
  assert.deepEqual(loadMarks(proj, home), []);
  fs.rmSync(home, { recursive: true }); fs.rmSync(proj, { recursive: true });
});

test('prompt hook: broken input still exits quietly', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-'));
  assert.equal(runHook('not json', home), '');
  fs.rmSync(home, { recursive: true });
});

test('prefs: the extension saves its switches for the hooks; missing file means everything on', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-'));
  assert.deepEqual(loadPrefs(home), {}, 'no file yet: nothing is switched off');
  savePrefs({ numberReferences: false }, home);
  assert.deepEqual(loadPrefs(home), { numberReferences: false });
  fs.rmSync(home, { recursive: true });
});

test('prompt hook: with "number references" off, says nothing even for "#1", but still resets', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-'));
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proj-')));
  saveMarks(proj, [{ n: 1, file: `${proj}/a.js`, line: 1, endLine: 1, label: 'a', selectors: [], texts: [] }], home);
  savePrefs({ numberReferences: false }, home);
  assert.equal(runHook({ cwd: proj, prompt: 'Make #1 bigger' }, home), '');
  assert.deepEqual(loadMarks(proj, home), [], 'numbers still start over with the next request');
  fs.rmSync(home, { recursive: true }); fs.rmSync(proj, { recursive: true });
});
