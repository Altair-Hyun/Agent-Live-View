# Agent Live View — Orca 플러그인 설계

작성: 2026-12-16 · 기준 Orca 1.4.310 · 상태: 사용자 승인 대기 (구현자 검토 반영함)

## 1. 한 줄 요약

VS Code 확장은 그대로 두고, 같은 저장소에 **Orca 플러그인(`orca-plugin/`)을 추가**한다. Orca에서 에이전트(Orca 채팅이든 터미널의 claude·codex든)가 파일을 고치면, 오른쪽 사이드바 패널에서 **한 글자씩 재생**하고, UI 파일이면 화면을 **2열로 나눠 오른쪽 칸에 웹 화면**을 띄워 바뀐 곳에 번호를 붙인다.

## 2. 왜 만드나

- 사용자는 이제 Orca에서 에이전트를 돌린다. 지금 확장은 VS Code 안에서만 동작한다. 수정 훅이 `TERM_PROGRAM=vscode` 같은 VS Code 환경일 때만 기록하는데, Orca 에이전트의 환경은 `CLAUDE_CODE_ENTRYPOINT=orca`이다.
- 사용자가 가장 원하는 것은 **한 글자씩 재생**이다. 웹 화면의 번호 네모와 "#2로 말하기"는 VS Code 버전과 똑같이 따라온다.
- VS Code 확장을 바꾸는 게 아니라 **추가**하는 것이다. VS Code 쪽 코드와 동작은 한 줄도 달라지지 않아야 한다.

## 3. 목표 · 비목표 · 실패 조건

**목표 (첫 버전)**
1. Orca 채팅과 Orca 터미널에서 돈 Claude Code·Codex의 수정(`Edit`, `MultiEdit`, `Write`, `apply_patch`)을 사이드바 패널에서 한 글자씩 재생한다. 이름표 커서, 지울 글자 빨갛게, 끝나면 초록 강조, 줄 끝 번호 ①②③을 붙인다.
2. UI 파일이 바뀌고 개발 서버가 있으면, 그 프로젝트 워크스페이스를 2열로 나눠 오른쪽 칸에 Orca 내장 브라우저를 열고 번호 네모와 "Changed this time" 목록을 보여 준다.
3. "2번 더 크게"처럼 번호로 말하면 그 위치(파일·줄·요소)를 에이전트에게 함께 보낸다.
4. 요청 기록을 저장한다. 에이전트가 "지난 요청 찾기" 스킬로 Orca 세션의 기록도 찾을 수 있어야 한다.
5. VS Code와 같은 설정 항목을 Orca 설정 화면에 두고, 상태 표시줄에 켜기/끄기 버튼을 둔다. 훅 등록·해제 명령도 둔다.

**비목표 (첫 버전에서 하지 않음)**
- 요청 기록을 둘러보는 화면: 목록, 다시 보기, 전·후 화면 보기, 대화 이어 가기, 비교. 다음 버전에서 한다. 사용자와 합의함.
- SSH·WSL·원격 Orca 서버에서 도는 에이전트.
- Orca 플러그인 카탈로그·Git 배포. 첫 버전은 폴더에서 설치한다(7.9).
- Windows·Linux 손 확인. 손 확인은 macOS에서 하고, Windows·Linux는 CI 테스트만 돈다. VS Code 버전과 같은 수준이다.
- Orca의 에이전트 계정 기능(계정마다 다른 설정 폴더). 2026-12-16 확인 결과 이 컴퓨터에는 Orca가 관리하는 Claude·Codex 계정이 없고 기본 설정 폴더만 쓴다.

**실패 조건 (동작은 해도 실패로 본다)**
- VS Code 확장의 동작, 훅 항목, 데이터(`~/.claude/agent-live-view/`)가 Orca 플러그인 때문에 바뀌거나 지워진다. 반대 방향도 마찬가지다.
- 에이전트 작업이 막히거나 느려진다. 훅은 무슨 일이 있어도 출력 없이 `exit 0`으로 끝나야 한다.
- 사용자가 보던 칸의 초점을 빼앗는다.
- 사용자 프로젝트 파일을 고치거나, 데이터가 이 컴퓨터 밖으로 나간다.

## 4. 사용자 경험 (사용자가 모형으로 확인한 모습)

