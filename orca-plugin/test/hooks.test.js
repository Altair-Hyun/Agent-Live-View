// Orca 훅 스크립트(수정·질문·기록 찾기): Orca가 띄운 에이전트일 때만, Orca 홈만 쓴다. 무엇이 실패해도 exit 0.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { writeEvent } = require('../hooks/orca-edit-hook');
const { handle } = require('../hooks/orca-bash-hook');
const { markAlive, saveMarks, marksFile } = require('../shared/lib/marks');
const { Recorder } = require('../shared/lib/history');

const HOOKS = path.join(__dirname, '..', 'hooks');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const ORCA = { ORCA_APP_VERSION: '1.4.310', CLAUDE_CODE_ENTRYPOINT: 'orca' };

/** 부모 환경에서 우리 변수를 빼고 새로 넣어 자식 훅을 실행한다 */
function run(script, input, env, cwd) {
  const base = { ...process.env };
  for (const k of ['ORCA_APP_VERSION', 'CLAUDE_CODE_ENTRYPOINT', 'AGENT_LIVE_VIEW_HOME', 'ORCA_LIVE_VIEW_HOME', 'AGENT_LIVE_VIEW_DISABLE', 'TERM_PROGRAM', 'VSCODE_IPC_HOOK_CLI']) delete base[k];
  return spawnSync(process.execPath, [path.join(HOOKS, script), ...(Array.isArray(input) ? input : [])], {
    input: Array.isArray(input) ? '' : input, env: { ...base, ...env }, cwd, encoding: 'utf8', timeout: 20000,
  });
}

function editInput(file, cwd) {
  return { tool_name: 'Edit', cwd, session_id: 's1', tool_input: { file_path: file, old_string: 'hello', new_string: 'hi' } };
}

test('수정 훅: Orca 환경이고 워커 표시가 있으면 Orca inbox에 v1 이벤트를 쓴다', async () => {
  const home = tmp('alv-oh-'), proj = tmp('alv-proj-');
  const file = path.join(proj, 'notes.txt');
  fs.writeFileSync(file, 'hi world\n');
  const stop = markAlive(home);
  try {
    const f = await writeEvent(editInput(file, proj), { env: { ...ORCA }, home });
    assert.equal(path.dirname(f), path.join(home, 'inbox'));
    assert.match(path.basename(f), /^\d{13}-\d+-\d+\.json$/);
    const ev = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(ev.v, 1);
    assert.equal(ev.agent, 'Claude Code');
    assert.equal(ev.snapshots[file], 'hi world\n');
    assert.deepEqual(ev.edits, [{ old: 'hello', new: 'hi' }]);
  } finally { stop(); }
});

test('수정 훅: 이벤트에 orca 식별자를 붙인다', async () => {
  const home = tmp('alv-oh-'), proj = tmp('alv-proj-');
  const file = path.join(proj, 'notes.txt');
  fs.writeFileSync(file, 'hi world\n');
  const stop = markAlive(home);
  try {
    const f = await writeEvent(editInput(file, proj), { env: { ...ORCA, ORCA_AGENT_SESSION_ID: 'S1' }, home });
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')).orca, { session: 'S1', pane: null });
  } finally { stop(); }
});

test('수정 훅: Orca 환경이 아니면(VS Code 터미널) 아무것도 쓰지 않는다', async () => {
  const home = tmp('alv-oh-'), proj = tmp('alv-proj-');
  const file = path.join(proj, 'notes.txt');
  fs.writeFileSync(file, 'hi\n');
  const stop = markAlive(home);
  try {
    assert.equal(await writeEvent(editInput(file, proj), { env: { TERM_PROGRAM: 'vscode', VSCODE_IPC_HOOK_CLI: '/x' }, home }), null);
    assert.equal(fs.existsSync(path.join(home, 'inbox')), false);
  } finally { stop(); }
});

