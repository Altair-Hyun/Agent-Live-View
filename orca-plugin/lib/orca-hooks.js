// Orca 플러그인의 훅 등록·해제: Claude Code(~/.claude/settings.json)와 Codex(~/.codex/hooks.json)에
// Orca 전용 수정·질문 훅을 넣고 뺀다. 규칙은 VS Code 확장의 hooks-setup.js와 같다
// (우리 항목만 더하고 빼기, 원본은 .bak, 읽을 수 없는 파일은 건드리지 않기, 설정 폴더가 없는 에이전트는 건너뛰기).
// 다른 점: 우리 항목을 알아보는 글자가 'orca-live-view'다. VS Code 확장의 항목('agent-live-view')은 절대 건드리지 않고,
// 우리 경로에도 그 글자가 들어가지 않으므로 VS Code 쪽 등록·해제도 우리 항목을 지우지 않는다.
'use strict';
const fs = require('fs');
const path = require('path');
const { targets } = require('../shared/lib/hooks-setup');

const MARK = 'orca-live-view';
const SKILL = 'orca-live-view-history';
const SKILL_MARK = '<!-- installed by the Agent Live View Orca plugin; removed when its hooks are unregistered -->';

/** 플러그인 폴더 → 훅 폴더로 복사할 파일(훅 넷과 그 훅이 쓰는 모듈). 상대 경로를 그대로 둔다 */
const HOOK_FILES = [
  'hooks/orca-edit-hook.js', 'hooks/orca-bash-hook.js', 'hooks/orca-prompt-hook.js', 'hooks/orca-history.js', 'lib/home.js', 'lib/bash-edits.js', 'lib/bash-words.js', 'lib/bash-walk.js',
  'shared/edit-hook.js', 'shared/prompt-hook.js', 'shared/history.js',
  'shared/lib/marks.js', 'shared/lib/replay.js', 'shared/lib/devserver.js', 'shared/lib/history.js',
];

const hooksDir = (home) => path.join(home, 'hooks');

/** 훅 파일을 복사한다(내용이 같으면 건너뜀). 바뀐 파일 수를 돌려준다 */
function installHookFiles(pluginDir, destDir) {
  let changed = 0;
  for (const rel of HOOK_FILES) {
    const parts = rel.split('/');
    const data = fs.readFileSync(path.join(pluginDir, ...parts));
    const dst = path.join(destDir, ...parts);
    let old = null;
    try { old = fs.readFileSync(dst); } catch { /* 없음 */ }
    if (old && old.equals(data)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, data);
    changed++;
  }
  return changed;
}

/** Windows 경로는 Windows 규칙으로 잇는다(다른 OS에서 Windows 항목을 만들 때도) */
const joinFor = (platform) => (platform === 'win32' ? path.win32.join : path.join);
const script = (destDir, name, platform) => joinFor(platform)(destDir, 'hooks', name);

/** 등록할 훅 항목 */
function handlers(node, destDir, platform = process.platform) {
  const edit = script(destDir, 'orca-edit-hook.js', platform);
  const prompt = script(destDir, 'orca-prompt-hook.js', platform);
  const bash = script(destDir, 'orca-bash-hook.js', platform);
  const codex = (s, timeout) => {
    const h = { type: 'command', command: `"${node}" "${s}"`, timeout };
    if (platform === 'win32') h.commandWindows = `& "${node}" "${s}"`; // PowerShell은 따옴표 경로 앞에 &가 있어야 실행
    return h;
  };
  return {
    'Claude Code': {
      edit: { type: 'command', command: node, args: [edit], timeout: 10 },
      prompt: { type: 'command', command: node, args: [prompt], timeout: 5 },
      bash: { type: 'command', command: node, args: [bash], timeout: 10 },
    },
    // Codex의 셸 명령도 tool_name 'Bash'로 같은 꼴의 Pre·Post 훅이 온다(Codex에는 PostToolUseFailure가 없다)
    Codex: { edit: codex(edit, 10), prompt: codex(prompt, 5), bash: codex(bash, 10) },
  };
}

const isOurs = (h) => JSON.stringify(h || {}).includes(MARK);

