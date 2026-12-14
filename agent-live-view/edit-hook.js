#!/usr/bin/env node
// 수정 훅(PostToolUse) — Claude Code·Codex 공용, macOS·Windows·Linux
// 에이전트가 파일을 고친 직후 "누가·어느 파일을·무엇으로 바꿨는지"와 (화면 파일이면) 켜진 개발 서버 주소를
// 전달 폴더(~/.claude/agent-live-view/inbox)에 남긴다. VS Code의 Agent Live View 확장이 읽어 재생한다.
//
// 끄기: AGENT_LIVE_VIEW_DISABLE=1, 또는 VS Code에서 "Agent Live View: 훅 해제".
// 전달 파일에는 수정 내용(코드 일부)이 들어간다. 확장이 읽는 즉시 지우고, 남은 파일은 1분 뒤 정리한다.
// 무엇을 하든 exit 0, 출력 없음: 에이전트 작업을 절대 막지 않는다.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parsePatch } = require('./lib/replay');
const { projectRoot, writeJsonAtomic, extensionRunning } = require('./lib/marks');
const { UI_FILE_RE, findDevServer } = require('./lib/devserver');

/** VS Code·Cursor 안에서 실행된 에이전트인가 */
function inEditor(env) {
  return env.TERM_PROGRAM === 'vscode'                  // 편집기 통합 터미널
    || env.CLAUDE_CODE_ENTRYPOINT === 'claude-vscode'     // Claude Code 확장(사이드바)
    || !!env.VSCODE_IPC_HOOK_CLI;                         // 편집기가 띄운 프로세스
}

/** 고친 파일 목록(삭제 파일 제외, 절대 경로) */
function editedFiles(input) {
  const ti = input.tool_input || {};
  const cwd = input.cwd || process.cwd();
  const abs = (p) => path.resolve(cwd, p); // 상대 경로를 풀고, Windows에서는 / 를 \ 로 맞춘다
  switch (input.tool_name) {
    case 'Edit': case 'MultiEdit': case 'Write':
      return ti.file_path ? [abs(ti.file_path)] : [];
    case 'apply_patch':
      return parsePatch(ti.command || ti.input || '', cwd).filter((f) => f.kind !== 'delete').map((f) => f.file);
    default:
      return [];
  }
}

/** 훅 입력 → 전달할 이벤트(고친 파일이 없으면 null) */
async function buildEvent(input, env = process.env) {
  const files = [...new Set(editedFiles(input))];
  const snapshots = {};
  let uiFile = null;
  for (const f of files) {
    let text;
    try { if (!fs.statSync(f).isFile()) continue; text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    snapshots[f] = text;
    if (UI_FILE_RE.test(f)) uiFile = f;
  }
  if (!Object.keys(snapshots).length) return null;

  let url = null;
  if (uiFile) {
    if (env.AGENT_LIVE_VIEW_PREVIEW_URL) url = env.AGENT_LIVE_VIEW_PREVIEW_URL;
    else {
      const cwd = input.cwd;
      const inCwd = cwd && path.resolve(uiFile).startsWith(path.resolve(cwd) + path.sep);
      url = await findDevServer(projectRoot(inCwd ? cwd : path.dirname(uiFile)));
    }
  }

  const ti = input.tool_input || {};
  const tool = input.tool_name;
  return {
    v: 1,
    agent: tool === 'apply_patch' || 'turn_id' in input ? 'Codex' : 'Claude Code',
    subagent: input.agent_type || null,
    // 요청 기록에서 세션 이름을 읽고 원래 대화로 돌아가는 데 쓴다(Claude Code·Codex 공통 필드)
    session: { id: input.session_id || null, transcript: input.transcript_path || null },
    tool,
    cwd: input.cwd,
    file: ti.file_path || null,
    edits: tool === 'Edit' ? [{ old: ti.old_string || '', new: ti.new_string || '' }]
      : tool === 'MultiEdit' ? (ti.edits || []).map((e) => ({ old: e.old_string || '', new: e.new_string || '' }))
        : null,
    original: (input.tool_response && typeof input.tool_response === 'object' && input.tool_response.originalFile) ?? null,
    patch: tool === 'apply_patch' ? (ti.command || ti.input || null) : null,
    snapshots,
    preview_url: url,
    ts: Date.now(),
  };
}

function inboxDir(env = process.env) {
  return env.AGENT_LIVE_VIEW_INBOX || path.join(os.homedir(), '.claude', 'agent-live-view', 'inbox');
}

/** 이름이 시간 순으로 정렬되게: 13자리 밀리초-프로세스-난수 */
function eventName(ts) {
  return `${String(ts).padStart(13, '0')}-${process.pid}-${Math.floor(Math.random() * 1e6)}.json`;
}

async function main() {
  const env = process.env;
  if (env.AGENT_LIVE_VIEW_DISABLE || !inEditor(env)) return;
  if (!extensionRunning()) return; // 읽어 갈 확장이 없다(꺼짐·제거됨): 아무것도 쓰지 않는다
  let raw = '';
  for await (const c of process.stdin) raw += c;
  const input = JSON.parse(raw);
  const ev = await buildEvent(input, env);
  if (!ev) return;
  writeJsonAtomic(path.join(inboxDir(env), eventName(ev.ts)), ev); // 임시 이름으로 쓴 뒤 옮김(700/600)
}

if (require.main === module) {
  main().catch(() => {}).finally(() => process.exit(0));
}

module.exports = { inEditor, editedFiles, buildEvent };
