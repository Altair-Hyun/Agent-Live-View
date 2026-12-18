// Orca 홈과 Orca 에이전트 판별: VS Code 확장의 데이터(~/.claude/agent-live-view)와 겹치지 않아야 한다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { orcaHome, useOrcaHome, isOrcaAgent, inboxDir, orcaIds, bashDir } = require('../lib/home');

test('기본 Orca 홈은 ~/.claude/orca-live-view', () => {
  assert.equal(orcaHome({}, '/u'), path.join('/u', '.claude', 'orca-live-view'));
});

test('ORCA_LIVE_VIEW_HOME으로 바꾼다', () => {
  assert.equal(orcaHome({ ORCA_LIVE_VIEW_HOME: '/t/h' }, '/u'), '/t/h');
});

test("Orca 홈 경로에 'agent-live-view' 글자가 없다(VS Code 확장이 자기 것으로 알아보는 글자)", () => {
  assert.ok(!orcaHome({}, '/u').includes('agent-live-view'));
});

test('useOrcaHome은 공유 lib이 읽는 AGENT_LIVE_VIEW_HOME을 Orca 홈으로 맞춘다', () => {
  const env = { ORCA_LIVE_VIEW_HOME: '/t/h', AGENT_LIVE_VIEW_HOME: '/vscode/home' };
  assert.equal(useOrcaHome(env), '/t/h');
  assert.equal(env.AGENT_LIVE_VIEW_HOME, '/t/h');
});

test('Orca 에이전트 판별: Orca 채팅·터미널은 참, VS Code 터미널과 빈 환경은 거짓', () => {
  assert.equal(isOrcaAgent({ ORCA_APP_VERSION: '1.4.310', CLAUDE_CODE_ENTRYPOINT: 'orca' }), true);
  assert.equal(isOrcaAgent({ ORCA_APP_VERSION: '1.4.310', TERM_PROGRAM: 'Orca' }), true);
  assert.equal(isOrcaAgent({ TERM_PROGRAM: 'vscode', VSCODE_IPC_HOOK_CLI: '/x' }), false);
  assert.equal(isOrcaAgent({}), false);
});

test('inboxDir는 홈 아래 inbox', () => {
  assert.equal(inboxDir('/t/h'), path.join('/t/h', 'inbox'));
});

test('orcaIds: 채팅 세션 ID와 칸 키를 읽고, 없으면 null', () => {
  assert.deepEqual(orcaIds({ ORCA_AGENT_SESSION_ID: 'S1', ORCA_PANE_KEY: 'P1' }), { session: 'S1', pane: 'P1' });
  assert.deepEqual(orcaIds({}), { session: null, pane: null });
});

test('bashDir는 홈 아래 bash', () => {
  assert.equal(bashDir('/t/h'), path.join('/t/h', 'bash'));
});

test('eventName: 13자리 밀리초-프로세스-난수.json(시간 순 정렬), 수정 훅도 같은 함수를 내보낸다', () => {
  const { eventName } = require('../lib/home');
  assert.match(eventName(1234), new RegExp(`^0000000001234-${process.pid}-\\d+\\.json$`));
  assert.equal(require('../hooks/orca-edit-hook').eventName, eventName);
});
