// VS Code가 이 확장을 완전히 지운 뒤(지우고 나서 VS Code를 다시 시작할 때) 부르는 스크립트.
// package.json의 scripts["vscode:uninstall"]. 별도 node 프로세스로 돌고, vscode API는 없으며, 5초가 지나면 멈춘다.
// 하는 일: Claude Code·Codex 설정에서 우리 훅 항목만 빼고(훅 해제 명령과 같은 함수), 우리 데이터 폴더를 지운다.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { unregister } = require('./lib/hooks-setup');

function cleanup(home = os.homedir(), env = process.env) {
  const result = unregister({ home, env });
  // 훅 파일·전달 폴더·번호 기록·켜짐 표시. 환경 변수로 바꾼 위치가 아니라 정해진 자리만 지운다.
  fs.rmSync(path.join(home, '.claude', 'agent-live-view'), { recursive: true, force: true });
  return result;
}

if (require.main === module) {
  try { cleanup(); } catch { /* 지우는 중이라 알릴 곳이 없다 */ }
}

module.exports = { cleanup };
