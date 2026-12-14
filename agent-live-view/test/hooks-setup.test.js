// 훅 등록·해제 테스트: 임시 홈 폴더에서 Claude Code·Codex 설정 파일을 만들고 바꾼다.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const S = require('../lib/hooks-setup');

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-home-'));
  fs.mkdirSync(path.join(h, '.claude'));
  fs.mkdirSync(path.join(h, '.codex'));
  return h;
}
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const NODE = process.execPath;

test('등록: 다른 훅·설정은 그대로 두고 우리 항목만 더하며, 원본은 .bak으로 남긴다', () => {
  const h = home();
  const settings = path.join(h, '.claude', 'settings.json');
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] };
  fs.writeFileSync(settings, JSON.stringify({ model: 'x', hooks: { PostToolUse: [mine] } }));
  const r = S.register({ node: NODE, home: h, env: {} });
  assert.deepStrictEqual(r.map((x) => [x.agent, x.ok]), [['Claude Code', true], ['Codex', true]]);

  const c = read(settings);
  assert.strictEqual(c.model, 'x');
  assert.deepStrictEqual(c.hooks.PostToolUse[0], mine);
  const edit = c.hooks.PostToolUse[1];
  assert.strictEqual(edit.matcher, 'Edit|Write|MultiEdit');
  assert.strictEqual(edit.hooks[0].command, NODE);                       // 셸 없이 바로 실행(exec form)
  assert.deepStrictEqual(edit.hooks[0].args, [path.join(S.hooksHome(h), 'edit-hook.js')]);
  assert.deepStrictEqual(c.hooks.UserPromptSubmit[0].hooks[0].args, [path.join(S.hooksHome(h), 'prompt-hook.js')]);
  assert.ok(fs.existsSync(`${settings}.bak`));

  const x = read(path.join(h, '.codex', 'hooks.json'));
  assert.strictEqual(x.hooks.PostToolUse[0].matcher, '^apply_patch$');
  assert.strictEqual(x.hooks.PostToolUse[0].hooks[0].command, `"${NODE}" "${path.join(S.hooksHome(h), 'edit-hook.js')}"`);
});

test('다시 등록해도 겹치지 않고, 이전 쉘 방식 항목은 새것으로 바뀐다', () => {
  const h = home();
  const settings = path.join(h, '.claude', 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ hooks: {
    PostToolUse: [{ matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command: 'bash "$HOME/.claude/hooks/agent-live-view-edit.sh"' }] }],
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "$HOME/.claude/hooks/agent-live-view/prompt-hook.js"' }, { type: 'command', command: 'echo other' }] }],
  } }));
  assert.strictEqual(S.status({ home: h, env: {} })[0].state, 'legacy');
  S.register({ node: NODE, home: h, env: {} });
  S.register({ node: NODE, home: h, env: {} });
  const c = read(settings);
  assert.strictEqual(c.hooks.PostToolUse.length, 1);
  assert.deepStrictEqual(c.hooks.UserPromptSubmit.map((g) => g.hooks.map((x) => x.command)), [['echo other'], [NODE]]);
});

test('상태: 없음 → 등록됨 → 가리키는 node가 사라지면 고장', () => {
  const h = home();
  const st = () => S.status({ home: h, env: {} }).map((t) => t.state);
  assert.deepStrictEqual(st(), ['none', 'none']);
  S.register({ node: NODE, home: h, env: {} });
  assert.deepStrictEqual(st(), ['current', 'current']);
  S.register({ node: path.join(h, 'gone', 'node'), home: h, env: {} });
  assert.deepStrictEqual(st(), ['broken', 'broken']);
});

test('해제: 우리 항목만 지우고 비게 된 이벤트는 정리한다', () => {
  const h = home();
  const settings = path.join(h, '.claude', 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] } }));
  S.register({ node: NODE, home: h, env: {} });
  const r = S.unregister({ home: h, env: {} });
  assert.deepStrictEqual(r.map((x) => x.removed), [2, 2]);
  assert.deepStrictEqual(read(settings), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] } });
  assert.deepStrictEqual(read(path.join(h, '.codex', 'hooks.json')), { hooks: {} });
});

test('깨진 설정 파일은 건드리지 않고 알려 준다', () => {
  const h = home();
  const settings = path.join(h, '.claude', 'settings.json');
  fs.writeFileSync(settings, '{ broken');
  const r = S.register({ node: NODE, home: h, env: {} });
  assert.strictEqual(r[0].ok, false);
  assert.strictEqual(fs.readFileSync(settings, 'utf8'), '{ broken');
});

test('설치되지 않은 에이전트(설정 폴더 없음)는 건너뛰고, CODEX_HOME을 따른다', () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-home-'));
  const codexHome = path.join(h, 'codex-elsewhere');
  fs.mkdirSync(codexHome);
  const r = S.register({ node: NODE, home: h, env: { CODEX_HOME: codexHome } });
  assert.deepStrictEqual(r.map((x) => x.agent), ['Codex']);
  assert.ok(fs.existsSync(path.join(codexHome, 'hooks.json')));
});

test('Windows: Codex에는 PowerShell용 commandWindows(& "경로")를 함께 적는다', () => {
  const hs = S.handlers('C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\a\\.claude\\agent-live-view\\hooks', 'win32');
  assert.match(hs.Codex.edit.commandWindows, /^& "C:\\Program Files\\nodejs\\node\.exe" ".+edit-hook\.js"$/);
  assert.strictEqual(hs['Claude Code'].edit.command, 'C:\\Program Files\\nodejs\\node.exe');
  assert.strictEqual(S.handlers('/usr/bin/node', '/h', 'darwin').Codex.edit.commandWindows, undefined);
});

