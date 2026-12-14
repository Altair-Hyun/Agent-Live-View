#!/usr/bin/env node
// 질문 훅(UserPromptSubmit) — Claude Code·Codex 공용
// 사용자 메시지에 "2번" 같은 번호가 있으면, Agent Live View가 브라우저·코드 칸에 붙인
// 그 번호의 위치(파일·줄·선택자·화면 글자)를 에이전트에게 덧붙여 준다.
// 새 요청이 들어왔으므로 번호는 비운다(다음 수정부터 다시 1번).
// 등록 위치: ~/.claude/settings.json, ~/.codex/hooks.json (UserPromptSubmit)
// 무엇을 하든 exit 0: 메시지 전달을 절대 막지 않는다.
'use strict';
const { extractNumbers, formatContext, loadMarks, resetMarks, projectRoot } = require('./lib/marks');

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw);
    if (!input.cwd) return;
    const root = projectRoot(input.cwd);
    const marks = loadMarks(root);
    if (!marks.length) return;
    const ctx = formatContext(marks, extractNumbers(input.prompt), root);
    resetMarks(root);
    if (ctx) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: ctx },
      }));
    }
  } catch { /* 조용히 통과 */ }
});
