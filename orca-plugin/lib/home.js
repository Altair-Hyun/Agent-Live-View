// Orca 플러그인의 홈(~/.claude/orca-live-view)과 "Orca가 띄운 에이전트인가" 판별.
// VS Code 확장의 홈(~/.claude/agent-live-view)과 완전히 나눈다: VS Code 확장은 제거될 때 자기 홈을 통째로 지우고,
// 명령에 'agent-live-view'가 들어간 훅 항목을 자기 것으로 보고 다시 등록할 때 지운다.
// 공유 lib(marks·history)은 AGENT_LIVE_VIEW_HOME을 읽으므로, useOrcaHome()으로 그 값을 Orca 홈으로 맞춘다.
'use strict';
const os = require('os');
const path = require('path');

/** Orca 홈. 테스트·사용자는 ORCA_LIVE_VIEW_HOME으로 바꿀 수 있다 */
function orcaHome(env = process.env, homedir = os.homedir()) {
  return env.ORCA_LIVE_VIEW_HOME || path.join(homedir, '.claude', 'orca-live-view');
}

/** 공유 lib이 Orca 홈을 쓰게 AGENT_LIVE_VIEW_HOME을 맞추고, 그 경로를 돌려준다 */
function useOrcaHome(env = process.env) {
  const home = orcaHome(env);
  env.AGENT_LIVE_VIEW_HOME = home;
  return home;
}

/** Orca가 띄운 에이전트(채팅·터미널)인가. 둘 다 ORCA_APP_VERSION을 가진다(2026-12-16 확인) */
function isOrcaAgent(env) {
  return Boolean(env && env.ORCA_APP_VERSION);
}

const inboxDir = (home) => path.join(home, 'inbox');

const bashDir = (home) => path.join(home, 'bash');

/** 전달 폴더의 이벤트 파일 이름: 시간 순으로 정렬되게 13자리 밀리초-프로세스-난수 (VS Code 버전과 같은 형식) */
const eventName = (ts) => `${String(ts).padStart(13, '0')}-${process.pid}-${Math.floor(Math.random() * 1e6)}.json`;

/** Orca가 에이전트에 심어 준 식별자: 채팅은 세션 ID, 터미널은 칸 키. 없으면 null */
function orcaIds(env) {
  return { session: (env && env.ORCA_AGENT_SESSION_ID) || null, pane: (env && env.ORCA_PANE_KEY) || null };
}

module.exports = { orcaHome, useOrcaHome, isOrcaAgent, inboxDir, bashDir, orcaIds, eventName };
