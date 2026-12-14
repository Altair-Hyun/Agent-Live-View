// 훅 등록·해제: Claude Code(~/.claude/settings.json)와 Codex(~/.codex/hooks.json)에 Agent Live View 훅을 넣고 뺀다.
// - 훅 파일은 확장 폴더(버전마다 이름이 바뀜)가 아니라 ~/.claude/agent-live-view/hooks/ 에 복사해 두고 그곳을 가리킨다.
// - 설정 파일에는 우리 항목만 더하고 뺀다. 바꾸기 전 원본은 .bak으로 남긴다. 읽을 수 없는 파일은 건드리지 않는다.
// - Claude Code: 셸 없이 실행 파일을 바로 띄우는 방식(command + args)이라 macOS·Windows가 같다.
// - Codex: command(macOS·Linux 셸)와 commandWindows(Windows PowerShell)를 함께 적는다.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

/** 확장 폴더 → 훅 폴더로 복사할 파일(질문·수정 훅과 그 훅이 쓰는 모듈) */
const HOOK_FILES = ['edit-hook.js', 'prompt-hook.js', 'history.js', 'lib/marks.js', 'lib/replay.js', 'lib/devserver.js', 'lib/history.js'];
const MARK = 'agent-live-view'; // 우리 항목 알아보기: 명령·인자에 이 글자가 들어 있다(이전 쉘 방식 포함)

const hooksHome = (home = os.homedir()) => path.join(home, '.claude', 'agent-live-view', 'hooks');

function targets(home = os.homedir(), env = process.env) {
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  return [
    { agent: 'Claude Code', dir: path.join(home, '.claude'), file: path.join(home, '.claude', 'settings.json'), editMatcher: 'Edit|Write|MultiEdit' },
    { agent: 'Codex', dir: codexHome, file: path.join(codexHome, 'hooks.json'), editMatcher: '^apply_patch$' },
  ];
}

/** 훅 파일을 복사한다(내용이 같으면 건너뜀). 바뀐 파일 수를 돌려준다. */
function installHookFiles(srcDir, destDir = hooksHome()) {
  let changed = 0;
  for (const rel of HOOK_FILES) {
    const src = path.join(srcDir, rel), dst = path.join(destDir, rel);
    const data = fs.readFileSync(src);
    let old = null;
    try { old = fs.readFileSync(dst); } catch { /* 없음 */ }
    if (old && old.equals(data)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, data);
    changed++;
  }
  return changed;
}

