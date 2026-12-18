#!/usr/bin/env node
// Orca Bash 훅(PreToolUse·PostToolUse·PostToolUseFailure) — Claude Code·Codex 공용(Codex 셸 명령도 tool_name 'Bash')
// Bash 명령이 파일을 바꾸면 그 결과를 Write 이벤트로 Orca 전달 폴더(inbox)에 남긴다.
// Pre에서 명령 전 상태(스냅숏)를 <홈>/bash/<id>.json에 저장하고, Post에서 읽어 바뀐 파일마다 이벤트를 쓴 뒤 지운다.
// Orca 밖의 에이전트, 워커가 꺼져 있을 때, AGENT_LIVE_VIEW_DISABLE이면 아무것도 하지 않는다.
// 무엇을 하든 exit 0, 출력 없음: 에이전트 작업을 절대 막지 않는다.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// 함께 복사된 모듈을 읽는다. 일부가 없으면(지우는 도중 등) 아무것도 하지 않는다.
// 이 훅은 전역 설정에 있어 Orca 밖 세션의 Bash마다도 돈다: 가벼운 lib/home.js만 먼저 읽고(Orca 에이전트인지 보는 데),
// 나머지(git 비교·shared)는 Orca 에이전트의 Bash일 때만 읽는다
let homeLib = null;
try { homeLib = require('../lib/home'); } catch { homeLib = null; }
let mods; // undefined: 아직 안 읽음, null: 없음
function load() {
  if (mods === undefined) {
    try {
      mods = { ...homeLib, ...require('../lib/bash-edits'), ...require('../shared/lib/marks'), ...require('../shared/lib/devserver') };
    } catch { mods = null; }
  }
  return mods;
}

const STALE_MS = 10 * 60 * 1000; // 남은 스냅숏을 지우는 나이
const DEV_SERVER_MS = 3000; // 개발 서버 찾기 상한: 느린 lsof 때문에 훅 제한(10초)을 넘겨 이벤트를 잃지 않게

/** 시간 안에 못 끝나면 null */
function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([Promise.resolve(promise).catch(() => null), limit]).finally(() => clearTimeout(timer));
}

/** 믿는 워크스페이스 경로(워커가 쓴 workspaces.json). 없거나 깨졌으면 [] — 늘 배열 */
function trustedPaths(home) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, 'workspaces.json'), 'utf8'));
    return j && Array.isArray(j.paths) ? j.paths.filter((p) => typeof p === 'string') : [];
  } catch { return []; }
}

/** tool_use_id, 없으면 세션+명령의 해시 앞 16자. 파일 이름에 안전하게 */
function idOf(input, command) {
  const id = input.tool_use_id
    || crypto.createHash('sha1').update(`${input.session_id}\0${command}`).digest('hex').slice(0, 16);
  return String(id).replace(/[^A-Za-z0-9_-]/g, '_');
}

function sweep(dir, now) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const f = path.join(dir, n);
      if (now - fs.statSync(f).mtimeMs > STALE_MS) fs.rmSync(f, { force: true });
    } catch { /* 무시 */ }
  }
}

/** 훅 입력 → 쓴 파일 경로들(Pre: 스냅숏 하나, Post: 이벤트들, 그 밖: []) */
async function handle(input, { env = process.env, home, now = Date.now, findServer, serverMs = DEV_SERVER_MS } = {}) {
  if (!homeLib || !input || env.AGENT_LIVE_VIEW_DISABLE || !homeLib.isOrcaAgent(env) || input.tool_name !== 'Bash') return [];
  if (!load()) return [];
  const { orcaHome, inboxDir, bashDir, orcaIds, extensionRunning, writeJsonAtomic, projectRoot,
    findDevServer, UI_FILE_RE, takeBefore, findChanges, eventName } = mods;
  const dir = home || orcaHome(env);
  if (!extensionRunning(dir)) return [];
  const command = String((input.tool_input && input.tool_input.command) || '');
  const id = idOf(input, command);
  const snapFile = path.join(bashDir(dir), `${id}.json`);
  const event = input.hook_event_name;

  if (event === 'PreToolUse') {
    sweep(bashDir(dir), Date.now());
    const snap = takeBefore({ command, cwd: input.cwd, at: now(), homedir: os.homedir(), platform: process.platform, trusted: trustedPaths(dir) });
    writeJsonAtomic(snapFile, snap);
    return [snapFile];
  }
  if (event !== 'PostToolUse' && event !== 'PostToolUseFailure') return [];

  let snap;
  try { snap = JSON.parse(fs.readFileSync(snapFile, 'utf8')); } catch { return []; } // Pre 없이 온 Post
  try { fs.rmSync(snapFile, { force: true }); } catch { /* 무시 */ }
  // 많아야 200개, 3초·읽는 내용 8 MiB까지(bash-edits). total은 찾은 수, count는 낸 수
  const { changes, total } = findChanges(snap, { trusted: trustedPaths(dir) });
  if (!changes.length) return [];

  // 화면 파일이 하나라도 있으면 미리보기 주소를 한 번 찾아 모든 이벤트에 같이 쓴다
  let previewUrl = null;
  const ui = changes.find((c) => UI_FILE_RE.test(c.file));
  if (ui) previewUrl = env.AGENT_LIVE_VIEW_PREVIEW_URL || (await withTimeout((findServer || findDevServer)(projectRoot(path.dirname(ui.file))), serverMs)) || null;

  const base = now();
  const out = [];
  changes.forEach((c, i) => {
    const ts = base + i;
    const ev = {
      v: 1, agent: 'turn_id' in input ? 'Codex' : 'Claude Code', subagent: input.agent_type || null,
      session: { id: input.session_id || null, transcript: input.transcript_path || null },
      tool: 'Write', cwd: input.cwd, file: c.file, edits: null, original: c.before, patch: null,
      snapshots: { [c.file]: c.after }, preview_url: previewUrl, ts,
      bash: { id, command: command.slice(0, 1000), count: changes.length, total, index: i },
      orca: orcaIds(env),
    };
    const f = path.join(inboxDir(dir), eventName(ts));
    writeJsonAtomic(f, ev);
    out.push(f);
  });
  return out;
}

async function main() {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  await handle(JSON.parse(raw));
}

if (require.main === module) {
  main().catch(() => {}).finally(() => process.exit(0));
}

module.exports = { handle, withTimeout };