```
처음 (1열)                          UI 파일을 처음 고친 뒤 (2열)
┌ 에이전트 ──────────┬ 재생 ┐      ┌ 에이전트 ──┬ 웹 화면 ────┬ 재생 ────┐
│ 채팅 또는 터미널    │      │      │ > 버튼 …    │ ①┌────────┐ │ App.jsx  │
│                    │      │  →   │ ● Update…   │  │Save PDF│ │ Save▍PDF │
│                    │      │      │             │  └────────┘ │   ②      │
└────────────────────┴──────┘      └─────────────┴─────────────┴──────────┘
```

1. 사용자는 왼쪽 칸에서 평소처럼 에이전트와 대화한다. 채팅이든 터미널이든 같다.
2. 에이전트가 파일을 고치면 **오른쪽 사이드바의 Agent Live View 패널**에서 한 글자씩 재생된다. 한 요청에서 고친 파일마다 패널 위쪽에 탭이 생기고, 다음 요청이 수정을 시작하면 지난 탭은 정리된다. VS Code 버전과 같은 규칙이다.
3. 고친 파일이 UI 파일이고 개발 서버가 켜져 있으면, 그 워크스페이스가 **2열로 나뉘고** 오른쪽 칸에 웹 화면이 열린다. 초점은 왼쪽에 그대로 있다. 바뀐 요소에는 초록 테두리(6초), 번호(다음 질문까지), 이름표가 붙고, 오른쪽 아래에 "Changed this time" 목록이 뜬다. 번호 네모의 모양은 지금 `overlay.js` 그대로다.
4. 오른쪽 칸이 이미 있으면 다시 나누지 않고 그 칸을 계속 쓴다. 화면 갱신은 개발 서버의 자동 반영(HMR)이 맡는다.
5. "2번 더 크게"라고 보내면 에이전트는 `#2 = src/App.jsx line 5 (.btn) — on-screen text 'Save PDF'` 같은 문맥을 함께 받는다. 새 질문을 보내면 번호는 1부터 다시 매긴다.

## 5. Orca에서 확인한 제약 (1.4.310 문서·CLI 기준)

| 사실 | 설계에 미치는 영향 |
|---|---|
| 패널은 **오른쪽 사이드바에만** 놓인다. 편집기에 꾸밈(decoration)을 그리는 API는 없다 | 재생 화면은 패널 안에서 직접 그린다 |
| 플러그인 API에 **내장 브라우저를 여는 기능이 없다**. **패널을 앞으로 꺼내는 기능도 없다** | `orca` CLI(`tab create`, `plugin open`)를 워커에서 부른다. 공식 플러그인 API가 아니므로 실패에 대비한다 |
| 패널은 플러그인 파일 밖으로 네트워크를 쓰지 못한다(`127.0.0.1` 포함) | 웹 화면을 패널 안에 넣을 수 없다. 브라우저 칸을 따로 연다 |
| 워커는 Node 프로세스(`trusted-worker`)다. 파일·소켓·자식 프로세스를 쓸 수 있다 | 중계 서버(`lib/proxy.js`)와 전달 폴더 감시를 워커에서 돌린다 |
| 할 일이 없는 워커는 멈췄다가 다시 시작된다. 단, `statusBarItems`가 있으면 플러그인이 켜져 있는 동안 계속 돈다 | 상태 표시줄 항목을 선언해 워커와 중계 서버를 살려 둔다 |
| 워커→패널 메시지는 한 번에 256 KiB, 10초에 200개까지다 | 글자마다 보내지 않는다. 수정 한 건의 재생 계획을 한 번에 보내고 패널이 혼자 재생한다 |
| 플러그인은 자기 폴더 밖 파일(`..`)을 읽지 못한다 | 공유 코드는 `orca-plugin/` 안에 복사본으로 둔다 |
| Orca의 `agent.tool.after` 훅은 "Orca 터미널의 에이전트" 대상이다. **이 채팅 세션에는 Orca 훅 연결 값(`ORCA_AGENT_HOOK_PORT`)이 없다** | 채팅까지 잡으려면 Orca 훅 대신 **우리 에이전트 훅**을 쓴다 |
| 플러그인에는 제거 시점에 불리는 훅이 없다(VS Code의 `vscode:uninstall` 같은 것) | 제거 전에 "훅 해제"를 안내한다. 해제를 잊어도 훅은 아무것도 쓰지 않게 만든다 |

## 6. 고려한 방법과 고른 것

