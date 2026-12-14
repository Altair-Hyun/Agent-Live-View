<p align="center"><img src="docs/altair.png" width="140" alt="Altair"></p>

# Agent Live View

Claude Code·Codex가 승인 없이(바이패스 모드로) 일하는 동안, **무엇을 고치는지 VS Code 안에서 실시간으로 보여 주는** 도구입니다.

- 에이전트가 파일을 고치면 **에이전트 칸**(탭 하나)에 그 파일이 열리고, 바뀐 부분이 **한 글자씩 입력되듯 재생**됩니다. 커서에는 `Claude Code`(주황)·`Codex`(파랑) 이름표가 붙습니다.
- 재생이 끝나면 바뀐 줄이 **6초간 초록색으로 강조**됩니다.
- 화면 파일(JSX·CSS·HTML 등)을 고치면 개발 서버를 **VS Code 내장 브라우저**로 따로 띄우고, 바뀐 요소에 **번호 붙은 네모**를 표시합니다.
- 결과가 마음에 들지 않으면 **"2번 주황색으로 바꿔줘"** 처럼 번호로 말하면 됩니다. 에이전트가 2번이 어느 파일·줄·요소인지 알고 고칩니다.

실제 파일은 건드리지 않습니다. 재생은 읽기 전용 보기 창에서만 일어나고, 키보드 초점도 원래 쓰던 칸에 그대로 둡니다.

## 화면 구성

```
┌─────────────┬──────────────────────────────┐
│             │ 에이전트 칸 (탭 하나)          │
│ 내가 쓰는 칸 │  글자가 한 자씩 입력되며 재생  │
│ (코드·      │  ▍Claude Code  ← 이름표 커서   │
│  에이전트   │  바뀐 줄 6초 초록 강조, ① 번호  │
│  터미널)    ├──────────────────────────────┤
│             │ 내장 브라우저 (화면 파일일 때)  │
│             │  ①┌────────┐  바뀐 곳에 번호 네모 │
│             │   └────────┘  [이번에 바뀐 곳] │
└─────────────┴──────────────────────────────┘
```

## 구성

VS Code 확장 하나와 에이전트 훅 두 개가 한 세트입니다. VS Code 확장은 에이전트가 무엇을 고쳤는지 알 방법이 없어서, 에이전트 쪽 훅이 알려 줍니다.

| 파일 | 종류 | 하는 일 |
|---|---|---|
| `agent-live-view/` | VS Code 확장 | 재생 칸, 이름 커서, 강조, 중계 주소, 브라우저 번호 네모 |
| `agent-live-view-edit.sh` | 수정 훅 (`PostToolUse`) | 파일을 고칠 때마다 "누가·무엇을 고쳤는지"를 확장에 전달 |
| `agent-live-view/prompt-hook.js` | 질문 훅 (`UserPromptSubmit`) | 메시지 속 "2번"을 위치 정보로 바꿔 에이전트에게 전달 |

### 동작 흐름

```
에이전트가 파일 수정
 → agent-live-view-edit.sh: 누가·어느 파일·무엇을 + 개발 서버 주소를
   ~/.claude/agent-live-view/inbox/ 에 작은 파일로 남김 (폴더 권한 700)
 → 확장: 그 폴더를 지켜보다가 자기 창 프로젝트의 파일이면
   1. 에이전트 칸에서 타이핑 재생 + 이름 커서
   2. 바뀐 줄 강조, 번호표
   3. 화면 파일이면 중계 주소로 내장 브라우저를 띄우고 번호 네모 표시

사용자가 "2번 …" 메시지를 보냄
 → prompt-hook.js: 2번의 파일·줄·선택자·화면 글자를 메시지에 덧붙임
 → 번호를 비움 (다음 수정부터 다시 1번)
```

**중계 주소:** 확장이 개발 서버 앞에 `127.0.0.1:임의 포트` 중계 서버를 띄웁니다. HTML 응답에 표시용 스크립트 한 줄을 넣고, 자동 갱신(HMR) 연결은 그대로 통과시킵니다. 프로젝트 코드는 바꾸지 않으며, 내 컴퓨터에서만 접속할 수 있습니다.

## 필요한 것

- macOS (Linux에서는 확인하지 않았습니다)
- VS Code 1.90 이상. 브라우저 표시는 내장 브라우저(`Open Integrated Browser`)가 있는 버전이 필요합니다.
- `jq`, `git`, `curl`, `lsof`, Node.js
- Claude Code 또는 Codex를 **VS Code 안에서** 실행 (통합 터미널 또는 확장)

## 설치

### 1. 파일 두기