/** 우리 항목만 뺀다(비게 된 묶음·이벤트도 정리). 뺀 수를 돌려준다 */
function removeOurs(json) {
  let n = 0;
  const hooks = json && json.hooks;
  if (!hooks || typeof hooks !== 'object') return 0;
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev])) continue;
    hooks[ev] = hooks[ev].map((g) => {
      if (!g || !Array.isArray(g.hooks)) return g;
      const keep = g.hooks.filter((h) => !isOurs(h));
      n += g.hooks.length - keep.length;
      return { ...g, hooks: keep };
    }).filter((g) => !g || !Array.isArray(g.hooks) || g.hooks.length);
    if (!hooks[ev].length) delete hooks[ev];
  }
  return n;
}

function addOurs(json, t, h) {
  removeOurs(json);
  json.hooks = json.hooks && typeof json.hooks === 'object' ? json.hooks : {};
  (json.hooks.PostToolUse = json.hooks.PostToolUse || []).push({ matcher: t.editMatcher, hooks: [h.edit] });
  (json.hooks.UserPromptSubmit = json.hooks.UserPromptSubmit || []).push({ hooks: [h.prompt] });
  if (h.bash) {
    const codex = t.agent === 'Codex'; // Codex의 matcher는 정규식이고 PostToolUseFailure가 없다
    for (const ev of codex ? ['PreToolUse', 'PostToolUse'] : ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) {
      (json.hooks[ev] = json.hooks[ev] || []).push({ matcher: codex ? '^Bash$' : 'Bash', hooks: [h.bash] });
    }
  }
  return json;
}

/** 우리 훅 항목: [{ ev, matcher, h }] */
function oursOf(json) {
  const out = [];
  for (const [ev, groups] of Object.entries((json && json.hooks) || {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of (g && g.hooks) || []) if (isOurs(h)) out.push({ ev, matcher: (g && g.matcher) || '', h });
    }
  }
  return out;
}