### 6.1 재생을 어디에 그릴지 — **사이드바 패널 (사용자가 고름)**
- **A. 오른쪽 사이드바 HTML 패널 ← 선택.** 공식 기능만 쓰고 에이전트 칸 옆에 늘 보인다. 대신 폭이 좁고, 패널이 닫혀 있으면 보이지 않는다(7.6 참고).
- B. 브라우저 탭에 재생 페이지를 띄우는 방법. 더 넓지만 터미널 칸을 반으로 줄이고 CLI 우회에 기댄다.
- C. 전용 확장자의 커스텀 편집기. 열 파일이 프로젝트 안에 실제로 있어야 해서 "실제 파일을 건드리지 않는다" 원칙과 부딪힌다.

### 6.2 웹 화면을 어떻게 띄울지 — **오른쪽 열로 분할 (사용자가 고름)**
- **`orca tab create --url <중계 주소> --worktree path:<프로젝트> --split right` ← 선택.** 사용자가 원한 "2열"이다.
- 아래로 분할(`--split down`): 사용자가 싫다고 함.
- 같은 탭 줄에 탭만 추가: 웹 화면을 보려면 탭을 눌러야 한다. 6초 테두리를 놓친다.
- 주소 복사만(공식 기능만): CLI가 실패할 때의 대안으로 남긴다.

### 6.3 수정을 어떻게 알아챌지 — **우리 에이전트 훅**
- **Claude Code `PostToolUse` / Codex 훅으로 Orca 전용 수정 훅을 등록한다 ← 선택.** VS Code 버전과 같은 구조라 검증된 코드(`buildEvent`)를 그대로 쓴다. 에이전트가 훅을 기다려 주므로 그 순간의 파일 내용이 정확하다. 채팅도 Claude Code라서 같은 설정 파일의 훅을 읽는다(구현 첫 단계에서 확인, 8장).
- Orca의 `agent.tool.after` 훅: 등록이 필요 없지만 터미널만 대상이고, 결과를 기다려 주지 않아 파일 내용이 어긋날 수 있다. 쓰지 않는다.

### 6.4 공유 코드를 어떻게 같이 쓸지 — **복사본 + 같은지 검사**
- **`agent-live-view/`의 공유 파일을 `orca-plugin/shared/`로 복사하는 스크립트 + 두 사본이 바이트 단위로 같은지 보는 테스트 ← 선택.** VS Code 쪽을 건드리지 않는다. 복사본은 커밋한다(Git에서 바로 설치할 수 있게).
- 공유 패키지로 구조를 바꾸는 방법: VS Code 확장의 경로·패키징이 바뀌므로 "추가만" 원칙에 어긋난다.

## 7. 설계

### 7.1 폴더 구성

```
orca-plugin/
  orca-plugin.json
  worker.mjs                 # main: export default function activate(orca)
  panel/replay.html          # 사이드바 패널 (ui: html, whenHidden: keep)
  panel/replay.js            # 재생기: 받은 계획을 그대로 재생, 간단한 문법 색칠
  hooks/orca-edit-hook.js    # Orca 에이전트일 때만 Orca 전달 폴더에 이벤트를 씀
  hooks/orca-prompt-hook.js  # Orca 홈을 쓰도록 맞춘 뒤 공유 prompt-hook 실행
  hooks/orca-history.js      # Orca 홈의 기록을 찾는 명령(기록 찾기 스킬이 부름)
  lib/orca-hooks.js          # 훅 등록·해제·상태, 스킬 깔기·지우기 (표시 글자 'orca-live-view')
  lib/orca-cli.js            # orca 명령 찾기·실행 (탭 찾기·열기, 패널 열기)
  shared/                    # agent-live-view/에서 복사. 손으로 고치지 않음
    edit-hook.js  prompt-hook.js  history.js
    lib/replay.js  lib/marks.js  lib/history.js  lib/devserver.js  lib/proxy.js  lib/hooks-setup.js
    media/overlay.js
  scripts/sync-shared.js
  test/*.test.js
```

`agent-live-view/`의 파일은 하나도 바꾸지 않는다. 바꿀 일이 생기면 그건 이 설계의 범위를 넘는 것이므로 사용자에게 먼저 묻는다.

### 7.2 데이터 위치: VS Code와 완전히 분리

Orca 플러그인의 홈은 **`~/.claude/orca-live-view/`**(Windows는 `%USERPROFILE%\.claude\orca-live-view`)이다. 폴더 700, 파일 600으로 둔다.

