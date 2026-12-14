// 요청 기록(lib/history.js, history.js) 테스트: 임시 폴더와 임시 git 저장소에서 확인한다. macOS·Windows·Linux 공통.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const H = require('../lib/history');
const { projectRoot } = require('../lib/marks');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' }).trim();
const DAY = 86_400_000;

/** 임시 홈 + git 프로젝트 하나 */
function setup() {
  const home = tmp('alv-hist-home-');
  const dir = tmp('alv-hist-proj-');
  git(dir, 'init', '-q');
  // 확장·찾기 명령과 같은 함수로 프로젝트 경로를 정한다(Windows의 짧은 이름 RUNNER~1 과 긴 이름을 맞춤)
  const root = projectRoot(dir);
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'App.jsx'), 'a\nb\nc\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'first');
  return { home, root, file: path.join(root, 'src', 'App.jsx') };
}
const blobCount = (home, root) => {
  const dir = path.join(H.projectDir(root, home), 'blobs');
  return fs.existsSync(dir) ? fs.readdirSync(dir).reduce((n, d) => n + fs.readdirSync(path.join(dir, d)).length, 0) : 0;
};

test('gitBlobId: git hash-object와 같은 지문', () => {
  for (const text of ['', 'hello\n', '한글 내용\nline 2\n']) {
    const want = execFileSync('git', ['hash-object', '--stdin'], { input: text, encoding: 'utf8' }).trim();
    assert.strictEqual(H.gitBlobId(text), want);
  }
});

test('countLines: 늘어난·줄어든 줄 수', () => {
  assert.deepStrictEqual(H.countLines('a\nb\nc\n', 'a\nB\nc\nd\n'), { added: 2, removed: 1 });
  assert.deepStrictEqual(H.countLines('same\n', 'same\n'), { added: 0, removed: 0 });
});

test('Recorder: 한 요청 안 같은 파일은 처음 전·마지막 후로 합치고, 같은 내용은 한 번만 저장한다', () => {
  const { home, root, file } = setup();
  const r = new H.Recorder({ home });
  const session = { id: 's1', transcript: null };
  r.record({ root, agent: 'Claude Code', session, file, before: 'a\nb\nc\n', after: 'a\nB\nc\n', marks: [{ n: 1, line: 2, endLine: 2, label: 'B' }], ts: 1000 });
  const rec = r.record({ root, agent: 'Claude Code', session, file, before: 'a\nB\nc\n', after: 'a\nB\nc\nd\n', marks: [{ n: 2, line: 4, endLine: 4, label: 'd' }], ts: 2000 });
  const f = rec.files['src/App.jsx'];
  assert.strictEqual(H.readBlob(H.projectDir(root, home), f.before), 'a\nb\nc\n');
  assert.strictEqual(H.readBlob(H.projectDir(root, home), f.after), 'a\nB\nc\nd\n');
  assert.deepStrictEqual([f.added, f.removed], [2, 1]);
  assert.deepStrictEqual(f.marks.map((m) => m.n), [1, 2]);
  assert.strictEqual(rec.base, git(root, 'rev-parse', 'HEAD'));
  assert.strictEqual(blobCount(home, root), 3, '전·중간·후 세 가지 내용만');
  assert.strictEqual(H.list(root, home).length, 1);

  // 다른 세션은 다른 요청, 새 질문(close) 뒤에는 새 요청
  r.record({ root, agent: 'Codex', session: { id: 's2' }, file, before: 'a\nB\nc\nd\n', after: 'x\n', marks: [], ts: 3000 });
  r.close(root);
  r.record({ root, agent: 'Claude Code', session, file, before: 'x\n', after: 'y\n', marks: [], ts: 4000 });
  const all = H.list(root, home);
  assert.deepStrictEqual(all.map((x) => x.startedAt), [4000, 3000, 1000], '최근 것부터');
  assert.strictEqual(blobCount(home, root), 5, "'a\\nB\\nc\\nd\\n'과 'x\\n'은 다시 저장하지 않음");
});

