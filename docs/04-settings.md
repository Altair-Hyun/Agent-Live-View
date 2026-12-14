# 설정

모든 설정은 VS Code 설정창의 체크박스·숫자 칸으로 바꿉니다. 설정창에서 `agentLiveView`로 찾거나, 확장 화면의 Agent Live View 톱니 → Settings로 들어갑니다(`@ext:altair.agent-live-view`). 바꾸면 창을 다시 불러오지 않아도 바로 반영됩니다.

| 순서 | 설정 | 기본값 | 뜻 | 껐을 때 |
|---|---|---|---|---|
| 0 | `agentLiveView.enabled` | 켜짐 | 전체 켜기/끄기. 상태 표시줄 버튼과 같음 | 아무것도 보여 주지 않음(수정 알림은 버림) |
| 1 | `agentLiveView.typingReplay` | 켜짐 | 한 글자씩 쳐서 보여 줌 | 결과만 바로 보여 주고, 바뀐 곳으로 화면만 옮김 |
| 2 | `agentLiveView.typingSpeed` | 45 | 초당 입력 글자 수(최소 5) | — |
| 3 | `agentLiveView.highlightSeconds` | 6 | 바뀐 줄 초록 강조 시간(초) | 0이면 강조 안 함 |
| 4 | `agentLiveView.openBrowser` | 켜짐 | 화면 파일을 고치면 내장 브라우저를 띄움 | 브라우저를 열지 않음(이미 열린 화면에는 번호가 계속 감) |
| 5 | `agentLiveView.numberBadges` | 켜짐 | 브라우저 네모·목록·코드 줄 옆 번호 | 화면의 번호를 모두 지움. **번호 기록은 계속**하므로 다시 켜면 곧바로 보임 |
| 6 | `agentLiveView.numberReferences` | 켜짐 | "#2"·"2번"을 에이전트에게 풀어 줌 | 질문 훅이 아무것도 붙이지 않음(번호는 그래도 새 요청 때 비움) |
| 7 | `agentLiveView.agents.claudeCode` | 켜짐 | Claude Code 수정 보여 주기 | Claude Code 수정 알림을 버림 |
| 8 | `agentLiveView.agents.codex` | 켜짐 | Codex 수정 보여 주기 | Codex 수정 알림을 버림 |
| 9 | `agentLiveView.historyMaxRequests` | 100 | 요청 기록: 프로젝트마다 최근 몇 개까지 남길지(1~1000) | — |
| 10 | `agentLiveView.historyDays` | 15 | 요청 기록: 며칠까지 남길지(1~365). 개수와 기간 중 하나라도 넘으면 오래된 것부터 지움 | — |

**기록 보관 설정:** 사이드바 위쪽 ⚙ 버튼을 누르면 설정창이 이 두 개만 보이게 열립니다. 바꾸면 바로 정리하고 사이드바 맨 위 안내문도 바뀝니다. 범위를 벗어난 값(설정 파일에 직접 넣은 값 포함)은 가장 가까운 끝값으로 씁니다.

**`numberReferences`가 파일로도 저장되는 이유:** 질문 훅은 VS Code 밖(에이전트 프로세스)에서 돌기 때문에 VS Code 설정을 읽을 수 없습니다. 그래서 확장이 켜질 때와 설정이 바뀔 때 `~/.claude/agent-live-view/prefs.json`에 적어 두고, 훅이 그 파일을 읽습니다. 파일이 없으면 모두 켜진 것으로 봅니다.

## 환경 변수

| 변수 | 쓰는 곳 | 뜻 |
|---|---|---|
| `AGENT_LIVE_VIEW_DISABLE=1` | 수정 훅 | 수정 훅을 잠깐 끔 |
| `AGENT_LIVE_VIEW_PREVIEW_URL` | 수정 훅 | 개발 서버 주소를 직접 지정(기본은 자동으로 찾음) |
| `AGENT_LIVE_VIEW_INBOX` | 수정 훅 | 전달 폴더 위치 바꾸기(테스트용) |
| `AGENT_LIVE_VIEW_HOME` | 확장·질문 훅 | 저장 폴더(`~/.claude/agent-live-view`) 바꾸기(테스트용) |

## 명령

| 명령 | 어디서 | 하는 일 |
|---|---|---|
| `Agent Live View: 켜기/끄기` (`agentLiveView.toggle`) | 명령 팔레트, 상태 표시줄 버튼 | `enabled`를 뒤집음 |
| `실제 파일 열기` (`agentLiveView.openRealFile`) | 재생 탭 오른쪽 위 아이콘, 명령 팔레트 | 지금 재생 탭의 실제 파일을 같은 줄로 엶 |
| `Agent Live View: 훅 등록 (Claude Code·Codex)` (`agentLiveView.registerHooks`) | 명령 팔레트, 처음 켤 때 알림 | 설치된 에이전트의 설정 파일에 훅을 넣음(이미 있으면 새것으로 바꿈) |
| `Agent Live View: 훅 해제` (`agentLiveView.unregisterHooks`) | 명령 팔레트 | 우리 훅 항목과 기록 찾기 스킬만 지움 |
| `Agent Live View 기록: 새로 고침` | 사이드바 위쪽 | 목록을 다시 그림 |
| `Agent Live View 기록: 보관 설정` | 사이드바 위쪽 ⚙, 명령 팔레트 | 설정창을 기록 보관 설정 두 개만 보이게 엶 |
| `Agent Live View 기록: 이 프로젝트 기록 지우기` / `모든 기록 지우기` | 사이드바 위쪽·"…", 명령 팔레트 | 확인을 받고 기록을 지움 |
| 다시 보기·전 화면 보기·후 화면 보기·대화 열기·전후 비교 | 사이드바 요청·파일·번호 줄 | [동작](02-behavior.md#사이드바) 참고 |
