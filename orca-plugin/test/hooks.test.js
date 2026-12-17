// Orca 훅 스크립트(수정·질문·기록 찾기): Orca가 띄운 에이전트일 때만, Orca 홈만 쓴다. 무엇이 실패해도 exit 0.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { writeEvent } = require('../hooks/orca-edit-hook');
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

test('복사한 훅 폴더에 모듈 일부가 없어도(지운 도중 등) 수정·질문 훅은 출력 없이 exit 0', () => {
  const dest = path.join(tmp('alv-oh-'), 'hooks');
  fs.mkdirSync(path.join(dest, 'hooks'), { recursive: true });
  for (const f of ['orca-edit-hook.js', 'orca-prompt-hook.js']) fs.copyFileSync(path.join(HOOKS, f), path.join(dest, 'hooks', f)); // lib/·shared/ 없음
  for (const f of ['orca-edit-hook.js', 'orca-prompt-hook.js']) {
    const r = spawnSync(process.execPath, [path.join(dest, 'hooks', f)], { input: JSON.stringify({ cwd: '/tmp', prompt: '2번', tool_name: 'Edit' }), env: { ...process.env, ...ORCA }, encoding: 'utf8' });
    assert.equal(r.status, 0, f);
    assert.equal(r.stdout, '', f);
    assert.equal(r.stderr, '', f);
  }
});