| 경로 | 내용 |
|---|---|
| `hooks/` | 등록된 훅이 실행하는 파일. 워커가 켜질 때 `hooks/`와 `shared/`의 필요한 파일을 같은 상대 구조로 복사한다 |
| `inbox/` | 수정 이벤트(형식은 VS Code 버전 v1과 같음) |
| `alive/<pid>` | 워커가 살아 있다는 표시 |
| `marks/`, `prefs.json`, `history/` | 번호, 켜기/끄기, 요청 기록 |

분리하는 이유:
- VS Code 확장을 제거하면 `~/.claude/agent-live-view/`가 통째로 지워진다.
- VS Code의 `hooks-setup.js`는 명령에 `agent-live-view`가 들어간 훅 항목을 자기 것으로 보고, 다시 등록할 때 지운다. 그래서 Orca 쪽의 경로와 이름에는 **`agent-live-view`라는 글자가 들어가면 안 된다**.

공유 lib은 `AGENT_LIVE_VIEW_HOME` 환경 변수로 홈을 바꿀 수 있다(`marks.defaultHome`). 워커와 Orca 훅 스크립트는 공유 코드를 부르기 전에 이 값을 Orca 홈으로 맞춘다. 그러면 번호·설정·기록·살아 있음 표시가 모두 Orca 홈으로 간다.

분리하면 생기는 결과: 같은 프로젝트라도 VS Code와 Orca의 번호·기록은 따로 쌓인다. VS Code 확장의 기록 찾기 스킬은 VS Code 기록만, Orca 스킬은 Orca 기록만 찾는다.

### 7.3 흐름

```mermaid
flowchart LR
    A[Claude Code / Codex<br>Orca 채팅·터미널] -->|PostToolUse 훅| B[orca-edit-hook.js]
    B -->|이벤트 JSON| C[(orca-live-view/inbox)]
    C --> D[플러그인 워커]
    D -->|panels.post: 재생 계획| E[사이드바 패널<br>한 글자씩 재생]
    D --> F[중계 서버 127.0.0.1:임의 포트]
    D -->|orca tab create --split right| G[오른쪽 칸 Orca 브라우저]
    F -->|overlay.js + SSE| G
    D --> M[(marks · history)]
    H[사용자: '2번 …'] -->|UserPromptSubmit 훅| I[orca-prompt-hook.js]
    M --> I
    I -->|파일·줄·요소 문맥| A
```

### 7.4 훅 (`hooks/`, `lib/orca-hooks.js`)

- **수정 훅 `orca-edit-hook.js`**
  1. `AGENT_LIVE_VIEW_DISABLE`이 있으면 끝낸다.
  2. **Orca가 띄운 에이전트**일 때만 동작한다. 어떤 환경 변수로 알아볼지는 8장에서 확인해 정한다. 후보는 `ORCA_APP_VERSION`과 `CLAUDE_CODE_ENTRYPOINT=orca`이다.
  3. Orca 워커가 살아 있을 때만 동작한다(`extensionRunning(Orca 홈)`).
  4. 그 뒤로는 공유 `edit-hook.js`가 내보내는 `buildEvent`를 그대로 써서 이벤트를 만들고, Orca 홈의 `inbox/`에 원자적으로 쓴다.
  5. 무엇이 실패해도 출력 없이 `exit 0`.
- **질문 훅 `orca-prompt-hook.js`**: 수정 훅과 같이 **Orca가 띄운 에이전트일 때만** 동작한다(구현자 제안, 채택). 그 경우 Orca 홈을 맞춘 뒤 공유 `prompt-hook.js`를 실행한다. 번호 해석과 문맥 문장은 VS Code 버전과 같다.
- **기록 찾기 `orca-history.js`**: Orca 홈을 맞춘 뒤 공유 `history.js`의 `list | search | show`를 실행한다. 스킬 이름은 `orca-live-view-history`, 자리는 `~/.claude/skills/`와 `~/.agents/skills/`이고, 우리가 깐 것만 지운다.
- **등록(`lib/orca-hooks.js`)**: VS Code의 `hooks-setup.js`와 같은 규칙을 따른다. 즉 Claude Code는 셸 없이 바로 실행(`command` + `args`), Codex는 `commandWindows`를 함께 적고, 바꾸기 전 원본은 `.bak`으로 남기고, 읽을 수 없는 JSON은 건드리지 않고, 설정 폴더가 없는 에이전트는 건너뛴다. 다른 점은 두 가지다. 표시 글자를 **`orca-live-view`**로 쓰고, **`agent-live-view` 항목은 절대 지우지 않는다**. 공유 `hooks-setup.js`의 `removeOurs`/`addOurs`는 표시 글자가 고정돼 있어서 그대로 쓸 수 없다. `findNode`처럼 순수한 함수만 가져다 쓴다.
- **겹침:** Orca를 VS Code 터미널에서 띄워 에이전트가 두 환경 변수를 다 갖게 되면, VS Code와 Orca 양쪽에 같은 수정이 보일 수 있다. 드문 경우라 받아들이고 문서에만 적는다.

