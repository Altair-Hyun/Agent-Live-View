// 수정 훅(edit-hook.js) 테스트: 실제로 node로 실행해 전달 폴더에 남긴 이벤트를 확인한다. macOS·Windows·Linux 공통.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { parseLsofListen, parseWinListen, commandInRoot } = require('../lib/devserver');
const { markAlive } = require('../lib/marks');

const HOOK = path.join(__dirname, '..', 'edit-hook.js');
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-hook-')));
const INBOX = path.join(T, 'inbox');
const P = path.join(T, 'proj');
fs.mkdirSync(path.join(P, 'src'), { recursive: true });
fs.mkdirSync(path.join(P, 'docs'), { recursive: true });
fs.writeFileSync(path.join(P, 'src', 'App.tsx'), 'line one\nconst title = "Hello";\nline three\n');
fs.writeFileSync(path.join(P, 'src', 'new.ts'), 'a\nb\nnew text here\n');
fs.writeFileSync(path.join(P, 'docs', 'notes.md'), '# doc\nhello\n');
test.after(() => fs.rmSync(T, { recursive: true, force: true }));
// 확장이 켜져 있는 것처럼: 이 테스트 프로세스를 '켜짐'으로 표시한다
const HOME = path.join(T, 'home');
const unmark = markAlive(HOME);

const APP = path.join(P, 'src', 'App.tsx');
// 편집기 판단용 변수는 지운 뒤 필요한 것만 넣는다(테스트를 VS Code 터미널에서 돌려도 같게)
const BASE_ENV = Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => !['TERM_PROGRAM', 'CLAUDE_CODE_ENTRYPOINT', 'VSCODE_IPC_HOOK_CLI', 'AGENT_LIVE_VIEW_PREVIEW_URL', 'AGENT_LIVE_VIEW_DISABLE'].includes(k)));

/** 훅을 실행하고 { code, stdout, events } 를 돌려준다 */
function fire(input, env = {}) {
  fs.rmSync(INBOX, { recursive: true, force: true });
  const r = spawnSync(process.execPath, [HOOK], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: { ...BASE_ENV, AGENT_LIVE_VIEW_INBOX: INBOX, AGENT_LIVE_VIEW_HOME: HOME, ...env },
    encoding: 'utf8',
    timeout: 20000,
  });
  let names = [];
  try { names = fs.readdirSync(INBOX); } catch { /* 없음 */ }
  const events = names.filter((n) => n.endsWith('.json')).sort().map((n) => JSON.parse(fs.readFileSync(path.join(INBOX, n), 'utf8')));
  return { code: r.status, stdout: r.stdout, names, events };
}
const VS = { TERM_PROGRAM: 'vscode' };
const EDIT = { cwd: P, tool_name: 'Edit', tool_input: { file_path: APP, old_string: 'const title = "Hi";', new_string: 'const title = "Hello";' } };

function one(r) {
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, '');
  assert.strictEqual(r.events.length, 1, `이벤트 ${r.events.length}개`);
  return r.events[0];
}
function none(r) {
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, '');
  assert.strictEqual(r.events.length, 0);
}

test('Claude Edit: 에이전트·파일·변경 전후·현재 내용을 남긴다', () => {
  const ev = one(fire(EDIT, VS));
  assert.strictEqual(ev.v, 1);
  assert.strictEqual(ev.agent, 'Claude Code');
  assert.strictEqual(ev.tool, 'Edit');
  assert.strictEqual(ev.file, APP);
  assert.deepStrictEqual(ev.edits, [{ old: 'const title = "Hi";', new: 'const title = "Hello";' }]);
  assert.match(ev.snapshots[APP], /Hello/);
  assert.strictEqual(ev.preview_url, null);
});

test('Claude MultiEdit: 변경 목록을 순서대로 남긴다', () => {
  const ev = one(fire({ cwd: P, tool_name: 'MultiEdit', tool_input: { file_path: APP, edits: [{ old_string: 'one', new_string: 'ONE' }, { old_string: 'three', new_string: 'THREE' }] } }, VS));
  assert.deepStrictEqual(ev.edits.map((e) => e.new), ['ONE', 'THREE']);
});

test('Claude Write: 원본이 오면 함께 남긴다', () => {
  const ev = one(fire({ cwd: P, tool_name: 'Write', tool_input: { file_path: path.join(P, 'src', 'new.ts'), content: 'a' }, tool_response: { originalFile: 'old body\n' } }, VS));
  assert.strictEqual(ev.tool, 'Write');
  assert.strictEqual(ev.original, 'old body\n');
});

test('하위 에이전트 이름이 오면 함께 남긴다', () => {
  assert.strictEqual(one(fire({ ...EDIT, agent_type: 'Explore' }, VS)).subagent, 'Explore');
});