test('수정 훅: 워커 표시가 없으면 아무것도 쓰지 않는다', async () => {
  const home = tmp('alv-oh-'), proj = tmp('alv-proj-');
  const file = path.join(proj, 'notes.txt');
  fs.writeFileSync(file, 'hi\n');
  assert.equal(await writeEvent(editInput(file, proj), { env: { ...ORCA }, home }), null);
  assert.equal(fs.existsSync(path.join(home, 'inbox')), false);
});

test('수정 훅: AGENT_LIVE_VIEW_DISABLE=1이면 쓰지 않는다', async () => {
  const home = tmp('alv-oh-'), proj = tmp('alv-proj-');
  const file = path.join(proj, 'notes.txt');
  fs.writeFileSync(file, 'hi\n');
  const stop = markAlive(home);
  try {
    assert.equal(await writeEvent(editInput(file, proj), { env: { ...ORCA, AGENT_LIVE_VIEW_DISABLE: '1' }, home }), null);
  } finally { stop(); }
});

test('수정 훅: 깨진 stdin이어도 exit 0, 출력 없음', () => {
  const home = tmp('alv-oh-');
  const r = run('orca-edit-hook.js', 'not json', { ...ORCA, ORCA_LIVE_VIEW_HOME: home });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
});

function seedMark(home) {
  const proj = tmp('alv-proj-');
  const root = fs.realpathSync(proj);
  saveMarks(root, [{
    n: 2, file: path.join(root, 'src', 'App.jsx'), line: 5, endLine: 5, selectors: ['.btn'], texts: ['Save PDF'], agent: 'Claude Code',
  }], home);
  return { proj, root };
}

test('질문 훅: Orca 홈의 #2로 문맥을 붙이고 번호 파일을 지운다', () => {
  const home = tmp('alv-oh-');
  const { proj, root } = seedMark(home);
  const r = run('orca-prompt-hook.js', JSON.stringify({ cwd: proj, prompt: '2번 더 크게' }), { ...ORCA, ORCA_LIVE_VIEW_HOME: home });
  assert.equal(r.status, 0);
  const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  assert.match(ctx, /#2 = src\/App\.jsx line 5 \(\.btn\) — on-screen text 'Save PDF'/);
  assert.equal(fs.existsSync(marksFile(root, home)), false);
});

test('질문 훅: Orca 환경이 아니면 출력도 없고 번호 파일도 그대로', () => {
  const home = tmp('alv-oh-');
  const { proj, root } = seedMark(home);
  const r = run('orca-prompt-hook.js', JSON.stringify({ cwd: proj, prompt: '2번 더 크게' }), { TERM_PROGRAM: 'vscode', ORCA_LIVE_VIEW_HOME: home });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(fs.existsSync(marksFile(root, home)), true);
});

test('질문 훅: VS Code 홈(AGENT_LIVE_VIEW_HOME)에만 번호가 있으면 출력 없고 그 번호도 그대로', () => {
  const vsHome = tmp('alv-vs-'), home = tmp('alv-oh-');
  const { proj, root } = seedMark(vsHome);
  const r = run('orca-prompt-hook.js', JSON.stringify({ cwd: proj, prompt: '#2 키워 줘' }), { ...ORCA, AGENT_LIVE_VIEW_HOME: vsHome, ORCA_LIVE_VIEW_HOME: home });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(fs.existsSync(marksFile(root, vsHome)), true);
});

test('기록 찾기: Orca 홈의 요청을 list로 보여 준다', () => {
  const home = tmp('alv-oh-'), proj = tmp('alv-proj-');
  const root = fs.realpathSync(proj);
  new Recorder({ home }).record({
    root, agent: 'Claude Code', session: { id: null, transcript: null }, file: path.join(root, 'src', 'Toolbar.jsx'), before: 'a\n', after: 'b\n',
  });
  const r = run('orca-history.js', ['list'], { ORCA_LIVE_VIEW_HOME: home }, proj);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /src\/Toolbar\.jsx \+1 -1/);
});