### 7.5 워커 (`worker.mjs`)

`extension.js`의 비(非)화면 로직을 옮긴다. 공유 lib은 CommonJS이므로 `createRequire`로 불러온다.

- **시작:** Orca 홈을 맞추고, 훅 파일을 복사하고, `markAlive()`로 살아 있음을 표시한다(`deactivate`에서 지움). `prefs.json`을 쓰고, 오래된 기록을 정리하고, 훅 상태를 패널에 알린다.
- **전달 폴더:** `fs.watch`에 1초 폴링을 더해 읽는다. 1분 넘은 이벤트는 버린다. 꺼짐 설정이나 꺼진 에이전트의 이벤트도 버린다. 그다음 `normalizeEvent`와 `changesFromEvent`(지난번 보여 준 내용 `lastShown` 사용)를 거친다.
- **수정 한 건마다**
  1. `projectRoot`로 프로젝트를 구하고, `workspace.list`의 경로와 맞춰 Orca 워크스페이스를 찾는다.
  2. `diffOps`로 지우기/치기 단계를 만들고, `typingPlan`(설정의 속도)으로 재생 계획을 만들어 패널에 한 번에 보낸다.
  3. 번호를 매겨 `saveMarks`로 저장하고, 그 프로젝트의 중계 서버로 보낸다(`recordMarks`와 같음). 번호 네모를 꺼도 번호는 기록한다.
  4. 요청 기록에 더한다(`Recorder`).
  5. UI 파일이고 `preview_url`이 로컬이면 7.7의 브라우저 규칙을 따른다.
- **새 요청 알아채기:** VS Code의 `checkResets`와 같다. 번호 파일이 사라지면 새 요청으로 본다. 그 프로젝트의 "전" 화면을 뜨고, 브라우저의 번호를 지우고, 기록을 닫고 정리하고, 다음 첫 수정 때 패널의 지난 탭을 정리하도록 표시한다.
- **설정이 바뀔 때:** `settings.onDidChange`로 `prefs.json`을 다시 쓰고, 번호 네모 켜기/끄기를 브라우저에 반영하고, 보관 기준이 바뀌었으면 바로 정리한다.

### 7.6 패널 (`panel/`)

- HTML 패널(`ui: "html"`, `whenHidden: "keep"`)이다. components 패널은 DOM이 없어 커서·강조를 그릴 수 없다.
- 워커가 보낸 재생 계획을 받아 **패널이 혼자 재생한다**. 자기 대기열이 있어서 밀리면 빨리 따라잡는다(VS Code의 `speed = 1 + backlog`와 같은 생각). 끝나면 반드시 최종 내용으로 맞춘다.
- 그리는 것은 VS Code 버전과 같다. 에이전트 색 이름표 커서(`Claude Code` 주황 `#D97757`, `Codex` 파랑 `#3B82F6`, 그 밖은 보라), 지울 글자 빨간 표시, 커서 줄 옅은 색, 끝난 뒤 초록 강조(설정 초, 마지막 1.5초에 옅어짐), 줄 끝 번호 배지, 화면 밖이면 커서 따라 스크롤.
- 글꼴과 색은 `editor.readTypography`와 `--orca-*` 테마 변수를 쓴다. **문법 색칠은 의존성 없이 직접 만든 간단한 색칠기**(문자열·주석·키워드·태그·숫자)로 한다. 이 저장소의 "의존성 0개" 원칙을 지키기 위해서다.
- **여러 워크스페이스:** 패널은 **지금 보고 있는 워크스페이스**의 수정만 재생한다(`workspace.changed`). 다른 워크스페이스의 수정도 번호·기록·브라우저 번호는 그대로 처리하되, 패널에는 최종 내용만 담아 둔다. 그 워크스페이스로 바꾸면 재생 없이 결과와 번호를 보여 준다.
- **패널 앞으로 꺼내기 (사용자 결정):**
  - 새 요청의 첫 수정이 오면 한 번, 워커가 `orca plugin open <플러그인 키> --panel replay`로 오른쪽 사이드바를 이 패널로 바꾼다. 닫혀 있으면 연다.
  - 같은 요청 안에서는 다시 하지 않는다. 사용자가 도중에 다른 화면으로 바꾸면 그 요청이 끝날 때까지 그대로 둔다.
  - "새 요청"은 7.5의 새 요청 알아채기(번호 파일이 사라짐)와 같은 기준이다. 워크스페이스마다 따로 센다.
  - 지금 보고 있는 워크스페이스의 수정일 때만 꺼낸다. 다른 워크스페이스의 수정은 패널에서 재생하지 않기 때문이다.
  - 패널이 지금 보이는지는 알 필요가 없다. `whenHidden: "keep"`이라 패널 스스로도 알 수 없고, 이미 보이는 패널을 다시 열어도 아무 일이 없다(8장 4번에서 확인).
  - 키보드 초점은 왼쪽 대화에 남아야 한다.
  - 상태 표시줄 항목은 재생 중에 "● Claude Code 수정 중"을 보여 준다. 누르면 같은 명령으로 패널을 연다.
