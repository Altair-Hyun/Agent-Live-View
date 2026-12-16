# Orca 플러그인 — 동작 확인 결과 (계획 Task 1)

확인: 2026-12-16 · Orca 1.4.310 · macOS · 시험 플러그인 `local.alv-spike`(확인 뒤 제거함)

## 결과와 결정

| 이름 | 확인한 것 | 결정 (뒤 작업이 쓰는 값) |
|---|---|---|
| `R1_ORCA_ENV` | Orca 채팅 환경: `CLAUDE_CODE_ENTRYPOINT=orca`, `ORCA_APP_VERSION`, `ORCA_STRUCTURED_SESSION`. Orca 터미널 환경: `ORCA_APP_VERSION`, `TERM_PROGRAM=Orca`(vscode 아님), `ORCA_AGENT_HOOK_*`, `ORCA_CLAUDE_CONFIG_DIR=~/.claude`. 둘 다 `CLAUDE_CONFIG_DIR`은 없음 | `isOrcaAgent(env) = Boolean(env.ORCA_APP_VERSION)` |
| `R1_CHAT_HOOKS` | **예.** Orca 채팅 세션이 `~/.claude/settings.json`의 사용자 `UserPromptSubmit` 훅과 `PostToolUse`(Edit) 훅을 실행했다. 훅 안의 환경에도 `ORCA_APP_VERSION`이 있었다. 터미널은 간접 확인만 했다. Orca가 띄운 터미널 `claude`가 Bypass Permissions 경고에서 멈췄고, 그 동의는 사용자 대신 누르지 않았다. 같은 CLI가 같은 설정 파일을 읽고, Orca 자신의 상태 훅도 이 경로로 동작한다 | 채팅·터미널 모두 우리 훅으로 감지한다. 터미널은 Task 10에서 실제 사용으로 다시 확인한다 |
| `R2_ORCA_BIN` | 워커 환경에는 `ORCA_CLI_COMMAND`가 없고 `PATH`에 `orca`도 없다. `/Applications/Orca.app/Contents/Resources/bin/orca`는 있고, 워커에서 실행된다(`--version` → 1.4.310, `tab list` 성공). 워커의 `process.execPath`는 node가 아니라 `Orca Helper`(Electron)다. 워커 `PATH`에는 `/opt/homebrew/bin`과 nvm 경로가 있다 | `findOrca`: `ORCA_CLI_COMMAND` → darwin 기본 위치 → `PATH`(`orca`, win32는 `orca.cmd`·`orca.exe`). Windows 기본 위치는 확인 못 함. 워커에서 `process.execPath`를 node로 쓰지 않는다 |
| `R3_TAB_LIST` | `orca tab list --worktree path:<루트> --json` → `result.tabs[]`, 각 탭에 `browserPageId`, `url`, `index`, `active`, `title`, `worktreeId`. `tab create`는 `result.browserPageId`를 돌려준다 | `{ page: 'browserPageId', url: 'url' }` |
| `R3_SPLIT` | `--split right`로 2열이 됐다(사용자가 확인). `orca goto --page <id> --url <새 주소>`로 같은 탭을 다시 썼다. 키보드 초점이 남는지는 사용자가 알아보기 어려웠다 | `tabCreate`는 `--split right`를 유지한다. 초점은 Task 10에서 실제로 쳐 보며 다시 확인한다 |
| `R4_OPEN_PANEL` | 워커에서 `orca plugin open <key> --panel <id>`를 실행하니 닫혀 있던 오른쪽 사이드바가 열리고 패널이 보였다(사용자가 확인). 이미 보일 때 다시 부르면 다시 불러오지 않았다(불러온 시각 그대로). 폴더 플러그인의 키는 `local.<id>`다 | 폴더 설치 키는 `local.agent-live-view`. "다른 사이드바 화면 → 우리 패널" 전환과 초점은 Task 10에서 확인한다 |
| `R5_R7_CODEX` | 사용자가 Orca에서 Codex를 쓰지 않는다 | 확인 안 함. Codex 지원은 Claude Code와 같은 코드로 넣되 "확인 못 함"으로 문서에 적는다 |
| `R6_WORKER` | 상태 표시줄 항목이 있는 워커는 약 4분 동안 같은 pid로 살아 있었다(다시 시작 없음). `fs.watch` 알림이 왔고, `http.createServer`를 `127.0.0.1:0`에서 열 수 있었다 | 계획대로 `fs.watch`에 1초 폴링을 더한다 |

## 그 밖에 알게 된 것

- `orca plugin dev request <폴더> <이름> --data '<json>'`로 워커 처리기를 바로 불러 볼 수 있다. 제거는 `orca plugin dev unload <폴더>`이다.
- CLI로는 Orca 채팅 탭을 닫을 수 없다(`agent list`/`send`/`launch`만 있다).
- 사용자 설정에서 Orca가 터미널 `claude`를 `--dangerously-skip-permissions`로 띄우면 시작할 때 경고 화면이 나온다.
- 멈춤 판단(계획 Task 1 Step 10): `R1_CHAT_HOOKS`가 예이고, 분할 시 초점을 빼앗는다는 증거도 없으므로 Task 2로 간다.
