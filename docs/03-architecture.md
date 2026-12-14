# 구조

## 전체 흐름

```mermaid
flowchart LR
    A[Claude Code / Codex<br>파일 수정] -->|PostToolUse 훅| B[agent-live-view-edit.sh]
    B -->|수정 알림 JSON| C[(~/.claude/agent-live-view/inbox)]
    C -->|1초마다 확인| D[VS Code 확장]
    D --> E[에이전트 칸<br>타이핑 재생·강조·줄 번호]
    D --> F[중계 서버<br>127.0.0.1:임의 포트]
    F -->|SSE| G[내장 브라우저<br>번호 네모·목록]
    D -->|번호 저장| M[(marks/프로젝트.json)]
    H[사용자: '#2 …'] -->|UserPromptSubmit 훅| I[prompt-hook.js]
    M --> I
    I -->|파일·줄·요소 문맥| A
```

**왜 훅인가:** VS Code 확장은 에이전트가 방금 무엇을 고쳤는지 알 방법이 없습니다. 그래서 에이전트의 훅이 수정 직후 작은 알림 파일을 남기고, 확장이 그 폴더를 봅니다.

## 구성 요소

| 파일 | 종류 | 역할 |
|---|---|---|
| `agent-live-view-edit.sh` | 수정 훅(bash) | 누가·어느 파일을·무엇으로 바꿨는지와, 화면 파일이면 개발 서버 주소를 전달 폴더에 남김 |
| `agent-live-view/prompt-hook.js` | 질문 훅(Node) | 질문 속 "#N"을 파일·줄·요소로 풀어 에이전트에게 붙이고, 그 프로젝트 번호를 비움 |
| `agent-live-view/extension.js` | VS Code 확장 본체 | 전달 폴더 감시, 재생, 꾸밈, 칸 배치, 브라우저 열기, 번호 기록, 설정 반영 |
| `agent-live-view/lib/replay.js` | 순수 함수 | 수정 알림 → 바뀌기 전·후 내용, diff → 지우기/치기 단계, 타이핑 계획 |
| `agent-live-view/lib/marks.js` | 순수 함수 + 저장 | 바뀐 곳 설명(줄·선택자·글자), "#N" 해석, 문맥 문장, 번호·설정 파일 저장 |
| `agent-live-view/lib/proxy.js` | 중계 서버 | HTML에 스크립트 한 줄 삽입, HMR(WebSocket) 그대로 통과, SSE로 번호 전송, 연결된 페이지 수 |
| `agent-live-view/media/overlay.js` | 브라우저 스크립트 | 요소 찾기, 초록 네모·번호, "Changed this time" 목록 |
| `agent-live-view-edit.test.sh` | 테스트 | 수정 훅 14개 |
| `agent-live-view/test/*.test.js` | 테스트 | 재생·번호·중계 35개 |

## 수정 훅 (`agent-live-view-edit.sh`)

1. `AGENT_LIVE_VIEW_DISABLE`이 있으면 끝.
2. VS Code·Cursor 안에서 돈 에이전트일 때만 동작(`TERM_PROGRAM=vscode`, `CLAUDE_CODE_ENTRYPOINT=claude-vscode`, `VSCODE_IPC_HOOK_CLI` 중 하나).
3. 고친 파일 목록: `Edit`·`MultiEdit`·`Write`는 `file_path`, Codex `apply_patch`는 패치 본문의 `*** Update/Add File:`·`*** Move to:`.
4. 화면 파일(`jsx tsx js ts mjs cjs vue svelte astro css scss sass less html htm mdx`)이면 개발 서버 주소를 찾음.
5. 고친 파일의 현재 내용(스냅숏)을 모아 전달 파일을 씀. 임시 이름으로 쓴 뒤 옮겨서 반쯤 쓴 파일을 읽지 않게 함.
6. 무엇이 실패해도 출력 없이 `exit 0`.

**수정 알림 형식(v1):**

| 키 | 뜻 |
|---|---|
| `agent` | `Claude Code` 또는 `Codex`(`apply_patch`이거나 `turn_id`가 있으면 Codex) |
| `subagent` | 하위 에이전트 이름(있으면) |
| `tool`, `cwd`, `file` | 도구 이름, 작업 폴더, 고친 파일 |
| `edits` | Edit/MultiEdit의 `{old, new}` 목록 |
| `original` | Write 전 원본(Claude Code가 줄 때) |
| `patch` | Codex 패치 본문 |
| `snapshots` | 파일 경로 → 고친 뒤 내용 |
| `preview_url` | 개발 서버 주소(없으면 null) |
| `ts` | 밀리초 시각 |

## 확장 (`extension.js`)

- **전달 폴더 감시:** 1초마다 `inbox`를 읽어, 이 창이 연 프로젝트의 파일이면 가져가 줄에 세웁니다(`ownsFile`). 꺼진 에이전트(`agents.*`)의 알림은 버립니다.
- **바뀌기 전 내용 만들기(`changesFromEvent`):** 스냅숏(후)에서 `edits`를 거꾸로 한 번 되돌려 전을 만듭니다. Write는 `original`, 없으면 지난번 보여 준 내용을 씁니다. Codex는 패치를 읽어 되돌립니다.
- **재생(`playChange`):** 줄 단위 diff 뒤 줄 안에서 글자 단위로 좁혀 지우기/치기 단계를 만들고 차례로 보여 줍니다. 끝나면 반드시 최종 내용으로 맞춥니다.
- **가상 문서:** 스킴 `agent-live-view`, 경로는 `실제경로 · 에이전트`. 내용은 메모리(`contents`)에 두고, 탭이 모두 닫히면 버립니다.
- **칸·탭:** `agentGroup`(재생 문서가 열린 칸), `homeColumn`(없을 때 자리), `showAgentDoc`(고정 탭으로 열기), `closeOtherAgentTabs`(다른 칸 중복과 지난 요청 탭 정리).
- **번호:** `recordMarks`가 번호를 매겨 저장하고 브라우저로 보냅니다. `checkResets`가 번호 파일이 사라진 것을 보고 새 요청으로 알아챕니다. `applyCodeBadges`가 줄 옆 번호를, `reapplyBadges`가 탭을 바꿀 때 다시 붙입니다.
- **브라우저(`ensureBrowser`):** 중계 서버를 띄우고, 연결된 페이지가 없을 때만 `workbench.action.browser.open`으로 열고 새 탭이면 에이전트 칸 아래로 옮깁니다.

## 저장 위치

모두 `~/.claude/agent-live-view/` 아래(`AGENT_LIVE_VIEW_HOME`으로 바꿀 수 있음). 폴더는 700, 파일은 600.

| 경로 | 내용 | 수명 |
|---|---|---|
| `inbox/*.json` | 수정 알림(코드 일부 포함) | 확장이 읽는 즉시 지움. 남은 건 1분 뒤 지움 |
| `marks/<프로젝트 경로 sha1 앞 16자>.json` | 이번 요청의 번호 목록(파일·줄·선택자·글자·에이전트·색) | 다음 질문 때 질문 훅이 지움 |
| `prefs.json` | VS Code 밖 질문 훅이 읽을 켜기/끄기(`numberReferences`) | 설정이 바뀔 때마다 덮어씀 |

## 프로젝트 기준 폴더

git 최상위 폴더(실제 경로). git이 아니면 그 폴더. 번호와 탭 정리는 이 단위로 합니다.
