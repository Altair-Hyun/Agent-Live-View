// Orca 훅 등록·해제: 임시 홈에서 Claude Code·Codex 설정 파일을 만들고 바꾼다.
// 핵심은 VS Code 확장의 항목(agent-live-view)과 서로 지우지 않는 것.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../lib/orca-hooks');
const VS = require('../shared/lib/hooks-setup');

function homedir() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-orca-home-'));
  fs.mkdirSync(path.join(h, '.claude'));
  fs.mkdirSync(path.join(h, '.codex'));
  return h;
}
const orcaHomeOf = (h) => path.join(h, '.claude', 'orca-live-view');
const claudeFile = (h) => path.join(h, '.claude', 'settings.json');
const codexFile = (h) => path.join(h, '.codex', 'hooks.json');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const NODE = process.execPath;
const ENV = {};

/** 설정 JSON에서 표시 글자가 들어간 훅 항목 수: { PostToolUse: n, UserPromptSubmit: n } */
function count(json, mark) {
  const out = {};
  for (const [ev, groups] of Object.entries((json && json.hooks) || {})) {
    for (const g of groups) for (const h of g.hooks || []) if (JSON.stringify(h).includes(mark)) out[ev] = (out[ev] || 0) + 1;
  }
  return out;
}

/** VS Code 확장이 등록했을 때와 같은 항목을 넣어 둔다 */
function seedVsCode(h) {
  const vsDir = path.join(h, '.claude', 'agent-live-view', 'hooks');
  const all = VS.handlers(NODE, vsDir);
  for (const t of VS.targets(h, ENV)) {
    fs.writeFileSync(t.file, JSON.stringify(VS.addOurs({ model: 'keep-me' }, t, all[t.agent])));
  }
}

const reg = (h, extra = {}) => H.register({ node: NODE, homedir: h, env: ENV, platform: 'darwin', home: orcaHomeOf(h), ...extra });

test('등록하면 Claude Code PostToolUse("Edit|Write|MultiEdit")와 UserPromptSubmit에 우리 항목이 matcher마다 하나씩 생긴다', () => {
  const h = homedir();
  const r = reg(h);
  assert.ok(r.every((x) => x.ok));
  const json = read(claudeFile(h));
  assert.deepEqual(count(json, 'orca-live-view'), { PreToolUse: 1, PostToolUse: 2, PostToolUseFailure: 1, UserPromptSubmit: 1 });
  const post = json.hooks.PostToolUse.find((g) => g.matcher === 'Edit|Write|MultiEdit');
  assert.equal(post.matcher, 'Edit|Write|MultiEdit');
  assert.deepEqual(post.hooks[0], { type: 'command', command: NODE, args: [path.join(orcaHomeOf(h), 'hooks', 'hooks', 'orca-edit-hook.js')], timeout: 10 });
});

test('Codex hooks.json에는 PostToolUse("^apply_patch$")·UserPromptSubmit과 Bash 항목(Pre·Post)이 생긴다', () => {
  const h = homedir();
  reg(h);
  const json = read(codexFile(h));
  assert.deepEqual(count(json, 'orca-live-view'), { PreToolUse: 1, PostToolUse: 2, UserPromptSubmit: 1 });
  const post = json.hooks.PostToolUse.find((g) => g.matcher === '^apply_patch$');
  assert.equal(post.matcher, '^apply_patch$');
  assert.equal(post.hooks[0].command, `"${NODE}" "${path.join(orcaHomeOf(h), 'hooks', 'hooks', 'orca-edit-hook.js')}"`);
  assert.equal(post.hooks[0].commandWindows, undefined);
});

test('VS Code 항목(agent-live-view)은 Orca 등록·해제 뒤에도 그대로 남는다', () => {
  const h = homedir();
  seedVsCode(h);
  reg(h);
  for (const f of [claudeFile(h), codexFile(h)]) {
    assert.deepEqual(count(read(f), 'agent-live-view'), { PostToolUse: 1, UserPromptSubmit: 1 });
    assert.deepEqual(count(read(f), 'orca-live-view'), f === claudeFile(h) ? { PreToolUse: 1, PostToolUse: 2, PostToolUseFailure: 1, UserPromptSubmit: 1 } : { PreToolUse: 1, PostToolUse: 2, UserPromptSubmit: 1 });
  }
  H.unregister({ homedir: h, env: ENV });
  for (const f of [claudeFile(h), codexFile(h)]) {
    assert.deepEqual(count(read(f), 'agent-live-view'), { PostToolUse: 1, UserPromptSubmit: 1 });
    assert.deepEqual(count(read(f), 'orca-live-view'), {});
    assert.equal(read(f).model, 'keep-me');
  }
});