test('node 찾기: PATH에서 찾는다', () => {
  const found = S.findNode({ PATH: path.dirname(NODE) });
  assert.strictEqual(found, path.join(path.dirname(NODE), path.basename(NODE)));
});

test('복사한 훅 파일만으로 수정 훅과 질문 훅이 실행된다(확장 폴더 없이)', () => {
  const h = home();
  const dir = S.hooksHome(h);
  assert.strictEqual(S.installHookFiles(path.join(__dirname, '..'), dir), S.HOOK_FILES.length);
  assert.strictEqual(S.installHookFiles(path.join(__dirname, '..'), dir), 0); // 같으면 다시 쓰지 않음
  const proj = path.join(h, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'a.md'), 'hi\n');
  const inbox = path.join(h, 'inbox');
  const alv = path.join(h, 'alv');
  require('../lib/marks').markAlive(alv); // 확장이 켜져 있는 것처럼
  const edit = spawnSync(NODE, [path.join(dir, 'edit-hook.js')], {
    input: JSON.stringify({ cwd: proj, tool_name: 'Edit', tool_input: { file_path: path.join(proj, 'a.md'), old_string: 'h', new_string: 'h' } }),
    env: { ...process.env, TERM_PROGRAM: 'vscode', AGENT_LIVE_VIEW_INBOX: inbox, AGENT_LIVE_VIEW_HOME: alv }, encoding: 'utf8',
  });
  assert.strictEqual(edit.status, 0);
  assert.strictEqual(fs.readdirSync(inbox).filter((n) => n.endsWith('.json')).length, 1);
  const prompt = spawnSync(NODE, [path.join(dir, 'prompt-hook.js')], {
    input: JSON.stringify({ cwd: proj, prompt: '#1' }), env: { ...process.env, AGENT_LIVE_VIEW_HOME: path.join(h, 'alv') }, encoding: 'utf8',
  });
  assert.strictEqual(prompt.status, 0);
});

test('확장 제거 스크립트: 우리 훅만 빼고 우리 데이터 폴더를 지운다(다른 훅·설정은 그대로)', () => {
  const h = home();
  const settings = path.join(h, '.claude', 'settings.json');
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] };
  fs.writeFileSync(settings, JSON.stringify({ model: 'x', hooks: { PostToolUse: [mine] } }));
  S.installHookFiles(path.join(__dirname, '..'), S.hooksHome(h));
  S.register({ node: NODE, home: h, env: {} });
  fs.mkdirSync(path.join(h, '.claude', 'agent-live-view', 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(h, '.claude', 'other.txt'), 'keep');

  // VS Code처럼 별도 node 프로세스로 실행(홈 폴더만 임시 폴더로)
  const r = spawnSync(NODE, [path.join(__dirname, '..', 'uninstall.js')], {
    env: { ...process.env, HOME: h, USERPROFILE: h, CODEX_HOME: '' }, encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  for (const t of S.status({ home: h, env: {} })) assert.strictEqual(t.state, 'none', t.agent);
  const c = read(settings);
  assert.strictEqual(c.model, 'x');
  assert.deepStrictEqual(c.hooks.PostToolUse, [mine]);
  assert.ok(!fs.existsSync(path.join(h, '.claude', 'agent-live-view')), '데이터 폴더 지움');
  assert.strictEqual(fs.readFileSync(path.join(h, '.claude', 'other.txt'), 'utf8'), 'keep');
  fs.rmSync(h, { recursive: true, force: true });
});

test('기록 찾기 스킬: 등록하면 두 에이전트 자리에 깔리고, 해제하면 우리 것만 지운다', () => {
  const h = home();
  S.register({ node: NODE, home: h, env: {} });
  const claude = S.skillFile('Claude Code', h), codex = S.skillFile('Codex', h);
  assert.strictEqual(claude, path.join(h, '.claude', 'skills', 'agent-live-view-history', 'SKILL.md'));
  assert.strictEqual(codex, path.join(h, '.agents', 'skills', 'agent-live-view-history', 'SKILL.md'));
  const text = fs.readFileSync(claude, 'utf8');
  assert.match(text, /^---\nname: agent-live-view-history\ndescription: /);
  assert.ok(text.includes(`"${NODE}" "${path.join(S.hooksHome(h), 'history.js')}" search`), '훅과 같은 node·폴더의 찾기 명령');
  assert.strictEqual(fs.readFileSync(codex, 'utf8'), text);
  assert.strictEqual(S.installSkills({ agents: ['Claude Code', 'Codex'], node: NODE, home: h }), 0, '같으면 다시 쓰지 않음');

  // 같은 이름이라도 남이 만든 스킬은 덮어쓰지도 지우지도 않는다
  fs.writeFileSync(codex, '---\nname: agent-live-view-history\n---\nmine');
  assert.strictEqual(S.installSkills({ agents: ['Codex'], node: NODE, home: h }), 0);
  S.unregister({ home: h, env: {} });
  assert.ok(!fs.existsSync(path.dirname(claude)), '우리 스킬은 지움');
  assert.strictEqual(fs.readFileSync(codex, 'utf8'), '---\nname: agent-live-view-history\n---\nmine');
});