```bash
git clone https://github.com/Altair-Hyun/Agent-Live-View.git
mkdir -p ~/.claude/hooks
cp -R Agent-Live-View/agent-live-view-edit.sh Agent-Live-View/agent-live-view ~/.claude/hooks/
chmod +x ~/.claude/hooks/agent-live-view-edit.sh
```

### 2. VS Code 확장 설치

```bash
cd ~/.claude/hooks/agent-live-view
npx --yes @vscode/vsce package --allow-missing-repository --skip-license --no-dependencies -o agent-live-view.vsix
code --install-extension agent-live-view.vsix
```

설치 뒤 확장 화면에서 **Restart Extensions**를 누르거나 창을 다시 불러옵니다.

### 3. 훅 등록

**Claude Code** — `~/.claude/settings.json`의 `hooks`에 추가:

```json
"PostToolUse": [
  { "matcher": "Edit|Write|MultiEdit",
    "hooks": [{ "type": "command", "command": "bash \"$HOME/.claude/hooks/agent-live-view-edit.sh\"", "timeout": 10 }] }
],
"UserPromptSubmit": [
  { "hooks": [{ "type": "command", "timeout": 5,
      "command": "N=$(command -v node); [ -x \"$N\" ] && \"$N\" \"$HOME/.claude/hooks/agent-live-view/prompt-hook.js\"; exit 0" }] }
]
```

**Codex** — `~/.codex/hooks.json`의 `hooks`에 추가:

```json
"PostToolUse": [
  { "matcher": "^apply_patch$",
    "hooks": [{ "type": "command", "command": "bash \"$HOME/.claude/hooks/agent-live-view-edit.sh\"", "timeout": 10 }] }
],
"UserPromptSubmit": [
  { "hooks": [{ "type": "command", "timeout": 5,
      "command": "N=$(command -v node); [ -x \"$N\" ] && \"$N\" \"$HOME/.claude/hooks/agent-live-view/prompt-hook.js\"; exit 0" }] }
]
```

Codex는 새 훅을 처음 한 번 신뢰해야 동작합니다(설정의 Hooks 또는 `/hooks`).

이미 같은 이벤트에 다른 훅이 있으면 배열에 항목을 하나 더 넣으면 됩니다.

## 사용

- 평소처럼 VS Code 안에서 에이전트에게 일을 맡기면 됩니다.
- 브라우저 오른쪽 아래 **"이번에 바뀐 곳"** 목록에서 항목을 누르면 그 위치로 이동해 다시 강조합니다.
- 번호는 요청 하나 동안 1, 2, 3… 으로 쌓이고, 다음 메시지를 보내면 다시 1번부터 시작합니다.
- 에이전트 칸 위의 **실제 파일 열기** 버튼으로 원본 파일로 바로 갈 수 있습니다.
- 아래 상태 표시줄의 **Agent Live View**를 누르면 켜고 끌 수 있습니다.

### 설정

| 설정 | 기본값 | 설명 |
|---|---|---|
| `agentLiveView.enabled` | `true` | 재생 켜기 |
| `agentLiveView.typingSpeed` | `45` | 초당 입력 글자 수 |
| `agentLiveView.highlightSeconds` | `6` | 바뀐 줄 강조 시간(초) |
| `agentLiveView.openBrowser` | `true` | 화면 파일을 고치면 내장 브라우저 띄우기 |

훅만 잠시 끄려면 환경 변수 `AGENT_LIVE_VIEW_DISABLE=1`을 둡니다.

## 한계

- 바뀐 부분을 화면 요소와 연결하는 것은 **추정**입니다. 바뀐 줄의 글자와 `className`, CSS 선택자로 찾습니다. 같은 글자가 여러 곳에 있으면 모두 표시되고, 로직만 바뀌어 보이는 요소가 없으면 목록에만 올라갑니다.
- 재생은 "보여 주기 효과"입니다. 실제 파일은 이미 저장된 상태라, 브라우저는 재생보다 먼저 바뀔 수 있습니다.
- 브라우저 주소창에는 개발 서버 주소 대신 중계 주소가 보입니다. 포트는 확장을 재시작할 때마다 바뀝니다.

## 테스트

```bash
node --test agent-live-view/test/*.test.js   # 확장: 재생·번호·중계 주소
bash agent-live-view-edit.test.sh                  # 수정 훅
```

## 제거

```bash
code --uninstall-extension altair.agent-live-view
rm -rf ~/.claude/hooks/agent-live-view ~/.claude/hooks/agent-live-view-edit.sh ~/.claude/agent-live-view
```

그리고 `~/.claude/settings.json`, `~/.codex/hooks.json`에서 위 훅 항목을 지웁니다.