test('공유 removeOurs(VS Code 쪽 해제)는 Orca 항목을 지우지 않는다', () => {
  const h = homedir();
  reg(h);
  const json = read(claudeFile(h));
  assert.equal(VS.removeOurs(json), 0);
  assert.deepEqual(count(json, 'orca-live-view'), { PreToolUse: 1, PostToolUse: 2, PostToolUseFailure: 1, UserPromptSubmit: 1 });
});

test('두 번 등록해도 우리 항목은 이벤트·matcher마다 하나다', () => {
  const h = homedir();
  reg(h);
  reg(h);
  assert.deepEqual(count(read(claudeFile(h)), 'orca-live-view'), { PreToolUse: 1, PostToolUse: 2, PostToolUseFailure: 1, UserPromptSubmit: 1 });
});

test('등록하면 Claude Code에 Bash 항목 셋(Pre·Post·PostFailure, matcher "Bash"), Codex에 둘(Pre·Post, matcher "^Bash$")이 생긴다', () => {
  const h = homedir();
  reg(h);
  const bashHook = { type: 'command', command: NODE, args: [path.join(orcaHomeOf(h), 'hooks', 'hooks', 'orca-bash-hook.js')], timeout: 10 };
  const json = read(claudeFile(h));
  for (const ev of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) {
    const g = json.hooks[ev].filter((x) => x.matcher === 'Bash');
    assert.equal(g.length, 1, ev);
    assert.deepEqual(g[0].hooks, [bashHook]);
  }
  const codex = read(codexFile(h));
  const codexBash = `"${NODE}" "${path.join(orcaHomeOf(h), 'hooks', 'hooks', 'orca-bash-hook.js')}"`;
  for (const ev of ['PreToolUse', 'PostToolUse']) {
    const g = codex.hooks[ev].filter((x) => x.matcher === '^Bash$');
    assert.equal(g.length, 1, ev);
    assert.deepEqual(g[0].hooks, [{ type: 'command', command: codexBash, timeout: 10 }]);
  }
  assert.ok(!codex.hooks.PostToolUseFailure);
});

test('status: Codex에 Bash 항목이 없는 예전 등록은 outdated, 다시 등록하면 current', () => {
  const h = homedir();
  reg(h);
  const json = read(codexFile(h));
  for (const ev of ['PreToolUse', 'PostToolUse']) json.hooks[ev] = json.hooks[ev].filter((g) => g.matcher !== '^Bash$');
  if (!json.hooks.PreToolUse.length) delete json.hooks.PreToolUse;
  fs.writeFileSync(codexFile(h), JSON.stringify(json));
  const st = () => H.status({ homedir: h, env: ENV, home: orcaHomeOf(h) }).find((x) => x.agent === 'Codex').state;
  assert.equal(st(), 'outdated');
  reg(h);
  assert.equal(st(), 'current');
});

test('해제하면 PostToolUseFailure 등 Bash 항목도 모두 지운다', () => {
  const h = homedir();
  reg(h);
  H.unregister({ homedir: h, env: ENV });
  assert.deepEqual(count(read(claudeFile(h)), 'orca-live-view'), {});
  assert.ok(!JSON.stringify(read(claudeFile(h))).includes('PostToolUseFailure'));
});

test('status: 예전 등록(Bash 항목 없음)은 outdated, 다시 등록하면 current', () => {
  const h = homedir();
  const edit = path.join(orcaHomeOf(h), 'hooks', 'hooks', 'orca-edit-hook.js');
  const prompt = path.join(orcaHomeOf(h), 'hooks', 'hooks', 'orca-prompt-hook.js');
  fs.writeFileSync(claudeFile(h), JSON.stringify({ hooks: {
    PostToolUse: [{ matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command: NODE, args: [edit], timeout: 10 }] }],
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: NODE, args: [prompt], timeout: 5 }] }],
  } }));
  const st = () => H.status({ homedir: h, env: ENV, home: orcaHomeOf(h) }).find((x) => x.agent === 'Claude Code').state;
  assert.equal(st(), 'outdated');
  reg(h);
  assert.equal(st(), 'current');
});

test('바꾸기 전 원본을 settings.json.bak으로 남기고 다른 설정은 그대로 둔다', () => {
  const h = homedir();
  fs.writeFileSync(claudeFile(h), JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
  reg(h);
  assert.deepEqual(read(`${claudeFile(h)}.bak`), { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } });
  const json = read(claudeFile(h));
  assert.equal(json.model, 'opus');
  assert.equal(json.hooks.Stop[0].hooks[0].command, 'echo hi');
});

test('JSON이 깨진 설정 파일은 그대로 두고 ok:false', () => {
  const h = homedir();
  fs.writeFileSync(claudeFile(h), '{not json');
  const r = reg(h);
  assert.equal(r.find((x) => x.agent === 'Claude Code').ok, false);
  assert.equal(fs.readFileSync(claudeFile(h), 'utf8'), '{not json');
  assert.equal(r.find((x) => x.agent === 'Codex').ok, true);
});