// ── Bash 훅 ──
const bashInput = (event, cwd, command, id = 'toolu_1') =>
  ({ hook_event_name: event, tool_name: 'Bash', tool_use_id: id, session_id: 's1', cwd, tool_input: { command } });
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: ['ignore', 'pipe', 'ignore'] });
/** home(워커 표시·workspaces.json) + 임시 git 레포(a.txt='a\n') */
function bashSetup({ trust = true, files = ['a.txt'] } = {}) {
  const home = tmp('alv-bh-');
  const repo = fs.realpathSync(tmp('alv-bash-repo-'));
  git(repo, 'init', '-q');
  for (const f of files) fs.writeFileSync(path.join(repo, f), `${f[0]}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  if (trust) fs.writeFileSync(path.join(home, 'workspaces.json'), JSON.stringify({ v: 1, paths: [repo] }));
  const stop = markAlive(home);
  const env = { ...ORCA, ORCA_AGENT_SESSION_ID: 'S1' };
  return { home, repo, stop, env, opt: { env, home } };
}
const inboxEvents = (home) => fs.readdirSync(path.join(home, 'inbox')).filter((n) => n.endsWith('.json')).sort()
  .map((n) => JSON.parse(fs.readFileSync(path.join(home, 'inbox', n), 'utf8')));

test('Bash 훅: Pre → 명령 → Post면 바뀐 파일마다 Write 이벤트, 스냅숏은 지운다', async () => {
  const { home, repo, stop, opt } = bashSetup();
  try {
    const cmd = 'echo b > a.txt';
    const pre = await handle(bashInput('PreToolUse', repo, cmd), opt);
    assert.equal(pre.length, 1);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'b\n');
    const out = await handle(bashInput('PostToolUse', repo, cmd), opt);
    assert.equal(out.length, 1);
    const [ev] = inboxEvents(home);
    assert.equal(ev.tool, 'Write');
    assert.equal(ev.original, 'a\n');
    assert.equal(ev.snapshots[ev.file], 'b\n');
    assert.equal(path.basename(ev.file), 'a.txt');
    assert.deepEqual(ev.bash, { id: 'toolu_1', command: cmd, count: 1, total: 1, index: 0 });
    assert.deepEqual(ev.orca, { session: 'S1', pane: null });
    assert.deepEqual(fs.readdirSync(path.join(home, 'bash')), []);
  } finally { stop(); }
});

test('Bash 훅: PostToolUseFailure도 같은 처리', async () => {
  const { home, repo, stop, opt } = bashSetup();
  try {
    const cmd = 'echo b > a.txt; false';
    await handle(bashInput('PreToolUse', repo, cmd), opt);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'b\n');
    const out = await handle(bashInput('PostToolUseFailure', repo, cmd), opt);
    assert.equal(out.length, 1);
    const ev = inboxEvents(home)[0];
    assert.equal(ev.snapshots[ev.file], 'b\n');
    assert.deepEqual(fs.readdirSync(path.join(home, 'bash')), []);
  } finally { stop(); }
});

test('Bash 훅: Pre 없이 온 Post는 아무것도 쓰지 않는다', async () => {
  const { home, repo, stop, opt } = bashSetup();
  try {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'b\n');
    assert.deepEqual(await handle(bashInput('PostToolUse', repo, 'echo b > a.txt'), opt), []);
    assert.equal(fs.existsSync(path.join(home, 'inbox')) ? inboxEvents(home).length : 0, 0);
  } finally { stop(); }
});

test('Bash 훅: 워커 표시가 없거나 Orca가 아니면 Pre도 쓰지 않는다', async () => {
  const { home, repo, stop, env } = bashSetup();
  try {
    assert.deepEqual(await handle(bashInput('PreToolUse', repo, 'ls'), { env: { CLAUDE_CODE_ENTRYPOINT: 'orca' }, home }), []);
    assert.deepEqual(await handle(bashInput('PreToolUse', repo, 'ls'), { env: { ...env, AGENT_LIVE_VIEW_DISABLE: '1' }, home }), []);
    assert.deepEqual(await handle({ ...bashInput('PreToolUse', repo, 'ls'), tool_name: 'Read' }, { env, home }), []);
    stop();
    assert.deepEqual(await handle(bashInput('PreToolUse', repo, 'ls'), { env, home }), []);
    assert.equal(fs.existsSync(path.join(home, 'bash')), false);
  } finally { stop(); }
});

test('Bash 훅: 10분 넘은 스냅숏은 다음 Pre가 지운다', async () => {
  const { home, repo, stop, opt } = bashSetup();
  try {
    const dir = path.join(home, 'bash');
    fs.mkdirSync(dir, { recursive: true });
    const old = path.join(dir, 'old.json');
    const fresh = path.join(dir, 'fresh.json');
    fs.writeFileSync(old, '{}');
    fs.writeFileSync(fresh, '{}');
    const t = new Date(Date.now() - 11 * 60 * 1000);
    fs.utimesSync(old, t, t);
    await handle(bashInput('PreToolUse', repo, 'ls'), opt);
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(fresh), true);
  } finally { stop(); }
});

test('Bash 훅: 파일 셋이면 ts가 index만큼 늘고 count는 3', async () => {
  const { home, repo, stop, opt } = bashSetup({ files: ['a.txt', 'b.txt', 'c.txt'] });
  try {
    const cmd = 'sed -i.bak s/x/y/ a.txt b.txt c.txt';
    await handle(bashInput('PreToolUse', repo, cmd), opt);
    for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(repo, f), 'new\n');
    const out = await handle(bashInput('PostToolUse', repo, cmd), { ...opt, now: () => 1000 });
    assert.equal(out.length, 3);
    const evs = inboxEvents(home);
    assert.deepEqual(evs.map((e) => e.ts), [1000, 1001, 1002]);
    assert.deepEqual(evs.map((e) => e.bash.index), [0, 1, 2]);
    assert.ok(evs.every((e) => e.bash.count === 3));
  } finally { stop(); }
});

test('Bash 훅: 한 명령이 새 파일 1,000개를 만들면 이벤트는 200개, 모두 count 200·total 1,000이고 Post는 빨리 끝난다', async () => {
  const { home, repo, stop, opt } = bashSetup();
  try {
    const cmd = 'python gen.py';
    await handle(bashInput('PreToolUse', repo, cmd), opt);
    fs.mkdirSync(path.join(repo, 'out'));
    for (let i = 0; i < 1000; i++) fs.writeFileSync(path.join(repo, 'out', `f${String(i).padStart(4, '0')}.txt`), `${i}\n`);
    const t0 = Date.now();
    const out = await handle(bashInput('PostToolUse', repo, cmd), opt);
    assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
    assert.equal(out.length, 200);
    const evs = inboxEvents(home);
    assert.equal(evs.length, 200);
    assert.ok(evs.every((e) => e.bash.count === 200 && e.bash.total === 1000));
    assert.deepEqual(evs.map((e) => e.bash.index), [...Array(200).keys()]);
  } finally { stop(); }
});

test('Bash 훅 스크립트: 깨진 stdin이어도 출력 없이 exit 0', () => {
  const r = run('orca-bash-hook.js', '{bad', ORCA);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
});

test('Bash 훅: workspaces.json에 없는 레포는 git을 부르지 않고, 이름이 나온 파일과 훑어서 찾은 파일을 낸다', async () => {
  const { home, repo, stop, opt } = bashSetup({ trust: false, files: ['a.txt', 'b.txt'] });
  try {
    const cmd = 'sed -i.bak s/a/z/ ./a.txt';
    await handle(bashInput('PreToolUse', repo, cmd), opt);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'zz\n'); // loose는 크기·시각으로 거르니 크기도 바꾼다
    fs.writeFileSync(path.join(repo, 'b.txt'), 'z\n'); // 이름이 안 나온 파일
    const out = await handle(bashInput('PostToolUse', repo, cmd), opt);
    assert.equal(out.length, 2);
    assert.deepEqual(inboxEvents(home).map((e) => path.basename(e.file)), ['a.txt', 'b.txt']);
  } finally { stop(); }
});

test('Bash 훅: 복사한 훅 폴더에서 Pre/Post가 동작한다(출력 없음)', () => {
  const { installHookFiles } = require('../lib/orca-hooks');
  const { home, repo, stop, env } = bashSetup();
  try {
    const dest = path.join(home, 'hooks');
    installHookFiles(path.join(__dirname, '..'), dest);
    const base = { ...process.env };
    for (const k of ['ORCA_APP_VERSION', 'CLAUDE_CODE_ENTRYPOINT', 'AGENT_LIVE_VIEW_HOME', 'ORCA_LIVE_VIEW_HOME', 'AGENT_LIVE_VIEW_DISABLE', 'TERM_PROGRAM', 'VSCODE_IPC_HOOK_CLI']) delete base[k];
    const e = { ...base, ...env, ORCA_LIVE_VIEW_HOME: home };
    const hook = path.join(dest, 'hooks', 'orca-bash-hook.js');
    const cmd = 'echo b > a.txt';
    const a = spawnSync(process.execPath, [hook], { input: JSON.stringify(bashInput('PreToolUse', repo, cmd)), env: e, encoding: 'utf8' });
    assert.equal(a.status, 0);
    assert.equal(a.stdout, '');
    assert.equal(a.stderr, '');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'b\n');
    const b = spawnSync(process.execPath, [hook], { input: JSON.stringify(bashInput('PostToolUse', repo, cmd)), env: e, encoding: 'utf8' });
    assert.equal(b.status, 0);
    assert.equal(b.stdout, '');
    assert.equal(b.stderr, '');
    assert.equal(inboxEvents(home).length, 1);
  } finally { stop(); }
});

test('Bash 훅: tool_use_id가 없으면 세션+명령의 해시를 id로 쓴다', async () => {
  const { home, repo, stop, opt } = bashSetup();
  try {
    const cmd = 'echo b > a.txt';
    const noId = (e) => { const i = bashInput(e, repo, cmd); delete i.tool_use_id; return i; };
    const [snap] = await handle(noId('PreToolUse'), opt);
    const id = require('crypto').createHash('sha1').update(`s1\0${cmd}`).digest('hex').slice(0, 16);
    assert.equal(path.basename(snap), `${id}.json`);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'b\n');
    await handle(noId('PostToolUse'), opt);
    assert.equal(inboxEvents(home)[0].bash.id, id);
  } finally { stop(); }
});

/** 화면 파일(x.jsx)과 일반 파일(a.txt)이 든 레포에서 한 명령으로 둘 다 바꾼다 */
async function previewRun(extra, files) {
  const s = bashSetup({ files });
  try {
    const cmd = 'sed -i.bak s/x/y/ ' + files.join(' ');
    await handle(bashInput('PreToolUse', s.repo, cmd), { ...s.opt, ...extra.opt });
    for (const f of files) fs.writeFileSync(path.join(s.repo, f), 'new\n');
    await handle(bashInput('PostToolUse', s.repo, cmd), { ...s.opt, env: { ...s.env, ...extra.env }, ...extra.opt });
    return inboxEvents(s.home);
  } finally { s.stop(); }
}

test('Bash 훅: preview_url — 환경 변수가 이기고 한 명령의 모든 이벤트가 같은 값', async () => {
  const evs = await previewRun({ env: { AGENT_LIVE_VIEW_PREVIEW_URL: 'http://localhost:1234/' }, opt: { findServer: async () => 'http://other/' } }, ['x.jsx', 'a.txt']);
  assert.equal(evs.length, 2);
  assert.ok(evs.every((e) => e.preview_url === 'http://localhost:1234/'));
});

test('Bash 훅: preview_url — 환경 변수가 없으면 개발 서버 찾기 결과, 화면 파일이 없으면 null(찾지도 않음)', async () => {
  let calls = 0;
  const findServer = async () => { calls++; return 'http://found/'; };
  const ui = await previewRun({ env: {}, opt: { findServer } }, ['x.jsx', 'a.txt']);
  assert.ok(ui.every((e) => e.preview_url === 'http://found/'));
  assert.equal(calls, 1);
  calls = 0;
  const plain = await previewRun({ env: {}, opt: { findServer } }, ['a.txt']);
  assert.equal(plain[0].preview_url, null);
  assert.equal(calls, 0);
});

test('Bash 훅: 개발 서버 찾기가 느리면 시간 상한 뒤 preview_url은 null이고 이벤트는 남는다', async () => {
  const t0 = Date.now();
  const evs = await previewRun({ env: {}, opt: { serverMs: 50, findServer: () => new Promise((r) => setTimeout(() => r('http://late/'), 5000)) } }, ['x.jsx']);
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].preview_url, null);
});

test('Bash 훅: git이 아닌 폴더에서도 리다이렉트 새 파일·cwd의 기존 파일 이름·heredoc 대상을 잡는다', async () => {
  const home = tmp('alv-bh-');
  const dir = fs.realpathSync(tmp('alv-plain-'));
  fs.writeFileSync(path.join(dir, 'b.txt'), 'old\n');
  const stop = markAlive(home);
  const opt = { env: { ...ORCA }, home };
  try {
    const cmd = 'echo bb > a.txt; sed -i s/o/zz/ b.txt; cat > notes.md <<EOF\nhi\nEOF\nls 2>&1';
    await handle(bashInput('PreToolUse', dir, cmd), opt);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'bb\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'zzld\n');
    fs.writeFileSync(path.join(dir, 'notes.md'), 'hi\n');
    await handle(bashInput('PostToolUse', dir, cmd), opt);
    const files = inboxEvents(home).map((e) => path.basename(e.file)).sort();
    assert.deepEqual(files, ['a.txt', 'b.txt', 'notes.md']);
  } finally { stop(); }
});


test('복사한 훅 폴더(installHookFiles)에서 수정·질문 훅이 그대로 동작한다', () => {
  const { installHookFiles } = require('../lib/orca-hooks');
  const home = tmp('alv-oh-');
  const dest = path.join(home, 'hooks');
  installHookFiles(path.join(__dirname, '..'), dest);
  const proj = tmp('alv-proj-');
  const file = path.join(proj, 'notes.txt');
  fs.writeFileSync(file, 'hi world\n');
  const stop = markAlive(home);
  try {
    const env = { ...ORCA, ORCA_LIVE_VIEW_HOME: home };
    const edit = spawnSync(process.execPath, [path.join(dest, 'hooks', 'orca-edit-hook.js')], { input: JSON.stringify(editInput(file, proj)), env: { ...process.env, ...env }, encoding: 'utf8' });
    assert.equal(edit.status, 0);
    assert.equal(fs.readdirSync(path.join(home, 'inbox')).filter((n) => n.endsWith('.json')).length, 1);
    const { proj: p2 } = seedMark(home);
    const prompt = spawnSync(process.execPath, [path.join(dest, 'hooks', 'orca-prompt-hook.js')], { input: JSON.stringify({ cwd: p2, prompt: '② 지워' }), env: { ...process.env, ...env }, encoding: 'utf8' });
    assert.match(JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext, /#2 = src\/App\.jsx/);
  } finally { stop(); }
});

test('복사한 훅 폴더에 모듈 일부가 없어도(지운 도중 등) 수정·질문·Bash 훅은 출력 없이 exit 0', () => {
  const dest = path.join(tmp('alv-oh-'), 'hooks');
  fs.mkdirSync(path.join(dest, 'hooks'), { recursive: true });
  const hooks = ['orca-edit-hook.js', 'orca-prompt-hook.js', 'orca-bash-hook.js'];
  for (const f of hooks) fs.copyFileSync(path.join(HOOKS, f), path.join(dest, 'hooks', f)); // lib/·shared/ 없음
  const input = { cwd: '/tmp', prompt: '2번', tool_name: 'Edit' };
  for (const f of hooks) {
    const i = f === 'orca-bash-hook.js' ? bashInput('PreToolUse', '/tmp', 'ls') : input;
    const r = spawnSync(process.execPath, [path.join(dest, 'hooks', f)], { input: JSON.stringify(i), env: { ...process.env, ...ORCA }, encoding: 'utf8' });
    assert.equal(r.status, 0, f);
    assert.equal(r.stdout, '', f);
    assert.equal(r.stderr, '', f);
  }
  // lib/home.js만 있고 나머지가 없어도 같다
  fs.mkdirSync(path.join(dest, 'lib'));
  fs.copyFileSync(path.join(HOOKS, '..', 'lib', 'home.js'), path.join(dest, 'lib', 'home.js'));
  const r = spawnSync(process.execPath, [path.join(dest, 'hooks', 'orca-bash-hook.js')], { input: JSON.stringify(bashInput('PreToolUse', '/tmp', 'ls')), env: { ...process.env, ...ORCA }, encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
});

test('Bash 훅: Orca 밖·끔·Bash가 아닌 입력이면 무거운 모듈(bash-edits·shared·수정 훅)을 읽지 않는다', () => {
  const home = tmp('alv-bh-');
  const stop = markAlive(home);
  const rec = path.join(tmp('alv-rec-'), 'recorder.js');
  const out = path.join(path.dirname(rec), 'loaded.json');
  fs.writeFileSync(rec, `process.on('exit', () => require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(Object.keys(require.cache))));\n`);
  const heavy = (list) => list.map((f) => path.relative(path.join(HOOKS, '..'), f).split(path.sep).join('/'))
    .filter((f) => /^(lib\/bash-(edits|words)\.js|shared\/.*|hooks\/orca-edit-hook\.js)$/.test(f)).map((f) => path.basename(f));
  const loaded = (input, env) => {
    fs.rmSync(out, { force: true });
    const base = { ...process.env }; // run()은 인자를 스크립트 뒤에 붙이므로 -r을 앞에 두려고 직접 띄운다
    for (const k of ['ORCA_APP_VERSION', 'CLAUDE_CODE_ENTRYPOINT', 'AGENT_LIVE_VIEW_HOME', 'ORCA_LIVE_VIEW_HOME', 'AGENT_LIVE_VIEW_DISABLE']) delete base[k];
    const p = spawnSync(process.execPath, ['-r', rec, path.join(HOOKS, 'orca-bash-hook.js')], { input: JSON.stringify(input), env: { ...base, ORCA_LIVE_VIEW_HOME: home, ...env }, encoding: 'utf8' });
    assert.deepEqual([p.status, p.stdout, p.stderr], [0, '', '']);
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  try {
    const bash = bashInput('PreToolUse', home, 'ls');
    assert.deepEqual(heavy(loaded(bash, {})), [], 'Orca 밖');
    assert.deepEqual(heavy(loaded(bash, { ...ORCA, AGENT_LIVE_VIEW_DISABLE: '1' })), [], '끔');
    assert.deepEqual(heavy(loaded({ ...bash, tool_name: 'Read' }, ORCA)), [], 'Bash 아님');
    assert.ok(heavy(loaded(bash, ORCA)).includes('bash-edits.js'), 'Orca 에이전트의 Bash면 읽는다');
  } finally { stop(); }
});