test('Claude Code VS Code 확장(사이드바)에서도 동작', () => {
  assert.strictEqual(one(fire(EDIT, { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' })).agent, 'Claude Code');
});

test('편집기 밖(데스크톱 앱 등)에서는 아무것도 남기지 않는다', () => {
  none(fire(EDIT, {}));
});

test('끄기 변수(AGENT_LIVE_VIEW_DISABLE)가 있으면 아무것도 남기지 않는다', () => {
  none(fire(EDIT, { ...VS, AGENT_LIVE_VIEW_DISABLE: '1' }));
});

test('Codex apply_patch: 패치와 고친 파일들의 현재 내용을 남긴다(삭제 파일 제외)', () => {
  const patch = '*** Begin Patch\n*** Add File: src/new.ts\n+a\n*** Delete File: src/old.ts\n*** Update File: src/App.tsx\n@@\n-const title = "Hi";\n+const title = "Hello";\n*** End Patch';
  const ev = one(fire({ cwd: P, turn_id: 't1', tool_name: 'apply_patch', tool_input: { command: patch } }, VS));
  assert.strictEqual(ev.agent, 'Codex');
  assert.strictEqual(ev.tool, 'apply_patch');
  assert.match(ev.patch, /\*\*\* Update File: src\/App\.tsx/);
  assert.deepStrictEqual(Object.keys(ev.snapshots).sort(), [APP, path.join(P, 'src', 'new.ts')].sort());
});

test('Edit이 아닌 도구(Bash 등)는 무시한다', () => {
  none(fire({ cwd: P, tool_name: 'Bash', tool_input: { command: 'ls' } }, VS));
});

test('존재하지 않는 파일은 무시한다', () => {
  none(fire({ cwd: P, tool_name: 'Edit', tool_input: { file_path: path.join(P, 'nope.ts'), new_string: 'x' } }, VS));
});

test('깨진 입력이어도 실패하지 않는다', () => {
  none(fire('not json', VS));
});

test('화면 파일(.tsx) + 미리보기 주소 지정: 주소를 함께 남긴다', () => {
  assert.strictEqual(one(fire(EDIT, { ...VS, AGENT_LIVE_VIEW_PREVIEW_URL: 'http://127.0.0.1:5199/' })).preview_url, 'http://127.0.0.1:5199/');
});

test('화면 파일이 아니면(.md) 미리보기 주소는 남기지 않는다', () => {
  const ev = one(fire({ cwd: P, tool_name: 'Edit', tool_input: { file_path: path.join(P, 'docs', 'notes.md'), old_string: 'hi', new_string: 'hello' } }, { ...VS, AGENT_LIVE_VIEW_PREVIEW_URL: 'http://127.0.0.1:5199/' }));
  assert.strictEqual(ev.preview_url, null);
});

test('켜진 개발 서버(프로젝트 폴더에서 실행된 서버)를 찾아 주소를 남긴다', async () => {
  // 서버 스크립트를 프로젝트 안에 두고 그 폴더에서 실행한다: macOS·Linux는 작업 폴더, Windows는 실행 명령으로 알아본다
  const server = path.join(P, 'dev-server.js');
  fs.writeFileSync(server, "require('http').createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('<p>hi</p>'); })"
    + ".listen(0, '127.0.0.1', function () { console.log(this.address().port); });");
  const srv = spawn(process.execPath, [server], { cwd: P, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const port = await new Promise((resolve, reject) => {
      srv.stdout.once('data', (d) => resolve(Number(String(d).trim())));
      srv.once('exit', () => reject(new Error('server exited')));
    });
    // spawnSync는 이벤트 루프를 막으므로 서버를 다른 프로세스로 띄운 것
    assert.strictEqual(one(fire(EDIT, VS)).preview_url, `http://127.0.0.1:${port}/`);
  } finally { srv.kill(); }
});

test('전달 파일은 시간 순으로 정렬되는 이름이고, 쓰다 만 파일이 남지 않는다', () => {
  const r = fire(EDIT, VS);
  one(r);
  assert.match(r.names[0], /^\d{13}-\d+-\d+\.json$/);
  assert.ok(!r.names.some((n) => n.endsWith('.tmp')));
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(INBOX).mode & 0o777, 0o700);
});

test('개발 서버 찾기: lsof·PowerShell 출력 해석과 Windows 경로 비교', () => {
  assert.deepStrictEqual(parseLsofListen('p12\nn127.0.0.1:5173\nn*:5174\np34\nn[::1]:3000\n'),
    [{ pid: '12', host: '127.0.0.1', port: 5173 }, { pid: '12', host: 'localhost', port: 5174 }, { pid: '34', host: 'localhost', port: 3000 }]);
  assert.deepStrictEqual(parseWinListen('127.0.0.1\t5173\tnode C:\\proj\\node_modules\\vite\\bin\\vite.js\r\n::\t135\t\r\n'),
    [{ host: '127.0.0.1', port: 5173, cmd: 'node C:\\proj\\node_modules\\vite\\bin\\vite.js' }, { host: 'localhost', port: 135, cmd: '' }]);
  assert.ok(commandInRoot('"C:\\Program Files\\nodejs\\node.exe" c:\\Proj\\node_modules\\vite\\bin\\vite.js', 'C:\\proj'));
  assert.ok(!commandInRoot('node C:\\project2\\server.js', 'C:\\proj'));
});

test('확장이 꺼져 있으면(켜짐 표시 없음·죽은 프로세스뿐) 아무것도 쓰지 않는다', () => {
  unmark();
  assert.strictEqual(fire(EDIT, VS).names.length, 0, '켜짐 표시가 없음');
  // 비정상 종료로 남은 표시: 이미 끝난 프로세스 번호
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  markAlive(HOME, Number(dead));
  assert.strictEqual(fire(EDIT, VS).names.length, 0, '죽은 프로세스의 표시');
  assert.ok(!fs.existsSync(path.join(HOME, 'alive', dead)), '죽은 표시는 훅이 지운다');
  markAlive(HOME);
  assert.strictEqual(fire(EDIT, VS).events.length, 1, '다시 켜지면 쓴다');
});

test('세션 ID와 대화 파일 위치를 담는다(요청 기록의 세션 이름·대화 열기용)', () => {
  const r = one(fire({ ...EDIT, session_id: 'sess-1', transcript_path: '/tmp/t.jsonl' }, VS));
  assert.deepStrictEqual(r.session, { id: 'sess-1', transcript: '/tmp/t.jsonl' });
  const none = one(fire(EDIT, VS));
  assert.deepStrictEqual(none.session, { id: null, transcript: null });
});
