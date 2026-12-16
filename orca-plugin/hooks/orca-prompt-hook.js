#!/usr/bin/env node
// Orca 질문 훅(UserPromptSubmit) — Claude Code·Codex 공용
// Orca가 띄운 에이전트일 때만, Orca 홈의 번호로 공유 prompt-hook.js를 실행한다("2번" → 파일·줄·요소 문맥, 번호 비우기).
// Orca 밖에서는 입력만 읽고 출력 없이 끝낸다. 무엇을 하든 exit 0.
'use strict';

/** 입력만 읽고 출력 없이 끝낸다 */
function quiet() {
  process.stdin.resume();
  process.stdin.on('end', () => process.exit(0));
  process.stdin.on('error', () => process.exit(0));
}

// 함께 복사된 모듈이 일부 없으면(지우는 도중 등) 조용히 끝낸다: 오류를 내면 질문마다 훅 오류가 뜬다
let ran = false;
try {
  const { isOrcaAgent, useOrcaHome } = require('../lib/home');
  if (isOrcaAgent(process.env)) {
    useOrcaHome();
    require('../shared/prompt-hook.js');
    ran = true;
  }
} catch { ran = false; }
if (!ran) quiet();
