#!/usr/bin/env node
// Orca 수정 훅(PostToolUse) — Claude Code·Codex 공용
// Orca가 띄운 에이전트(채팅·터미널)가 파일을 고친 직후, 공유 edit-hook.js의 buildEvent로 이벤트를 만들어
// Orca 홈의 전달 폴더(~/.claude/orca-live-view/inbox)에 남긴다. Orca 플러그인 워커가 읽어 재생한다.
// Orca 밖(예: VS Code)의 에이전트, 워커가 꺼져 있을 때, AGENT_LIVE_VIEW_DISABLE이면 아무것도 쓰지 않는다.
// 무엇을 하든 exit 0, 출력 없음: 에이전트 작업을 절대 막지 않는다.
'use strict';
const path = require('path');

// 함께 복사된 모듈을 읽는다. 일부가 없으면(지우는 도중 등) 아무것도 하지 않는다: 오류를 내면 에이전트마다 훅 오류가 뜬다
let mods = null;
try {
  mods = { ...require('../lib/home'), ...require('../shared/edit-hook'), ...require('../shared/lib/marks') };
} catch { mods = null; }

/** 이름이 시간 순으로 정렬되게: 13자리 밀리초-프로세스-난수 (VS Code 버전과 같은 형식) */
const eventName = (ts) => `${String(ts).padStart(13, '0')}-${process.pid}-${Math.floor(Math.random() * 1e6)}.json`;

/** 훅 입력 → Orca 전달 폴더에 이벤트를 쓰고 그 경로를 돌려준다. 쓰지 않으면 null */
async function writeEvent(input, { env = process.env, home } = {}) {
  if (!mods) return null;
  const { orcaHome, isOrcaAgent, inboxDir, orcaIds, buildEvent, extensionRunning, writeJsonAtomic } = mods;
  if (env.AGENT_LIVE_VIEW_DISABLE || !isOrcaAgent(env)) return null;
  const dir = home || orcaHome(env);
  if (!extensionRunning(dir)) return null; // 읽어 갈 워커가 없다(꺼짐·제거됨)
  const ev = await buildEvent(input, env);
  if (!ev) return null;
  ev.orca = orcaIds(env); // 워커가 이 편집이 어느 카드(워크스페이스)의 것인지 찾는 데 쓴다
  const f = path.join(inboxDir(dir), eventName(ev.ts));
  writeJsonAtomic(f, ev); // 임시 이름으로 쓴 뒤 옮김(700/600)
  return f;
}

async function main() {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  await writeEvent(JSON.parse(raw));
}

if (require.main === module) {
  main().catch(() => {}).finally(() => process.exit(0));
}

module.exports = { writeEvent, eventName };
