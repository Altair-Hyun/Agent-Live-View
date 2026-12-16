# Orca 플러그인

VS Code 확장과 같은 일을 [Orca](https://github.com/stablyai/orca) 안에서 합니다. 저장소의 `orca-plugin/` 폴더가 플러그인이고, VS Code 확장(`agent-live-view/`)은 건드리지 않습니다. 설계는 [superpowers/specs/2026-12-16-orca-plugin-design.md](superpowers/specs/2026-12-16-orca-plugin-design.md)에 있습니다.

## 화면

```
처음 (1열)                          UI 파일을 처음 고친 뒤 (2열)
┌ 에이전트 ──────────┬ 재생 ┐      ┌ 에이전트 ──┬ 웹 화면 ────┬ 재생 ────┐
│ 채팅 또는 터미널    │      │      │ > 버튼 …    │ ①┌────────┐ │ App.jsx  │
│                    │      │  →   │ ● Update…   │  │Save PDF│ │ Save▍PDF │
│                    │      │      │             │  └────────┘ │   ②      │
└────────────────────┴──────┘      └─────────────┴─────────────┴──────────┘
```

- **한 글자씩 재생:** 오른쪽 사이드바의 Agent Live View 패널에서 합니다.
  - 이름표 커서(`Claude Code` 주황, `Codex` 파랑)가 움직이고, 지울 글자는 빨갛게 보였다가 지워집니다.
  - 끝나면 바뀐 줄이 초록으로 빛나다 옅어지고, 줄 끝에 번호가 붙습니다.
  - 한 요청에서 고친 파일마다 탭이 생깁니다.
  - 지금 보고 있는 워크스페이스의 수정만 재생합니다. 다른 워크스페이스의 수정은 그 워크스페이스로 넘어가면 결과만 보입니다.
- **패널 앞으로 꺼내기:** 새 요청의 첫 수정 때 한 번, 사이드바를 이 패널로 바꿉니다(닫혀 있으면 엽니다). 요청 도중에 다른 화면으로 바꾸면 그 요청 동안은 다시 바꾸지 않습니다.
- **웹 화면:** 화면 파일(JSX·TSX·JS·TS·Vue·Svelte·CSS·HTML 등)을 고쳤고 개발 서버가 켜져 있으면, 그 파일의 워크스페이스를 2열로 나눠 오른쪽에 Orca 브라우저를 엽니다.
  - 바뀐 요소에 번호 네모가 붙고, 오른쪽 아래에 "Changed this time" 목록이 뜹니다. VS Code 버전과 같은 `overlay.js`입니다.
  - **웹 화면에는 화면 파일의 수정만 나옵니다.** `.md` 같은 다른 파일의 수정은 사이드바 패널에서만 재생되고, 웹 화면의 번호와 목록에는 들어가지 않습니다. 번호는 요청 안의 모든 수정에 매기기 때문에, 웹 목록에서는 ①③처럼 건너뛸 수 있습니다.
  - 한 번 열린 칸은 다음 요청에도 그대로 씁니다.
- **번호로 말하기:** "2번 더 크게"라고 보내면 에이전트가 `#2 = 파일 줄 (선택자) — 화면 글자`를 함께 받습니다.
- **요청 기록:** 요청마다 고친 파일과 번호를 남깁니다. 에이전트는 `orca-live-view-history` 스킬로 지난 요청을 찾습니다. 기록을 둘러보는 화면은 아직 없습니다.

Orca 채팅과 Orca 터미널의 `claude`·`codex` 모두 됩니다. 두 경우 모두 에이전트 환경에 `ORCA_APP_VERSION`이 있어서 알아봅니다.

## 설치

1. 플러그인을 넣습니다. 설치하면서 Orca가 보여 주는 권한을 승인합니다(Node 코드 실행, 자기 설정·저장소, 워크스페이스 읽기).
   ```bash
   orca plugin install ./orca-plugin          # 폴더에서 설치
   # 개발 중에는: orca plugin dev load ./orca-plugin
   ```
2. 오른쪽 사이드바의 Agent Live View 패널에서 **[등록]**을 누릅니다. 명령 팔레트의 "Agent Live View: 훅 등록"도 같습니다.
   - `~/.claude/settings.json`과 `~/.codex/hooks.json`(설정 폴더가 있는 에이전트만)에 수정 훅·질문 훅 항목을 하나씩 더합니다. 원본은 `.bak`으로 남깁니다.
   - 기록 찾기 스킬을 `~/.claude/skills/orca-live-view-history/`와 `~/.agents/skills/orca-live-view-history/`에 깝니다.
   - Codex는 처음 한 번 `/hooks`에서 신뢰해야 합니다.
3. 에이전트 세션을 새로 시작합니다. 훅은 세션이 시작될 때 읽힙니다.

## 설정

Orca 설정 → Agent Live View. 이름·기본값·범위는 VS Code 버전과 같습니다.

| 설정 | 기본 | 설명 |
|---|---|---|
| 켜기 (`enabled`) | 켬 | 상태 표시줄의 Agent Live View를 눌러도 됩니다 |
| 타이핑 재생 (`typingReplay`) | 켬 | 끄면 결과만 바로 보여 주고 바뀐 곳으로 옮깁니다 |
| 입력 속도 (`typingSpeed`) | 45 | 초당 글자 수, 5 이상 |
| 강조 시간 (`highlightSeconds`) | 6 | 초, 0이면 강조하지 않음 |
| 브라우저 칸 열기 (`openBrowser`) | 켬 | UI 파일을 고치면 오른쪽 열에 브라우저 |
| 번호 네모 (`numberBadges`) | 켬 | 브라우저 번호 네모·목록과 패널 줄 끝 번호 |
| 번호로 말하기 (`numberReferences`) | 켬 | "2번"이 가리키는 위치를 에이전트에게 알려 줌 |
| Claude Code · Codex (`agentsClaudeCode`, `agentsCodex`) | 켬 | 에이전트별로 보여 줄지 |
| 요청 기록 개수·기간 (`historyMaxRequests`, `historyDays`) | 100개 · 15일 | 1–1000개, 1–365일 |

## 데이터와 VS Code 확장과 함께 쓰기

모두 `~/.claude/orca-live-view/` 아래에 있습니다. 폴더는 700, 파일은 600입니다.

| 경로 | 내용 |
|---|---|
| `hooks/` | 등록된 훅이 실행하는 파일(워커가 켜질 때 플러그인에서 복사) |
| `inbox/` | 수정 이벤트(워커가 읽는 즉시 지움, 1분 넘으면 버림) |
| `alive/<pid>` | 워커가 켜져 있다는 표시. 없으면 훅이 아무것도 쓰지 않습니다 |
| `marks/`, `prefs.json`, `history/` | 이번 요청 번호, 번호로 말하기 켜기/끄기, 요청 기록 |

VS Code 확장과 같은 컴퓨터에서 함께 써도 됩니다.

- **서로의 훅을 지우지 않습니다.** VS Code 확장은 명령에 `agent-live-view`가 들어간 항목만, Orca 플러그인은 `orca-live-view`가 들어간 항목만 다룹니다.
- **VS Code 확장을 제거해도 Orca 쪽 폴더는 남습니다.**
- **번호와 기록은 따로 쌓입니다.** 같은 프로젝트라도 VS Code에서 한 요청과 Orca에서 한 요청은 각자의 기록에 있습니다.

## 한계 (솔직하게)

- **Orca 플러그인 API가 아닌 길을 씁니다.** Orca 플러그인 API에는 내장 브라우저를 열거나 패널을 앞으로 꺼내는 기능이 없어서, 워커가 `orca` 명령을 부릅니다.
  - macOS는 기본 위치(`/Applications/Orca.app/Contents/Resources/bin/orca`)를 씁니다.
  - Windows는 설치해도 `PATH`에 `orca`가 없습니다. 그래서 워커를 돌리는 `Orca.exe` 옆의 `resources\bin\orca.exe`를 씁니다.
  - 명령을 못 찾거나 실패하면 패널 위쪽에 중계 주소와 [복사]·[외부 브라우저로 열기]를 띄웁니다.
- **전·후 화면 저장은 꺼 두었습니다.** 그 화면을 쓰는 기록 화면이 아직 없기 때문입니다.
- **중계 서버는 자기 주소로 온 요청만 받습니다.** `127.0.0.1`·`localhost:<포트>`만 받고, 다른 `Host`(DNS 리바인딩)나 다른 사이트의 `Origin`은 403입니다. VS Code 확장과 같은 코드입니다.
- **요청 기록을 둘러보는 화면은 아직 없습니다.** 목록, 다시 보기, 전·후 화면, 대화 이어 가기가 해당되며, 다음 버전에서 합니다.
- SSH·WSL·원격 Orca 서버에서 도는 에이전트는 지원하지 않습니다.
- 손으로 확인한 건 macOS의 Orca 1.4.310입니다(2026-12-16).
  - 채팅 에이전트의 수정 → 패널 재생 → 2열 브라우저와 번호 → "2번 더 크게" → 기록 찾기 스킬까지 확인했습니다.
  - 터미널 `claude`의 수정이 잡히는 것도 확인했습니다.
- Windows 11 ARM64(가상 머신)의 Orca 1.4.308에서도 손으로 확인했습니다(2026-12-16).
  - 데모 수정 이벤트로 패널 재생, 패널 꺼내기, 2열 브라우저와 번호를 확인했습니다.
  - 훅 등록과 실제 에이전트의 수정은 확인하지 못했습니다.
  - **확인하지 못한 것:** 브라우저 칸과 패널이 열릴 때 키보드 초점이 대화에 남는지, Codex(Orca에서 쓰지 않아서).
- 재생은 재연입니다. 파일은 이미 저장돼 있어서, 브라우저(HMR)가 재생보다 먼저 바뀔 수 있습니다. 자동 반영이 없는 개발 서버라면 처음 연 뒤의 수정은 새로 고쳐야 화면에 보입니다.
- 큰 파일: 워커가 패널로 보내는 메시지는 256 KiB까지입니다. 그래서 재생 계획을 담은 메시지가 250 KiB를 넘으면 재생 없이 결과만 보여 줍니다. 결과만으로도 넘으면 "파일이 커서 내용을 보여 주지 않습니다"라고 띄웁니다.
- 프로젝트 기준은 git 최상위 폴더입니다(git이 아니면 고친 파일이 든 폴더). git이 아닌 폴더의 하위 폴더 파일은 번호의 기준 폴더가 질문하는 폴더와 달라서 "2번"이 풀리지 않을 수 있습니다. VS Code 버전과 같은 규칙입니다.

## 제거

1. 먼저 **"Agent Live View: 훅 해제"**를 실행합니다(명령 팔레트). 우리 항목과 스킬만 빼고, 원본은 `.bak`으로 남깁니다.
2. 그다음 `orca plugin uninstall local.agent-live-view`로 제거합니다(개발 중이면 `orca plugin dev unload ./orca-plugin`).

1번을 잊고 플러그인만 지워도 해는 없습니다. 워커가 없으면 수정 훅은 아무것도 쓰지 않고, 질문 훅은 번호가 없으면 아무것도 하지 않습니다. 남은 항목은 나중에 플러그인을 다시 넣어 "훅 해제"로 지울 수 있습니다.

`~/.claude/orca-live-view/` 폴더는 **반드시 훅 해제를 한 뒤에** 손으로 지웁니다. 해제 전에 지우면, 설정 파일의 훅 항목이 없는 파일을 가리켜서 모든 Claude Code·Codex 세션(Orca 밖 포함)에서 훅 오류가 납니다.

## 개발

```bash
node --test "orca-plugin/test/*.test.js"        # CI와 같은 테스트(Node만으로)
orca plugin test orca-plugin                     # 위 테스트 + Orca 테스트 키트(test/orca/*.test.ts)
node orca-plugin/scripts/sync-shared.js          # agent-live-view/의 공유 파일을 shared/로 다시 복사(--check: 다르면 실패)
node orca-plugin/scripts/demo-event.js <파일> [--block] [--preview <주소>]   # 손 확인용 가짜 수정 이벤트
orca plugin shot local.agent-live-view --panel replay --out shot.png          # 패널 스크린숏
```

- `shared/`는 손으로 고치지 않습니다. 고칠 일은 `agent-live-view/`에서 하고 다시 복사합니다.
- 로직은 `lib/`의 CommonJS 순수 모듈에 있습니다. `worker.mjs`와 `panel/replay.js`는 그것들을 잇기만 합니다.