- 훅이 등록돼 있지 않으면 패널 위쪽에 "[훅 등록]" 안내를 보여 준다. 브라우저 칸 열기가 실패하면 "중계 주소 복사"와 "외부 브라우저로 열기"(`shell.openExternal`, 누를 때만) 안내를 보여 준다.

### 7.7 웹 화면 (`lib/proxy.js` + `lib/orca-cli.js`)

- 개발 서버 주소(origin)마다 워커가 중계 서버를 하나 띄운다. `overlay.js` 삽입, HMR 통과, SSE, 화면 받기는 공유 코드 그대로다.
- **여는 규칙** (VS Code 버전과 같은 생각)
  1. 그 중계 서버에 연결된 페이지가 있으면(`viewers > 0`) 아무것도 하지 않는다.
  2. 없으면 `orca tab list`로 그 워크스페이스에 **우리 중계 주소를 연 탭**이 있는지 본다. 지난 실행의 중계 주소 목록은 `orca.storage`에 기억해 둔다. 있으면 새 주소로 `goto`해서 다시 쓴다. 워커가 다시 시작되면 포트가 바뀌기 때문이다. 공유 `proxy.js`는 포트를 고를 수 없고, 이 파일은 고치지 않는다.
  3. 그런 탭도 없으면 `orca tab create --url <중계 주소+경로> --worktree path:<프로젝트> --split right`로 연다. `--focus`는 쓰지 않는다.
  4. CLI가 없거나 실패하면 7.6의 주소 복사 안내로 넘어간다.
- 프로젝트가 Orca 워크스페이스가 아니면 브라우저 칸은 열지 않는다. 패널 재생은 한다.
- `orca` 명령의 위치는 `ORCA_CLI_COMMAND`, 알려진 설치 위치(macOS `/Applications/Orca.app/Contents/Resources/bin/orca`), `PATH` 순서로 찾는다. Windows 위치는 8장에서 확인한다.

### 7.8 매니페스트 · 설정 · 명령

- `execution: "trusted-worker"`, `main: "worker.mjs"`. `engines.orca`는 `whenHidden`이 필요하므로 최소 `>=1.4.291`이다. 쓰는 기능 중 가장 새것에 맞춘다.
- `capabilities`: `settings:own`, `storage:own`, `workspace:read`(`workspace.list`, `workspace.changed`). 그 밖은 필요가 드러날 때만 더한다. 설치할 때 사용자가 이 목록과 "Node 코드를 실행함"을 보고 승인한다.
- `panels`: `replay` 하나. 아이콘은 눈 모양 SVG 경로이고, 제목은 "Agent Live View"다.
- `statusBarItems`: `alv` 하나. 누르면 켜기/끄기가 된다. 재생 중이면 "입력 중"을 표시한다. 워커를 살려 두는 역할도 한다.
- `commands`: 켜기/끄기, 훅 등록, 훅 해제, 패널 열기.
- `settings`: VS Code의 11개를 같은 이름·기본값·범위로 둔다. `enabled`, `typingReplay`, `typingSpeed`(45), `highlightSeconds`(6), `openBrowser`, `numberBadges`, `numberReferences`, Claude Code 켜기, Codex 켜기, `historyMaxRequests`(100, 1–1000), `historyDays`(15, 1–365).