/** 항목이 실행하는 스크립트의 파일 이름: Claude Code는 args[0], Codex는 command의 두 번째 따옴표 경로 */
function scriptName(h) {
  const p = Array.isArray(h.args) ? h.args[0] : (String(h.command).match(/"[^"]*"\s+"([^"]+)"/) || [])[1];
  return String(p || '').split(/[\\/]/).pop();
}

/** 우리 항목의 (이벤트, matcher, 스크립트 이름) 묶음: 정렬·중복 없는 글자 목록 */
const shapeOf = (ours) => [...new Set(ours.map((o) => `${o.ev}|${o.matcher}|${scriptName(o.h)}`))].sort();

/** 'none' | 'current' | 'broken'(가리키는 node가 없음) | 'outdated'(우리 항목은 있으나 지금 등록할 묶음과 다름) */
function stateOf(json, t) {
  const ours = oursOf(json);
  if (!ours.length) return 'none';
  const exe = (h) => (Array.isArray(h.args) ? h.command : (String(h.command).match(/^"([^"]+)"/) || [])[1]);
  if (!ours.every(({ h }) => { try { return fs.statSync(exe(h)).isFile(); } catch { return false; } })) return 'broken';
  // 묶음 비교에는 스크립트 이름만 쓰므로 node 값은 아무거나 된다(폴더 자리에 표시 글자를 넣어 우리 항목으로 알아보게 한다)
  const want = shapeOf(oursOf(addOurs({}, t, handlers('node', MARK, process.platform)[t.agent])));
  return shapeOf(ours).join('\n') === want.join('\n') ? 'current' : 'outdated';
}

/** 설정 파일 읽기: 없으면 {}, 깨졌으면 예외(건드리지 않게) */
function readConfig(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  if (!text.trim()) return {};
  const json = JSON.parse(text);
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('JSON 객체가 아님');
  return json;
}

/** 원본을 .bak으로 남기고, 임시 파일에 쓴 뒤 바꿔 넣는다 */
function writeConfig(file, json) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(json, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

/** 설정 폴더가 있는 에이전트마다 등록 상태 */
function status({ homedir, env } = {}) {
  return targets(homedir, env).filter((t) => fs.existsSync(t.dir)).map((t) => {
    try { return { ...t, state: stateOf(readConfig(t.file), t) }; } catch (e) { return { ...t, state: 'unreadable', error: e.message }; }
  });
}

// ── 기록 찾기 스킬: 에이전트가 Orca에서 한 지난 요청을 orca-history.js로 찾게 알려 준다 ──
function skillFile(agent, homedir) {
  const base = agent === 'Codex' ? path.join(homedir, '.agents', 'skills') : path.join(homedir, '.claude', 'skills');
  return path.join(base, SKILL, 'SKILL.md');
}

function skillText(node, historyScript) {
  const cmd = `"${node}" "${historyScript}"`;
  return `---
name: ${SKILL}
description: Use first when the user asks what an agent changed in an earlier request in Orca (아까·지난번·이전 요청, "그때 바꾼 거", "#2 되돌려") - finds the files, lines, numbers, commit and before/after of past Claude Code/Codex edits. Faster than searching git.
---
${SKILL_MARK}

# Agent Live View request history (Orca)

Every request (one user prompt) whose edits Agent Live View replayed in Orca is recorded per project:
changed files with full before/after content, line counts, the numbered changes shown to the user,
the agent session, and the commit that later contained the change. Read-only commands, run from inside the project:

- \`${cmd} list [--limit N] [--all]\` - recent requests, newest first (\`--all\`: every project)
- \`${cmd} search <words...> [--all]\` - requests whose session name, agent, file paths, number labels or commit messages contain all the words
- \`${cmd} show <request id>\` - per file: changed lines with context, the commit (or "uncommitted"), and paths to the full before/after files

Notes:
- \`search\` does not look inside the code. If it finds nothing, run \`list\` and \`show\` the likely requests (by time and file).
- "#N" numbers belong to one request; the latest request's numbers are what the user sees now.
- To restore or compare an earlier version, open the before/after file paths from \`show\`. Compare with the current file first and keep unrelated later changes.
- Records are kept for the latest 100 requests per project and 15 days by default (Orca Settings → Agent Live View: historyMaxRequests, historyDays).
`;
}

function installSkills({ agents, node, homedir, dir, platform }) {
  const text = skillText(node, script(dir, 'orca-history.js', platform));
  for (const agent of agents) {
    const f = skillFile(agent, homedir);
    let old = null;
    try { old = fs.readFileSync(f, 'utf8'); } catch { /* 없음 */ }
    if (old === text) continue;
    if (old !== null && !old.includes(SKILL_MARK)) continue; // 같은 이름의 남의 스킬은 건드리지 않는다
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
}

function removeSkills({ homedir }) {
  for (const agent of ['Claude Code', 'Codex']) {
    const f = skillFile(agent, homedir);
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (text.includes(SKILL_MARK)) fs.rmSync(path.dirname(f), { recursive: true, force: true });
  }
}

/** 등록(이미 있으면 새것으로 바꿈). 결과: [{ agent, file, ok, error? }] */
function register({ node, homedir, env, platform = process.platform, home }) {
  const dir = hooksDir(home);
  const all = handlers(node, dir, platform);
  const result = status({ homedir, env }).map((t) => {
    if (t.state === 'unreadable') return { agent: t.agent, file: t.file, ok: false, error: t.error };
    try {
      writeConfig(t.file, addOurs(readConfig(t.file), t, all[t.agent]));
      return { agent: t.agent, file: t.file, ok: true };
    } catch (e) { return { agent: t.agent, file: t.file, ok: false, error: e.message }; }
  });
  try {
    installSkills({ agents: result.filter((x) => x.ok).map((x) => x.agent), node, homedir, dir, platform });
  } catch { /* 스킬은 덤: 실패해도 훅 등록은 된 것 */ }
  return result;
}

/** 해제. 결과: [{ agent, file, removed, error? }] */
function unregister({ homedir, env } = {}) {
  try { removeSkills({ homedir }); } catch { /* 훅 해제는 계속 */ }
  return targets(homedir, env).filter((t) => fs.existsSync(t.file)).map((t) => {
    try {
      const json = readConfig(t.file);
      const removed = removeOurs(json);
      if (removed) writeConfig(t.file, json);
      return { agent: t.agent, file: t.file, removed };
    } catch (e) { return { agent: t.agent, file: t.file, removed: 0, error: e.message }; }
  });
}

module.exports = { MARK, SKILL, HOOK_FILES, hooksDir, installHookFiles, handlers, status, register, unregister };