test('win32면 Codex 항목에 commandWindows: & "<node>" "<script>"', () => {
  const all = H.handlers('C:\\node\\node.exe', 'C:\\Users\\a\\.claude\\orca-live-view\\hooks', 'win32');
  assert.equal(all.Codex.edit.commandWindows, '& "C:\\node\\node.exe" "C:\\Users\\a\\.claude\\orca-live-view\\hooks\\hooks\\orca-edit-hook.js"');
  assert.equal(all.Codex.prompt.commandWindows, '& "C:\\node\\node.exe" "C:\\Users\\a\\.claude\\orca-live-view\\hooks\\hooks\\orca-prompt-hook.js"');
  assert.equal(all['Claude Code'].prompt.timeout, 5);
});

test("Orca 훅 명령에 'agent-live-view' 글자가 없다(VS Code 확장이 지우지 않게)", () => {
  const h = homedir();
  const json = JSON.stringify(H.handlers(NODE, H.hooksDir(orcaHomeOf(h)), 'darwin'));
  assert.ok(!json.includes('agent-live-view'));
  assert.ok(json.includes('orca-live-view'));
});

test('status: none → 등록 후 current → node 경로가 사라지면 broken', () => {
  const h = homedir();
  const st = () => H.status({ homedir: h, env: ENV, home: orcaHomeOf(h) }).map((x) => [x.agent, x.state]);
  assert.deepEqual(st(), [['Claude Code', 'none'], ['Codex', 'none']]);
  const fakeNode = path.join(h, 'bin', 'node');
  fs.mkdirSync(path.dirname(fakeNode));
  fs.writeFileSync(fakeNode, '#!/bin/sh\n', { mode: 0o755 });
  reg(h, { node: fakeNode });
  assert.deepEqual(st(), [['Claude Code', 'current'], ['Codex', 'current']]);
  fs.unlinkSync(fakeNode);
  assert.deepEqual(st(), [['Claude Code', 'broken'], ['Codex', 'broken']]);
});

test('status: 설정 폴더가 없는 에이전트는 빼고, 깨진 설정은 unreadable', () => {
  const h = homedir();
  fs.rmSync(path.join(h, '.codex'), { recursive: true });
  fs.writeFileSync(claudeFile(h), '{bad');
  assert.deepEqual(H.status({ homedir: h, env: ENV, home: orcaHomeOf(h) }).map((x) => [x.agent, x.state]), [['Claude Code', 'unreadable']]);
});

test('스킬: 등록하면 두 자리에 깔리고 Orca 기록 명령을 가리키며, 해제하면 지운다', () => {
  const h = homedir();
  reg(h);
  const claudeSkill = path.join(h, '.claude', 'skills', 'orca-live-view-history', 'SKILL.md');
  const codexSkill = path.join(h, '.agents', 'skills', 'orca-live-view-history', 'SKILL.md');
  for (const f of [claudeSkill, codexSkill]) {
    const text = fs.readFileSync(f, 'utf8');
    assert.match(text, /^name: orca-live-view-history$/m);
    assert.ok(text.includes(`"${NODE}" "${path.join(orcaHomeOf(h), 'hooks', 'hooks', 'orca-history.js')}"`));
    assert.ok(text.includes('<!-- installed by the Agent Live View Orca plugin; removed when its hooks are unregistered -->'));
    assert.ok(!text.includes('agent-live-view'));
  }
  H.unregister({ homedir: h, env: ENV });
  assert.equal(fs.existsSync(claudeSkill), false);
  assert.equal(fs.existsSync(codexSkill), false);
});

test('스킬: 같은 이름의 남의 SKILL.md(표시 줄 없음)는 덮어쓰지도 지우지도 않는다', () => {
  const h = homedir();
  const f = path.join(h, '.claude', 'skills', 'orca-live-view-history', 'SKILL.md');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, 'mine');
  reg(h);
  assert.equal(fs.readFileSync(f, 'utf8'), 'mine');
  H.unregister({ homedir: h, env: ENV });
  assert.equal(fs.readFileSync(f, 'utf8'), 'mine');
});

test('installHookFiles: HOOK_FILES를 상대 경로 그대로 복사하고, 두 번째는 0개', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-plugin-'));
  for (const rel of H.HOOK_FILES) {
    fs.mkdirSync(path.join(src, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(src, rel), `// ${rel}`);
  }
  const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-dest-')), 'hooks');
  assert.equal(H.installHookFiles(src, dest), H.HOOK_FILES.length);
  assert.equal(fs.readFileSync(path.join(dest, 'shared', 'lib', 'marks.js'), 'utf8'), '// shared/lib/marks.js');
  assert.equal(H.installHookFiles(src, dest), 0);
});