### 7.9 설치 · 제거

- 첫 버전은 **저장소의 `orca-plugin/` 폴더에서 설치**한다(`orca plugin install <폴더>`, 개발 중에는 `orca plugin dev load`). Git·카탈로그 배포는 나중에 한다. 그때 정할 것이 있다. 이 저장소의 `v*` 태그는 이미 VS Code 릴리스가 쓰고 있고(v0.3.0~v0.5.0), Git 직접 설치가 하위 폴더 매니페스트를 받는지도 확인되지 않았다.
- 승인한 뒤 패널을 열면 "[훅 등록]" 안내가 나온다. Codex는 처음 한 번 `/hooks`에서 신뢰해야 한다.
- 제거 전에 "훅 해제"를 안내한다(README). 해제를 잊어도 워커가 없으면 수정 훅은 아무것도 쓰지 않는다. 질문 훅은 번호가 없으면 아무것도 하지 않는다.

## 8. 구현 첫 단계: 먼저 확인할 것

실제로 해 보지 않으면 모르는 것들이다. 시험 플러그인으로 먼저 확인하고, 결과에 따라 해당 대안으로 간다. 시험 플러그인을 켤 때는 사용자 승인이 필요하다.

| # | 확인할 것 | 안 될 때 |
|---|---|---|
| 1 | Orca **채팅**과 **터미널**의 Claude Code가 `~/.claude/settings.json`의 우리 `PostToolUse`·`UserPromptSubmit` 훅을 실행하는가. 두 경우의 환경 변수 중 "Orca 에이전트"를 알아볼 값은 무엇인가 | 채팅이 사용자 훅을 실행하지 않으면 채팅 지원을 빼고 사용자에게 알린다 |
| 2 | 플러그인 워커에서 `orca` CLI를 찾고 실행할 수 있는가(macOS, Windows 위치) | 브라우저 칸 자동 열기를 빼고 주소 복사 안내만 둔다 |
| 3 | `tab create --split right --worktree path:` 결과가 2열이고 **초점이 왼쪽에 남는가**. `tab list`에 주소가 나오고 `goto`로 다시 쓸 수 있는가 | 초점을 빼앗으면 사용자에게 보고하고 정한다. `tab list`에 주소가 없으면 재사용을 빼고, 연결된 페이지가 없을 때 새로 연다 |
| 4 | `orca plugin open --panel`이 키보드 초점을 빼앗는가. 이미 보이는 패널에 다시 부르면 아무 일도 없는가 | 초점을 빼앗으면 꺼낸 뒤 되돌릴 수 있는지 본다. 안 되면 사용자에게 보고하고, 정해질 때까지 상태 표시줄 버튼만 둔다 |
| 5 | Orca 터미널의 Codex에서 `hooks.json` 훅과 `apply_patch`가 오는가 | Codex를 "확인 못 함"으로 적고 Claude Code를 먼저 낸다 |
| 6 | `statusBarItems`로 워커가 계속 살아 있는가. 워커 안에서 `fs.watch`와 `http.createServer`가 되는가 | 폴링만 쓴다. 워커가 멈추면 7.7의 탭 재사용으로 버틴다 |
| 7 | Orca **채팅에서 Codex**를 쓸 때도 Codex 훅이 오는가 | 오지 않으면 1번처럼 그 경우를 빼고 사용자에게 알린다 |

## 9. 테스트

- Node만으로 도는 테스트는 `node --test "orca-plugin/test/*.test.js"`로 CI(macOS·Windows·Linux)에 더한다. VS Code 쪽 테스트 줄은 그대로 둔다.
- `orca/testing`(`mountWorker`, `mount`)을 쓰는 워커·패널 테스트는 Orca가 있어야 돌아서 CI에 넣을 수 없다. 파일 이름이나 폴더를 나눠 CI 대상에서 빼고, 로컬에서 `orca plugin test`로 돌린다.
- 꼭 있어야 하는 테스트
  - **서로 지우지 않음:** Orca 등록·해제가 `agent-live-view` 항목을 남기는지, 공유 `hooks-setup.js`의 `removeOurs`가 `orca-live-view` 항목을 남기는지(설정 JSON 견본으로).
  - **수정 훅:** Orca 환경이 아니거나 워커가 꺼져 있으면 아무것도 쓰지 않는다. Orca 환경이면 Orca 홈 `inbox/`에 VS Code와 같은 형식으로 쓴다. 실패해도 `exit 0`에 출력이 없다.
  - **질문 훅·기록 명령:** Orca 홈의 번호와 기록만 본다.
  - **복사본:** `shared/`가 원본과 바이트 단위로 같다.
  - **워커:** `orca/testing`의 `mountWorker`로 이벤트 하나를 넣으면 패널에 재생 계획이 가고, 번호가 저장되고, CLI 호출이 기대한 인자로 나간다(CLI는 가짜로 바꿔 끼움).
  - **패널 재생기:** 계획을 재생한 결과가 최종 내용과 같다. 배지·강조 줄 계산이 맞다.