/** PATH에서 node 실행 파일을 찾는다. 없으면 흔한 설치 위치, 그래도 없으면 null */
function findNode(env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const names = win ? ['node.exe'] : ['node'];
  const dirs = String(env.PATH || env.Path || '').split(win ? ';' : ':').filter(Boolean);
  if (win) dirs.push(path.join(env.ProgramFiles || 'C:\\Program Files', 'nodejs'));
  else dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  for (const d of dirs) {
    for (const n of names) {
      const p = path.join(d, n);
      try { fs.accessSync(p, win ? fs.constants.F_OK : fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* 다음 */ }
    }
  }
  return null;
}

/** 등록할 훅 항목 */
function handlers(node, dir, platform = process.platform) {
  const edit = path.join(dir, 'edit-hook.js'), prompt = path.join(dir, 'prompt-hook.js');
  const posix = (script) => `"${node}" "${script}"`;
  const codex = (script, timeout) => {
    const h = { type: 'command', command: posix(script), timeout };
    if (platform === 'win32') h.commandWindows = `& "${node}" "${script}"`; // PowerShell은 따옴표 경로 앞에 &가 있어야 실행
    return h;
  };
  return {
    'Claude Code': {
      edit: { type: 'command', command: node, args: [edit], timeout: 10 },
      prompt: { type: 'command', command: node, args: [prompt], timeout: 5 },
    },
    Codex: { edit: codex(edit, 10), prompt: codex(prompt, 5) },
  };
}

const isOurs = (h) => JSON.stringify(h || {}).includes(MARK);

/** 설정 JSON에서 우리 항목을 뺀다(비게 된 묶음·이벤트도 정리). 뺀 항목 수를 돌려준다. */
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

/** 우리 항목을 새것으로 바꿔 넣는다(이전 방식 항목은 지우고). */
function addOurs(json, t, h) {
  removeOurs(json);
  json.hooks = json.hooks && typeof json.hooks === 'object' ? json.hooks : {};
  (json.hooks.PostToolUse = json.hooks.PostToolUse || []).push({ matcher: t.editMatcher, hooks: [h.edit] });
  (json.hooks.UserPromptSubmit = json.hooks.UserPromptSubmit || []).push({ hooks: [h.prompt] });
  return json;
}

/** 등록 상태: 'none' | 'current'(지금 방식) | 'legacy'(이전 쉘 방식) | 'broken'(가리키는 node·훅 파일이 없음) */
function stateOf(json, dir = hooksHome()) {
  const ours = [];
  for (const groups of Object.values((json && json.hooks) || {})) {
    for (const g of Array.isArray(groups) ? groups : []) for (const h of (g && g.hooks) || []) if (isOurs(h)) ours.push(h);
  }
  if (!ours.length) return 'none';
  if (!ours.every((h) => JSON.stringify(h).includes(JSON.stringify(dir).slice(1, -1)))) return 'legacy';
  const exe = (h) => (Array.isArray(h.args) ? h.command : (String(h.command).match(/^"([^"]+)"/) || [])[1]);
  return ours.every((h) => { try { return fs.statSync(exe(h)).isFile(); } catch { return false; } }) ? 'current' : 'broken';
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

/** 설치된 에이전트(설정 폴더가 있는 것)마다 등록 상태를 본다 */
function status(opts = {}) {
  const dir = opts.hooksDir || hooksHome(opts.home);
  return targets(opts.home, opts.env).filter((t) => fs.existsSync(t.dir)).map((t) => {
    try { return { ...t, state: stateOf(readConfig(t.file), dir) }; } catch (e) { return { ...t, state: 'unreadable', error: e.message }; }
  });
}

/** 등록(이미 있으면 새것으로 바꿈). 결과: [{ agent, file, ok, error? }] */
// ── 기록 찾기 스킬: 에이전트가 지난 요청을 history.js 로 찾을 수 있게 알려 준다 ──
const SKILL = 'agent-live-view-history';
const SKILL_MARK = '<!-- installed by the Agent Live View extension; removed when its hooks are unregistered -->';

/** 에이전트마다 스킬을 읽는 자리(Claude Code: ~/.claude/skills, Codex: ~/.agents/skills) */
function skillFile(agent, home = os.homedir()) {
  const base = agent === 'Codex' ? path.join(home, '.agents', 'skills') : path.join(home, '.claude', 'skills');
  return path.join(base, SKILL, 'SKILL.md');
}

/** 스킬 내용. 명령은 훅과 같은 node·같은 폴더의 history.js 를 가리킨다. */
function skillText(node, dir) {
  const q = (s) => `"${s}"`;
  const cmd = `${q(node)} ${q(path.join(dir, 'history.js'))}`;
  return `---
name: ${SKILL}
description: Use first when the user asks what an agent changed in an earlier request (아까·지난번·이전 요청, "그때 바꾼 거", "#2 되돌려") - finds the files, lines, numbers, commit and before/after of past Claude Code/Codex edits. Faster than searching git.
---
${SKILL_MARK}

# Agent Live View request history

Every request (one user prompt) whose edits Agent Live View replayed is recorded per project:
changed files with full before/after content, line counts, the numbered changes shown to the user,
the agent session, and the commit that later contained the change. Read-only commands, run from inside the project:

- \`${cmd} list [--limit N] [--all]\` - recent requests, newest first (\`--all\`: every project)
- \`${cmd} search <words...> [--all]\` - requests whose session name, agent, file paths, number labels or commit messages contain all the words
- \`${cmd} show <request id>\` - per file: changed lines with context, the commit (or "uncommitted"), and paths to the full before/after files

Notes:
- \`search\` does not look inside the code. If it finds nothing, run \`list\` and \`show\` the likely requests (by time and file).
- "#N" numbers belong to one request; the latest request's numbers are what the user sees now.
- To restore or compare an earlier version, open the before/after file paths from \`show\`. Compare with the current file first and keep unrelated later changes.
- Records are kept for the latest 100 requests per project and 15 days by default (VS Code settings \`agentLiveView.historyMaxRequests\`, \`agentLiveView.historyDays\`).
`;
}

/** 스킬을 깔거나 새로 쓴다(내용이 같으면 그대로). 바뀐 개수를 돌려준다. */
function installSkills({ agents, node, home, hooksDir } = {}) {
  const text = skillText(node, hooksDir || hooksHome(home));
  let changed = 0;
  for (const agent of agents) {
    const f = skillFile(agent, home);
    let old = null;
    try { old = fs.readFileSync(f, 'utf8'); } catch { /* 없음 */ }
    if (old === text) continue;
    if (old !== null && !old.includes(SKILL_MARK)) continue; // 같은 이름의 남의 스킬은 건드리지 않는다
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
    changed++;
  }
  return changed;
}

/** 우리가 깐 스킬만 지운다. 지운 개수를 돌려준다. */
function removeSkills({ home } = {}) {
  let removed = 0;
  for (const agent of ['Claude Code', 'Codex']) {
    const f = skillFile(agent, home);
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (!text.includes(SKILL_MARK)) continue;
    fs.rmSync(path.dirname(f), { recursive: true, force: true });
    removed++;
  }
  return removed;
}

function register({ node, home, env, platform, hooksDir } = {}) {
  const dir = hooksDir || hooksHome(home);
  const all = handlers(node, dir, platform);
  const result = status({ home, env, hooksDir: dir }).map((t) => {
    if (t.state === 'unreadable') return { agent: t.agent, file: t.file, ok: false, error: t.error };
    try {
      const json = readConfig(t.file);
      writeConfig(t.file, addOurs(json, t, all[t.agent]));
      return { agent: t.agent, file: t.file, ok: true };
    } catch (e) { return { agent: t.agent, file: t.file, ok: false, error: e.message }; }
  });
  try {
    installSkills({ agents: result.filter((x) => x.ok).map((x) => x.agent), node, home, hooksDir: dir });
  } catch { /* 스킬은 덤: 실패해도 훅 등록은 된 것 */ }
  return result;
}

/** 해제. 결과: [{ agent, file, removed, error? }] */
function unregister({ home, env } = {}) {
  try { removeSkills({ home }); } catch { /* 훅 해제는 계속 */ }
  return targets(home, env).filter((t) => fs.existsSync(t.file)).map((t) => {
    try {
      const json = readConfig(t.file);
      const removed = removeOurs(json);
      if (removed) writeConfig(t.file, json);
      return { agent: t.agent, file: t.file, removed };
    } catch (e) { return { agent: t.agent, file: t.file, removed: 0, error: e.message }; }
  });
}

module.exports = {
  HOOK_FILES, hooksHome, targets, installHookFiles, findNode, handlers, removeOurs, addOurs, stateOf, status, register, unregister,
  SKILL, skillFile, skillText, installSkills, removeSkills,
};