test('prune: 프로젝트마다 최근 N개·N일만 남기고, 안 쓰이는 내용 파일을 지운다', () => {
  const { home, root, file } = setup();
  const r = new H.Recorder({ home });
  const now = 100 * DAY;
  const at = [now - 20 * DAY, now - 3 * DAY, now - 2 * DAY, now - DAY];
  at.forEach((ts, i) => {
    r.record({ root, agent: 'Claude Code', session: { id: `s${i}` }, file, before: `v${i}\n`, after: `v${i + 1}\n`, marks: [], ts });
    r.close(root);
  });
  // 남을 요청에 붙인 화면은 지우지 않는다
  const kept = H.list(root, home)[0];
  r.setScreen(kept, 'after', H.putBlob(H.projectDir(root, home), '{"html":"<p>screen</p>"}'));
  assert.strictEqual(H.prune(root, { maxRequests: 2, days: 15, now, home }), 2, '20일 지난 것 1개 + 개수 넘은 것 1개');
  assert.deepStrictEqual(H.list(root, home).map((x) => x.startedAt), [at[3], at[2]]);
  assert.strictEqual(blobCount(home, root), 4, 'v2·v3·v4와 화면 하나만 남음');
  // 다 지워지면 프로젝트 폴더도 지운다
  assert.strictEqual(H.pruneAll({ maxRequests: 100, days: 0.5, now, home }), 2);
  assert.ok(!fs.existsSync(H.projectDir(root, home)));
});

test('findCommit: 그 요청의 후 내용이 들어간 커밋을 내용 지문으로 찾는다', async () => {
  const { home, root, file } = setup();
  const r = new H.Recorder({ home });
  const rec = r.record({ root, agent: 'Claude Code', session: { id: 's' }, file, before: 'a\nb\nc\n', after: 'a\nNEW\nc\n', marks: [], ts: 1000 });
  fs.writeFileSync(file, 'a\nNEW\nc\n');
  assert.strictEqual(await H.resolveCommits(rec, home), 0, '아직 커밋 전');
  git(root, 'commit', '-qam', 'change title');
  assert.strictEqual(await H.resolveCommits(rec, home), 1);
  assert.strictEqual(rec.commits['src/App.jsx'].subject, 'change title');
  assert.strictEqual(rec.commits['src/App.jsx'].hash, git(root, 'rev-parse', 'HEAD'));
  assert.strictEqual(H.list(root, home)[0].commits['src/App.jsx'].subject, 'change title', '찾은 커밋은 기록에 남긴다');

  // 옛 내용으로 되돌린 요청은, 그 내용이 들어 있던 옛 커밋(요청 전)에 엮지 않는다
  r.close(root);
  const back = r.record({ root, agent: 'Claude Code', session: { id: 's' }, file, before: 'a\nNEW\nc\n', after: 'a\nb\nc\n', marks: [], ts: 2000 });
  fs.writeFileSync(file, 'a\nb\nc\n');
  assert.strictEqual(await H.resolveCommits(back, home), 0, "'first' 커밋에 잘못 엮이지 않음");
  git(root, 'commit', '-qam', 'revert title');
  assert.strictEqual(await H.resolveCommits(back, home), 1);
  assert.strictEqual(back.commits['src/App.jsx'].subject, 'revert title');
});