- 끝내기 전에 `orca plugin validate`, `orca plugin check`, `orca plugin test`를 통과해야 한다.

## 10. 구현자가 정할 것

- 파일·함수의 세부 이름, ESM/CJS를 잇는 방법, 패널 메시지의 정확한 모양.
- 256 KiB가 넘는 파일의 재생 방식. 예: 바뀐 곳 주변만 보내기, 또는 재생 없이 결과만 보여 주기.
- 문법 색칠기가 다룰 언어의 범위. JS/TS/JSX, CSS, HTML은 꼭 넣는다.
- 상태 표시줄 문구, 패널 안내 문구. 한국어 위주로, 기존 확장 말투를 따른다.
- 테스트에서 CLI를 가짜로 바꿔 끼우는 방법.

## 11. 다음 버전 후보

요청 기록 화면(목록·다시 보기·전·후 화면·대화 이어 가기는 `agent.resume` API 사용), 실제 파일 열기(`editor.open`), Orca 카탈로그 배포, SSH·WSL 지원, VS Code와 기록 합치기.

## 12. 누가 정했나

**사용자가 정한 것**
- VS Code 확장은 그대로 두고 Orca 플러그인을 추가만 한다.
- 핵심은 한 글자씩 재생이고, 오른쪽 사이드바 패널에서 한다(6.1).
- 웹 화면은 2열로 나눠 오른쪽 칸에 띄운다. 아래로 나누지 않고, 같은 탭 줄에 끼우지도 않는다(6.2).
- Orca 채팅과 터미널(claude CLI) 둘 다 지원한다.
- 요청 기록 화면은 다음 버전으로 미루고, 기록 저장만 첫 버전에 넣는다.
- 새 요청의 첫 수정 때 패널을 한 번 앞으로 꺼낸다(7.6).

**설계하면서 내가 정한 것 (확인해 주세요)**
- 데이터와 훅을 VS Code와 완전히 분리한다(`~/.claude/orca-live-view`, 표시 글자 `orca-live-view`). 그래서 같은 프로젝트라도 VS Code와 Orca의 번호·기록이 따로 쌓인다(7.2).
- 수정 감지는 Orca 훅이 아니라 우리 에이전트 훅으로 한다. 채팅까지 잡기 위해서다(6.3).
- 공유 코드는 복사본으로 두고, 원본과 같은지 테스트로 지킨다. 복사본은 커밋한다(6.4).
- 패널은 지금 보고 있는 워크스페이스의 수정만 재생한다. 다른 워크스페이스의 수정은 결과와 번호만 담아 둔다(7.6).
- 문법 색칠은 의존성 없이 직접 만든 간단한 색칠기로 한다(7.6).
- 브라우저 칸은 초점을 빼앗지 않는다(`--focus` 안 씀). 열린 탭은 다시 쓰고, 열기가 실패하면 주소 복사와 외부 브라우저 버튼으로 넘어간다(7.7).
- 워커가 다시 시작되면 중계 포트가 바뀐다. 공유 `proxy.js`를 고치지 않고 열린 탭을 다시 쓰는 방식으로 해결한다(7.7).
- 첫 버전은 폴더에서 설치하고, 손 확인은 macOS만 한다(3, 7.9).
- 질문 훅도 Orca 에이전트일 때만 동작한다(리뷰어 제안을 받아들임, 7.4).
- Orca를 VS Code 터미널에서 띄운 드문 경우에는 양쪽에 중복으로 보일 수 있고, 이를 받아들인다(7.4).
- Orca에는 플러그인 제거 시점에 불리는 훅이 없다. 그래서 제거 전에 "훅 해제"를 안내하는 것으로 대신한다(7.9).