test('sessionName: Claude Code는 대화 파일의 마지막 제목, Codex는 세션 목록에서 읽는다', () => {
  const dir = tmp('alv-sess-');
  const tr = path.join(dir, 't.jsonl');
  const filler = Array.from({ length: 3000 }, (_, i) => JSON.stringify({ type: 'user', i, text: 'x'.repeat(50) }));
  fs.writeFileSync(tr, [JSON.stringify({ type: 'custom-title', customTitle: '옛 이름' }), ...filler, JSON.stringify({ type: 'custom-title', customTitle: '결제 버튼 다듬기' }), ...filler].join('\n'));
  assert.strictEqual(H.sessionName({ agent: 'Claude Code', session: { id: 'a', transcript: tr } }), '결제 버튼 다듬기');
  const tr2 = path.join(dir, 't2.jsonl');
  fs.writeFileSync(tr2, `${JSON.stringify({ type: 'summary', summary: '요약 제목' })}\n${filler.join('\n')}\n`);
  assert.strictEqual(H.sessionName({ agent: 'Claude Code', session: { id: 'b', transcript: tr2 } }), '요약 제목');
  assert.strictEqual(H.sessionName({ agent: 'Claude Code', session: { id: 'c', transcript: path.join(dir, 'none.jsonl') } }), null);

  const codexHome = path.join(dir, 'codex');
  fs.mkdirSync(codexHome);
  fs.writeFileSync(path.join(codexHome, 'session_index.jsonl'), [
    { id: 'x1', thread_name: '처음 이름' }, { id: 'x2', thread_name: '다른 세션' }, { id: 'x1', thread_name: '장바구니 개수 표시' },
  ].map((o) => JSON.stringify(o)).join('\n'));
  assert.strictEqual(H.sessionName({ agent: 'Codex', session: { id: 'x1' } }, { CODEX_HOME: codexHome }), '장바구니 개수 표시');
  assert.strictEqual(H.sessionName({ agent: 'Codex', session: { id: 'zz' } }, { CODEX_HOME: codexHome }), null);
});

test('찾기 명령(history.js): list·search·show', async () => {
  const { home, root, file } = setup();
  const dir = tmp('alv-cli-');
  const tr = path.join(dir, 't.jsonl');
  fs.writeFileSync(tr, JSON.stringify({ type: 'custom-title', customTitle: '결제 버튼 다듬기' }));
  const r = new H.Recorder({ home });
  const rec = r.record({ root, agent: 'Claude Code', session: { id: 's', transcript: tr }, file, before: 'a\nb\nc\n', after: 'a\n결제하기\nc\n', marks: [{ n: 1, line: 2, endLine: 2, label: '결제하기' }], ts: Date.now() });
  r.close(root);
  r.record({ root, agent: 'Codex', session: { id: 'o' }, file, before: 'a\n결제하기\nc\n', after: 'z\n', marks: [], ts: Date.now() + 1 });

  const cli = (...args) => {
    const out = spawnSync(process.execPath, [path.join(__dirname, '..', 'history.js'), ...args], {
      cwd: path.join(root, 'src'), env: { ...process.env, AGENT_LIVE_VIEW_HOME: home }, encoding: 'utf8',
    });
    assert.strictEqual(out.status, 0, out.stderr);
    return out.stdout;
  };
  const list = cli('list');
  assert.match(list, /결제 버튼 다듬기/);
  assert.match(list, /src\/App\.jsx \+1 -1/);
  assert.strictEqual(list.indexOf('Codex') < list.indexOf('결제 버튼 다듬기'), true, '최근 것부터');

  const found = cli('search', '결제', '버튼');
  assert.match(found, new RegExp(rec.id));
  assert.doesNotMatch(found, /Codex/);

  const shown = cli('show', rec.id);
  assert.match(shown, /^-b$/m);
  assert.match(shown, /^\+결제하기$/m);
  assert.match(shown, /uncommitted|커밋 전/);
});

test('보여 주기 도우미: 시각과 요청 합계', () => {
  assert.match(H.fmtTime(Date.now()), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.deepStrictEqual(H.totals({ files: { a: { added: 2, removed: 1 }, b: { added: 3, removed: 0 } } }), { files: 2, added: 5, removed: 1 });
  assert.deepStrictEqual(H.totals({}), { files: 0, added: 0, removed: 0 });
});
