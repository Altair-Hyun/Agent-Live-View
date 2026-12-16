# Agent Live View — Orca 플러그인 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** VS Code 확장은 그대로 두고, 저장소에 Orca 플러그인 `orca-plugin/`을 추가한다. 이 플러그인은 Orca 채팅·터미널 에이전트의 수정을 오른쪽 사이드바 패널에서 한 글자씩 재생하고, UI 파일이면 2열로 나눈 오른쪽 칸의 Orca 브라우저에 번호를 붙인다.

**Architecture:** 흐름은 이렇다. 우리 에이전트 훅(Orca 전용) → `~/.claude/orca-live-view/inbox` → 플러그인 워커(Node) → 패널로 재생 계획을 보내고, 중계 서버로 번호를 보내고, `orca` CLI로 브라우저 칸과 패널을 연다. 로직은 CommonJS 순수 모듈(`orca-plugin/lib/`)에 두고 `node --test`로 검사한다. `worker.mjs`와 `panel/replay.js`는 이 모듈들을 잇기만 한다. VS Code 쪽 코드는 `orca-plugin/shared/`에 바이트 그대로 복사해서 쓴다.

**Tech Stack:** Node.js 내장 모듈, Orca 플러그인 API(Host API 1.10, `pluginApi: 1`), `orca` CLI, `node:test`. npm 의존성은 없다.

**Spec:** `docs/superpowers/specs/2026-12-16-orca-plugin-design.md` (실행자는 이 계획과 함께 읽는다)

## Global Constraints

- `agent-live-view/` 아래 파일은 하나도 바꾸지 않는다. 바꿀 일이 생기면 멈추고 사용자에게 묻는다.
- Orca 홈은 `~/.claude/orca-live-view/`이다. 테스트에서는 `ORCA_LIVE_VIEW_HOME`으로 바꾼다. 폴더는 700, 파일은 600으로 둔다.
- Orca 쪽의 경로·훅 명령·스킬 이름에는 `agent-live-view`라는 글자가 들어가면 안 된다. 우리 항목을 알아보는 표시 글자는 `orca-live-view`이다.
- 훅은 무슨 일이 있어도 출력 없이 `exit 0`으로 끝난다. 에이전트 작업을 막지 않는다.
- 의존성은 0개다. Node 내장 모듈과 Orca API만 쓴다.
- 사용자 초점을 빼앗지 않는다. `orca tab create`에 `--focus`를 쓰지 않는다.
- 매니페스트: `execution: "trusted-worker"`, `engines.orca: ">=1.4.291"`, `capabilities`는 `settings:own`, `storage:own`, `workspace:read`.
- 에이전트 색: `Claude Code` `#D97757`, `Codex` `#3B82F6`, 그 밖은 `#A855F7`.
- 강조: 설정한 초(기본 6) 동안 보이고, 마지막 1.5초에 옅어진다. 1분(60000ms) 넘은 이벤트는 버린다.
- 중계 서버는 `127.0.0.1`에만 연다. 데이터는 이 컴퓨터 밖으로 나가지 않는다.
- 플러그인 승인(`--approve <fingerprint>`)과 사용자 설정 파일(`~/.claude/settings.json`, `~/.codex/hooks.json`) 수정은 사용자가 그때 명시적으로 허락했을 때만 한다.
- 화면 문구는 한국어로, 기존 확장의 말투(짧은 평서문)를 따른다.
- 손 확인은 macOS에서만 한다. Windows·Linux는 CI 테스트만 돈다.
- 테스트 형식은 기존 `agent-live-view/test/*.test.js`와 같다(`node:test`, `node:assert/strict`, 임시 폴더는 `fs.mkdtempSync`).
- Orca 테스트 키트(`orca/testing`)를 쓰는 테스트는 `orca-plugin/test/orca/*.test.ts`에만 둔다. CI 대상(`orca-plugin/test/*.test.js`)과 섞지 않는다.
- 작업은 `feat/orca-plugin` 브랜치에서 하고 작업마다 커밋한다. 커밋 허락은 실행을 시작할 때 사용자에게 한 번 받는다.

## Review Focus

- Orca 워크스페이스가 아닌 폴더(예: `/tmp`의 파일)를 고쳐도 패널은 재생해야 한다. 이 경우 `workspaceId`는 `null`이고 브라우저 칸은 열지 않는다. → Task 6, 7 테스트
- 패널이 닫혔다 다시 열리면 지금 요청의 파일 탭과 번호가 돌아와야 한다. 이때는 재생하지 않고 결과만 보여 준다. → Task 6 `current()` 테스트
- 하위 에이전트나 연달아 온 수정은 온 순서대로 재생되고, 이름표가 `Claude Code · <하위 이름>`이어야 한다. → Task 6 테스트
- UI 파일인데 개발 서버가 없으면(`preview_url: null`) 브라우저 칸을 열려고 하지 않고 오류도 내지 않는다. → Task 6 테스트
- Windows 경로(`C:\a\src\App.jsx`)의 탭 이름과 `rel`은 `/`로 이어진 상대 경로여야 한다. → Task 6 테스트

---

## 파일 구조

```
orca-plugin/
  orca-plugin.json            Task 2 (뼈대), Task 8 (완성)
  worker.mjs                  Task 2 (빈 껍데기), Task 8 (연결)
  panel/replay.html           Task 2 (빈 껍데기), Task 9
  panel/replay.css            Task 9
  panel/replay.js             Task 9  — DOM 연결: 메시지 받기, 대기열, 그리기
  panel/player.js             Task 7  — 순수: 재생 계획 → 장면 목록
  panel/highlight.js          Task 7  — 순수: 간단한 문법 색칠
  hooks/orca-edit-hook.js     Task 4
  hooks/orca-prompt-hook.js   Task 4
  hooks/orca-history.js       Task 4
  lib/home.js                 Task 2  — Orca 홈, Orca 에이전트 판별
  lib/orca-hooks.js           Task 3  — 훅 등록·해제·상태, 기록 찾기 스킬
  lib/orca-cli.js             Task 5  — orca 명령 찾기·실행
  lib/browser.js              Task 5  — 브라우저 칸 여는 규칙
  lib/pipeline.js             Task 6  — 전달 폴더 → 재생 계획·번호·기록·브라우저
  shared/…                    Task 2  — agent-live-view/에서 복사(생성물, 손으로 고치지 않음)
  scripts/sync-shared.js      Task 2
  scripts/demo-event.js       Task 9  — 손 확인용 가짜 수정 이벤트
  test/*.test.js              CI 대상
  test/orca/worker.test.ts    Task 8  — orca plugin test 전용
.github/workflows/test.yml    Task 2 (단계 추가)
docs/08-orca-plugin.md        Task 10
```

`panel/player.js`와 `panel/highlight.js`는 브라우저 `<script>`와 Node `require` 양쪽에서 읽혀야 한다. 그래서 끝에서 `module`이 있으면 `module.exports`에, 없으면 `globalThis.AlvPlayer` / `globalThis.AlvHighlight`에 내놓는다. ESM으로 쓰지 않는다.

---

### Task 1: Orca 동작 확인 (시험 플러그인)

설계 8장의 7가지를 실제로 확인하고, 뒤 작업이 쓸 값을 정해 결과 문서에 적는다. 시험 플러그인은 저장소 밖 `/tmp/alv-spike/`에 만들고 끝나면 지운다.

**Files:**
- Create: `docs/superpowers/specs/2026-12-16-orca-plugin-spike.md`
- Create (버림): `/tmp/alv-spike/plugin/{orca-plugin.json, worker.mjs, panel.html}`, `/tmp/alv-spike/dump-hook.js`

**Interfaces:**
- Produces (결과 문서에 아래 이름으로 정확한 값을 적는다. Task 2·5·8이 그대로 쓴다):
  - `R1_ORCA_ENV`: Orca 에이전트를 알아볼 환경 변수 판별식. 채팅과 터미널 둘 다에서 참이고, Orca 밖 터미널에서는 거짓이어야 한다. 이 채팅 세션에는 `CLAUDE_CODE_ENTRYPOINT=orca`와 `ORCA_APP_VERSION`이 있음을 이미 확인했다. 둘 다에 있으면 `Boolean(env.ORCA_APP_VERSION)`을 쓴다.
  - `R1_CHAT_HOOKS`: Orca 채팅의 Claude Code가 `~/.claude/settings.json`의 사용자 `PostToolUse`·`UserPromptSubmit` 훅을 실행하는가(예/아니오)
  - `R2_ORCA_BIN`: 워커 안에서 `orca`를 찾는 규칙과 macOS의 실제 경로, 워커 환경에 `ORCA_CLI_COMMAND`가 있는지
  - `R3_TAB_LIST`: `orca tab list --json`의 결과에서 탭 하나의 페이지 id 필드 이름과 주소 필드 이름(예: `{ page: 'browserPageId', url: 'url' }`)
  - `R3_SPLIT`: `--split right` 결과가 2열인지, 초점이 남는지, `goto`로 다시 쓸 수 있는지
  - `R4_OPEN_PANEL`: `orca plugin open <key> --panel <id>`가 사이드바를 바꾸는지, 초점이 남는지, 이미 보일 때 다시 불러도 아무 일이 없는지, 그리고 폴더 설치 시 플러그인 키(`orca plugin list`의 `pluginKey`)
  - `R6_WORKER`: 상태 표시줄 항목이 있을 때 워커가 2분 넘게 쉬어도 같은 프로세스로 살아 있는지, `fs.watch`·`http.createServer`가 되는지
  - `R5_R7_CODEX`: Orca 터미널·채팅의 Codex에서 `~/.codex/hooks.json` 훅과 `apply_patch`가 오는지(사용자가 Codex를 안 쓰면 "확인 안 함")

- [ ] **Step 1: 시험 플러그인 작성**
  - 매니페스트: `manifestVersion: 2`, `execution: "trusted-worker"`, `main: "worker.mjs"`, `engines.orca: ">=1.4.291"`, `capabilities: settings:own, storage:own, workspace:read`.
  - `contributes`: 패널 `{ id: "spike", title: "Spike", entry: "panel.html", whenHidden: "keep" }` 하나, `statusBarItems` 하나.
  - 워커는 `orca.panels.handle`로 아래 처리기를 등록한다.
    - `env`: 이름이 `/^(ORCA_|TERM_PROGRAM|CLAUDE_CODE|VSCODE_)/`에 맞는 환경 변수의 이름만 돌려준다.
    - `cli`: `{args}`를 받아 `orca`를 `execFile`로 실행하고 `{code, stdout, stderr}`를 돌려준다.
    - `server`: `127.0.0.1:0`에서 "spike ok"를 응답하는 서버를 한 번만 띄우고 포트와 `process.pid`를 돌려준다.
    - `watch`: 임시 폴더에 `fs.watch`를 건 뒤 파일 하나를 쓰고, 알림이 1초 안에 왔는지 돌려준다.
- [ ] **Step 2: 검사** — `orca plugin validate /tmp/alv-spike/plugin --json`. 기대 결과: exit 0.
- [ ] **Step 3: 승인 받고 불러오기**
  - `orca plugin dev load /tmp/alv-spike/plugin --json`을 실행한다. exit 3과 함께 `error.data`에 권한 목록과 fingerprint가 나온다.
  - 그 목록을 사용자에게 보여 주고 허락을 받는다. 허락을 받은 뒤에만 `--approve <fingerprint>`를 붙여 다시 실행한다.
- [ ] **Step 4: R2·R6 확인**
  - `orca plugin dev request /tmp/alv-spike/plugin env`와 `cli --data '{"args":["--version"]}'`, 그리고 `server`, `watch`를 실행해 값을 적는다.
  - 2분 넘게 기다린 뒤 `server`를 다시 불러 포트와 pid가 같은지 본다.
- [ ] **Step 5: R3 확인**
  - `cli`로 `["tab","create","--url","http://127.0.0.1:<port>/","--worktree","path:<저장소 루트>","--split","right","--json"]`을 실행한다. 사용자에게 화면이 2열이 됐는지, 키보드 초점이 채팅 입력칸에 남았는지 묻는다.
  - 이어서 `["tab","list","--worktree","path:<저장소 루트>","--json"]`의 결과 모양을 적는다. 그 페이지 id로 `["goto","--page",<id>,"--url","http://127.0.0.1:<port>/?x","--json"]`이 되는지 본다.
  - 확인이 끝나면 만든 탭을 닫는다.
- [ ] **Step 6: R4 확인**
  - 사이드바를 파일 목록으로 둔 상태에서 `cli`로 `["plugin","open",<pluginKey>,"--panel","spike","--json"]`을 실행한다.
  - 사이드바가 바뀌는지, 초점이 남는지 사용자에게 묻는다.
  - 패널이 보이는 상태에서 한 번 더 불러 아무 변화가 없는지 본다.
- [ ] **Step 7: R1 확인**
  - Orca 터미널의 환경 변수 이름을 모은다. `orca terminal create --help`로 사용법을 확인한 뒤, `env | grep -E "^(ORCA_|TERM_PROGRAM|CLAUDE_CODE_ENTRYPOINT|VSCODE_)" | cut -d= -f1 | sort`의 결과를 `/tmp/alv-spike/term-env.txt`에 남긴다.
  - 사용자 허락을 받고 `~/.claude/settings.json`에 임시 `PostToolUse` 훅(`{"type":"command","command":"<node>","args":["/tmp/alv-spike/dump-hook.js"]}`)을 더한다. 원본은 `.bak`으로 둔다. `dump-hook.js`는 `tool_name`과 위 패턴에 맞는 환경 변수 이름을 `/tmp/alv-spike/hook-log.txt`에 한 줄씩 덧붙인다.
  - 사용자에게 새 Orca 채팅을 열고 "`/tmp/alv-spike/target.txt`에 한 줄 추가해 줘"를 요청해 달라고 한다. Orca 터미널의 `claude`에서도 같은 요청을 해 달라고 한다.
  - 로그를 확인한 뒤 임시 훅을 빼고 원본으로 되돌린다.
- [ ] **Step 8: R5·R7 확인** — 사용자에게 Orca에서 Codex를 쓰는지 묻는다. 쓰면 Step 7과 같은 방법으로 `~/.codex/hooks.json`을 확인하고, 안 쓰면 "확인 안 함"으로 적는다.
- [ ] **Step 9: 정리와 결과 문서**
  - 시험 플러그인을 내리고(`orca plugin --help`로 dev 플러그인 제거 명령을 확인) `/tmp/alv-spike`를 지운다.
  - 결과 문서에 R1~R7의 값과 그에 따른 결정을 적는다. 결정은 설계 8장의 "안 될 때" 열을 따른다.
- [ ] **Step 10: 멈춤 판단**
  - `R1_CHAT_HOOKS`가 아니오이거나, `R3_SPLIT`에서 초점을 빼앗는데 되돌릴 방법이 없으면 Task 2로 가지 말고 사용자에게 보고한다.
- [ ] **Step 11: 커밋** — `git add docs/superpowers/specs/2026-12-16-orca-plugin-spike.md && git commit -m "Record Orca plugin spike results"`

---

### Task 2: 뼈대 · 공유 복사본 · Orca 홈

**Files:**
- Create: `orca-plugin/orca-plugin.json`, `orca-plugin/worker.mjs`(빈 껍데기), `orca-plugin/panel/replay.html`(빈 껍데기)
- Create: `orca-plugin/scripts/sync-shared.js`, `orca-plugin/shared/**`(스크립트로 생성)
- Create: `orca-plugin/lib/home.js`
- Test: `orca-plugin/test/sync.test.js`, `orca-plugin/test/home.test.js`
- Modify: `.github/workflows/test.yml` (단계 추가만)

**Interfaces:**
- Consumes: `R1_ORCA_ENV` (Task 1 결과 문서)
- Produces:
  - `scripts/sync-shared.js`
    - `SHARED_FILES = ['edit-hook.js','prompt-hook.js','history.js','lib/replay.js','lib/marks.js','lib/history.js','lib/devserver.js','lib/proxy.js','lib/hooks-setup.js','media/overlay.js']` (`agent-live-view/` 기준)
    - `syncShared({ from, to, check = false }) → { changed: string[] }`
    - 명령줄: `node orca-plugin/scripts/sync-shared.js`는 복사한다. `--check`는 다른 파일이 있으면 그 이름을 찍고 exit 1.
  - `lib/home.js`
    - `orcaHome(env = process.env, homedir = os.homedir()) → string`: `env.ORCA_LIVE_VIEW_HOME`가 있으면 그것, 없으면 `<homedir>/.claude/orca-live-view`
    - `useOrcaHome(env = process.env) → string`: `env.AGENT_LIVE_VIEW_HOME = orcaHome(env)`로 맞추고 그 값을 돌려준다
    - `isOrcaAgent(env) → boolean`: `R1_ORCA_ENV`
    - `inboxDir(home) → string`: `path.join(home, 'inbox')`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// test/home.test.js
test('기본 Orca 홈은 ~/.claude/orca-live-view', () => {
  assert.equal(orcaHome({}, '/u'), path.join('/u', '.claude', 'orca-live-view'));
});
test('ORCA_LIVE_VIEW_HOME으로 바꾼다', () => assert.equal(orcaHome({ ORCA_LIVE_VIEW_HOME: '/t/h' }, '/u'), '/t/h'));
test("Orca 홈 경로에 'agent-live-view' 글자가 없다", () => assert.ok(!orcaHome({}, '/u').includes('agent-live-view')));
test('useOrcaHome은 공유 lib이 읽는 AGENT_LIVE_VIEW_HOME을 맞춘다', () => {
  const env = { ORCA_LIVE_VIEW_HOME: '/t/h' }; useOrcaHome(env); assert.equal(env.AGENT_LIVE_VIEW_HOME, '/t/h');
});
test('Orca 에이전트 판별', () => {
  assert.equal(isOrcaAgent({ ORCA_APP_VERSION: '1.4.310', CLAUDE_CODE_ENTRYPOINT: 'orca' }), true);
  assert.equal(isOrcaAgent({ TERM_PROGRAM: 'vscode', VSCODE_IPC_HOOK_CLI: '/x' }), false);
  assert.equal(isOrcaAgent({}), false);
});
// test/sync.test.js — SHARED_FILES 하나마다
test('shared/<file>이 agent-live-view/<file>과 바이트 단위로 같다', ...); // Buffer.equals
```

- [ ] **Step 2: 실패 확인** — `node --test "orca-plugin/test/*.test.js"`. 기대 결과: 모듈이 없어 FAIL.
- [ ] **Step 3: `lib/home.js`, `scripts/sync-shared.js` 구현**
  - `node orca-plugin/scripts/sync-shared.js`로 `shared/`를 만든다. 폴더 구조는 원본의 상대 경로 그대로다(`shared/lib/replay.js`, `shared/media/overlay.js`).
- [ ] **Step 4: 매니페스트와 빈 껍데기 작성**
  - `id: "agent-live-view"`, `name: "Agent Live View"`, `version: "0.1.0"`, 위 Global Constraints의 실행 프로필·엔진·권한.
  - `contributes.panels`: `[{ "id": "replay", "title": "Agent Live View", "entry": "panel/replay.html", "ui": "html", "whenHidden": "keep", "icon": <눈 모양 path 아이콘> }]`. `validate`가 아이콘 path를 경고하면 `"activity"`로 바꾼다.
  - `worker.mjs`는 `export default function activate(orca) { orca.log('start') }`, `replay.html`은 제목만 있는 페이지로 둔다.
- [ ] **Step 5: 통과 확인**
  - `node --test "orca-plugin/test/*.test.js"`. 기대 결과: PASS.
  - `orca plugin validate orca-plugin --json`. 기대 결과: exit 0.
- [ ] **Step 6: CI에 단계 추가**
  - 기존 단계 아래에 `name: Orca plugin tests`로 `node orca-plugin/scripts/sync-shared.js --check`와 `node --test "orca-plugin/test/*.test.js"`를 더한다. 기존 단계는 바꾸지 않는다.
- [ ] **Step 7: 커밋** — `git add orca-plugin .github/workflows/test.yml && git commit -m "Scaffold the Orca plugin with shared copies and its own home"`

---

### Task 3: 훅 등록 · 해제 (`lib/orca-hooks.js`)

**Files:**
- Create: `orca-plugin/lib/orca-hooks.js`
- Test: `orca-plugin/test/orca-hooks.test.js`

**Interfaces:**
- Consumes: `shared/lib/hooks-setup.js`의 `targets(homedir, env)`, `findNode(env, platform)`. 같은 파일의 `handlers`·`addOurs`·`removeOurs`는 **테스트에서 VS Code 항목을 만들 때만** 쓴다.
- Produces:
  - `MARK = 'orca-live-view'`, `SKILL = 'orca-live-view-history'`
  - `HOOK_FILES = ['hooks/orca-edit-hook.js','hooks/orca-prompt-hook.js','hooks/orca-history.js','lib/home.js','shared/edit-hook.js','shared/prompt-hook.js','shared/history.js','shared/lib/marks.js','shared/lib/replay.js','shared/lib/devserver.js','shared/lib/history.js']`
  - `hooksDir(home) → path.join(home, 'hooks')`
  - `installHookFiles(pluginDir, destDir) → number`: 바뀐 파일 수. 상대 경로를 그대로 두고, 내용이 같으면 건너뛴다.
  - `handlers(node, destDir, platform) → { 'Claude Code': { edit, prompt }, Codex: { edit, prompt } }`
    - 스크립트: `<destDir>/hooks/orca-edit-hook.js`, `<destDir>/hooks/orca-prompt-hook.js`
    - 시간 제한: edit 10, prompt 5
    - Claude Code: `{ type:'command', command: node, args:[script], timeout }`
    - Codex: `{ type:'command', command: '"<node>" "<script>"', timeout }`, win32면 `commandWindows: '& "<node>" "<script>"'`를 더한다
  - `status({ homedir, env, home }) → Array<{ agent, file, state: 'none'|'current'|'broken'|'unreadable' }>`: 설정 폴더가 있는 에이전트만 돌려준다
  - `register({ node, homedir, env, platform, home }) → Array<{ agent, file, ok, error? }>`: 훅과 기록 찾기 스킬을 함께 깐다
  - `unregister({ homedir, env }) → Array<{ agent, file, removed, error? }>`: 훅과 스킬을 함께 뺀다
  - 스킬 자리: `<homedir>/.claude/skills/orca-live-view-history/SKILL.md`, `<homedir>/.agents/skills/orca-live-view-history/SKILL.md`
    - 표시 줄: `<!-- installed by the Agent Live View Orca plugin; removed when its hooks are unregistered -->`
    - 본문: 공유 `skillText`와 같은 내용이되, 명령은 `"<node>" "<destDir>/hooks/orca-history.js"`이고, 보관 기준 문구는 "Orca 설정 → Agent Live View"를 가리킨다

- [ ] **Step 1: 실패하는 테스트 작성** (임시 홈에 `.claude/`, `.codex/` 폴더를 만든다)

```js
test('등록하면 Claude Code PostToolUse(matcher "Edit|Write|MultiEdit")와 UserPromptSubmit에 우리 항목이 하나씩 생긴다', ...);
test('Codex hooks.json에는 PostToolUse(matcher "^apply_patch$")와 UserPromptSubmit이 생긴다', ...);
test('VS Code 항목(agent-live-view)은 Orca 등록·해제 뒤에도 그대로 남는다', () => {
  // 공유 addOurs로 VS Code 항목을 넣어 둔 settings.json → register → unregister
  // assert: VS Code 항목 수 그대로(2), Orca 항목 0
});
test('공유 removeOurs(VS Code 쪽)는 Orca 항목을 지우지 않는다', () => assert.equal(sharedRemoveOurs(jsonWithOnlyOrca), 0));
test('두 번 등록해도 우리 항목은 이벤트마다 하나다', ...);
test('바꾸기 전 원본을 settings.json.bak으로 남긴다', ...);
test('JSON이 깨진 설정 파일은 그대로 두고 ok:false', ...);
test('win32면 Codex 항목에 commandWindows: & "<node>" "<script>"', ...);
test("Orca 훅 명령 JSON에 'agent-live-view' 글자가 없다", ...);
test('status: none → 등록 후 current → node 경로가 사라지면 broken', ...);
test('스킬: 같은 이름의 남의 SKILL.md(표시 줄 없음)는 덮어쓰지도 지우지도 않는다', ...);
test('installHookFiles: HOOK_FILES를 상대 경로 그대로 복사하고, 두 번째는 0개', ...);
```

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/orca-hooks.test.js`. 기대 결과: FAIL.
- [ ] **Step 3: 구현**
  - 설정 읽기·쓰기는 공유 `hooks-setup.js`와 같은 규칙으로 이 파일 안에 둔다. 공유 쪽이 이 함수들을 내보내지 않기 때문이다.
  - 규칙: 없으면 `{}`, 깨졌으면 예외, `.bak`을 남기고 임시 파일에 쓴 뒤 바꿔 넣기.
- [ ] **Step 4: 통과 확인** — 같은 명령. 기대 결과: PASS.
- [ ] **Step 5: 커밋** — `git commit -m "Register the Orca plugin's own agent hooks beside the VS Code ones"`

---

### Task 4: 훅 스크립트 (수정 · 질문 · 기록 찾기)

**Files:**
- Create: `orca-plugin/hooks/orca-edit-hook.js`, `orca-plugin/hooks/orca-prompt-hook.js`, `orca-plugin/hooks/orca-history.js`
- Test: `orca-plugin/test/hooks.test.js` (실제 `node` 자식 프로세스로 실행한다)

**Interfaces:**
- Consumes:
  - `lib/home.js`의 `orcaHome`, `useOrcaHome`, `isOrcaAgent`, `inboxDir`
  - `shared/edit-hook.js`의 `buildEvent(input, env) → Promise<Event|null>`
  - `shared/lib/marks.js`의 `extensionRunning(home)`, `writeJsonAtomic(file, data)`
- Produces:
  - `orca-edit-hook.js`가 내보내는 `writeEvent(input, { env, home }) → Promise<string|null>`: 쓴 파일 경로, 안 썼으면 `null`
    - 직접 실행하면 stdin JSON을 읽어 `writeEvent`를 부르고, 무조건 출력 없이 끝난다
    - 안 쓰는 경우: `env.AGENT_LIVE_VIEW_DISABLE`이 있거나, `!isOrcaAgent(env)`이거나, `!extensionRunning(home)`이거나, `buildEvent`가 `null`을 줄 때
    - 파일 이름: `` `${String(ts).padStart(13,'0')}-${process.pid}-${Math.floor(Math.random()*1e6)}.json` ``, 위치는 `inboxDir(home)`
  - `orca-prompt-hook.js`: `!isOrcaAgent(process.env)`면 출력 없이 끝낸다. 아니면 `useOrcaHome()` 뒤에 `require('../shared/prompt-hook.js')`
  - `orca-history.js`: `spawnSync(process.execPath, [<shared/history.js>, ...argv], { env: { ...process.env, AGENT_LIVE_VIEW_HOME: orcaHome() }, stdio: 'inherit' })`. exit 코드는 자식의 것을 따른다.

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test('Orca 환경이고 워커 표시가 있으면 Orca inbox에 v1 이벤트를 쓴다', async () => {
  // markAlive(home) → Edit 입력(tool_name 'Edit', file_path 임시 파일, old/new) → writeEvent
  // assert: ev.v===1, ev.agent==='Claude Code', ev.snapshots[file]===현재 내용, ev.edits[0]==={old,new}
});
test('Orca 환경이 아니면(TERM_PROGRAM=vscode) 아무것도 쓰지 않는다', ...);   // null, inbox 비어 있음
test('워커 표시가 없으면 아무것도 쓰지 않는다', ...);
test('AGENT_LIVE_VIEW_DISABLE=1이면 쓰지 않는다', ...);
test('깨진 stdin이어도 exit 0, stdout은 빈 문자열', ...);                      // 자식 프로세스
test('질문 훅: Orca 홈의 #2로 문맥을 붙이고 번호 파일을 지운다', () => {
  // saveMarks(root, [{n:2,file,line:5,endLine:5,selectors:['.btn'],texts:['Save PDF'],agent:'Claude Code'}], home)
  // 자식: stdin {cwd: root, prompt: '2번 더 크게'}
  // assert: additionalContext가 '#2 = ' 포함, marksFile(root, home) 없음
});
test('질문 훅: Orca 환경이 아니면 출력 없음, 번호 파일 그대로', ...);
test('질문 훅: AGENT_LIVE_VIEW_HOME(VS Code 쪽)에만 번호가 있으면 출력 없음', ...);
test('기록 찾기: Orca 홈의 요청을 list로 보여 준다', ...);  // Recorder로 기록 1건 → `orca-history.js list` 출력에 파일 이름
```

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/hooks.test.js`. 기대 결과: FAIL.
- [ ] **Step 3: 세 스크립트 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령. 기대 결과: PASS.
- [ ] **Step 5: 커밋** — `git commit -m "Add Orca-only edit, prompt and history hook scripts"`

---

### Task 5: Orca 명령 (`lib/orca-cli.js`) · 브라우저 칸 규칙 (`lib/browser.js`)

**Files:**
- Create: `orca-plugin/lib/orca-cli.js`, `orca-plugin/lib/browser.js`
- Test: `orca-plugin/test/orca-cli.test.js`, `orca-plugin/test/browser.test.js`

**Interfaces:**
- Consumes: `R2_ORCA_BIN`, `R3_TAB_LIST`, `R3_SPLIT` (Task 1 결과 문서)
- Produces:
  - `findOrca({ env = process.env, platform = process.platform, exists = fs.existsSync }) → string|null`
    - 찾는 순서: `env.ORCA_CLI_COMMAND` → darwin이면 `/Applications/Orca.app/Contents/Resources/bin/orca` → `R2_ORCA_BIN`의 Windows 규칙 → `PATH`의 `orca`(win32면 `orca.cmd`, `orca.exe`)
  - `createCli({ bin, run = defaultRun }) → OrcaCli`
    - `run(bin, args) → Promise<{ code: number, stdout: string }>`. 기본값은 `execFile`이고 시간 제한은 10초다
  - `OrcaCli` (실패는 예외 대신 `false` / `[]`)
    - `tabList(root) → Promise<Array<{ page: string, url: string }>>`: 인자 `['tab','list','--worktree',`path:${root}`,'--json']`, 필드는 `R3_TAB_LIST`대로 바꿔 담는다
    - `tabCreate(url, root) → Promise<boolean>`: `['tab','create','--url',url,'--worktree',`path:${root}`,'--split','right','--json']`. `R3_SPLIT`이 분할을 못 쓴다고 했으면 `--split right`를 뺀다
    - `goto(page, url) → Promise<boolean>`: `['goto','--page',page,'--url',url,'--json']`
    - `openPanel(pluginKey, panelId) → Promise<boolean>`: `['plugin','open',pluginKey,'--panel',panelId,'--json']`
  - `createBrowser({ cli, storage, log }) → { ensure({ root, devUrl, proxy }) → Promise<{ action: 'none'|'reused'|'created'|'fallback', url: string|null }> }`
    - `cli`는 `OrcaCli|null`, `storage`는 `{ get(key) → Promise<any>, set(key, value) → Promise<void> }`, `proxy`는 `{ origin: string, viewers: number }`
    - 저장 키 `'relayOrigins'`: 문자열 배열, 새것이 앞, 최대 20개
    - `LOCAL_HOSTS = ['localhost','127.0.0.1','[::1]']`
  - 규칙 순서
    1. `devUrl`이 http(s)·로컬이 아니면 `{none, null}`
    2. `proxy.viewers > 0`이면 `{none, null}`
    3. `url = new URL(d.pathname + d.search, proxy.origin).href`, 그리고 `proxy.origin`을 기억한다
    4. `cli`가 없으면 `{fallback, url}`
    5. `tabList(root)`에서 주소의 origin이 기억한 중계 주소인 탭이 있으면 `goto` → 성공하면 `reused`, 실패하면 `fallback`
    6. 없으면 `tabCreate` → 성공하면 `created`, 실패하면 `fallback`

- [ ] **Step 1: 실패하는 테스트 작성** (가짜 `run`·`cli`가 받은 인자를 기록한다)

```js
test('findOrca: ORCA_CLI_COMMAND가 먼저', ...);
test('findOrca: darwin 기본 위치', () => assert.equal(findOrca({ env:{}, platform:'darwin', exists: p => p === '/Applications/Orca.app/Contents/Resources/bin/orca' }), '/Applications/Orca.app/Contents/Resources/bin/orca'));
test('findOrca: 아무 데도 없으면 null', ...);
test('tabCreate 인자는 정확히 [tab,create,--url,u,--worktree,path:/r,--split,right,--json]', ...);
test("어떤 명령에도 '--focus'가 없다", ...);
test('exit 코드가 0이 아니거나 ok:false면 false / []', ...);
test('tabList는 R3_TAB_LIST 필드를 {page,url}로 바꿔 준다', ...);
test('ensure: 원격 주소(https://example.com)면 none', ...);
test('ensure: 연결된 화면이 있으면 none, CLI 호출 없음', ...);
test('ensure: 기억한 중계 주소의 탭이 있으면 goto로 reused, tabCreate 없음', ...);
test('ensure: 없으면 tabCreate로 created, 중계 origin을 기억한다', ...);
test('ensure: cli가 null이거나 tabCreate가 false면 fallback과 url', ...);
test('ensure: 기억은 최대 20개, 새것이 앞', ...);
```

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/orca-cli.test.js orca-plugin/test/browser.test.js`. 기대 결과: FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령. 기대 결과: PASS.
- [ ] **Step 5: 커밋** — `git commit -m "Open the web view as a right-hand split through the orca CLI"`

---

### Task 6: 처리 흐름 (`lib/pipeline.js`)

`extension.js`의 비(非)화면 로직을 옮긴다: `normalizeEvent`, `scanInbox`, `pump`, `recordMarks`, `recordHistory`, `onSnapshot`, `getScreen`, `checkResets`, `pruneHistory`. 화면에 그리는 일은 하지 않고, 패널에 보낼 메시지만 만든다.

**Files:**
- Create: `orca-plugin/lib/pipeline.js`
- Test: `orca-plugin/test/pipeline.test.js`

**Interfaces:**
- Consumes:
  - `shared/lib/replay.js`: `changesFromEvent(ev, { previous })`, `diffOps(before, after)`, `typingPlan(text, { cps, maxMs })`
  - `shared/lib/marks.js`: `describeOp`, `loadMarks`, `saveMarks`, `marksFile`, `projectRoot`
  - `shared/lib/history.js`: `Recorder`, `putBlob`, `projectDir`, `find`, `readBlob`, `prune`
  - `lib/home.js`의 `inboxDir`
  - Task 5의 `Browser`
- Produces:
  - `createPipeline(deps) → Pipeline`
  - `deps`
    - `home: string`
    - `settings: () => Settings`
    - `post: (event, payload) => void`
    - `focused: () => string|null` (지금 보는 워크스페이스 id)
    - `workspaceFor: (root) => Promise<string|null>`
    - `proxies: { ensure(origin, root) → Promise<{origin, viewers}>, broadcast(root, ev) → void }`
    - `browser: Browser`
    - `openPanel: () => Promise<void>`
    - `log: (s) => void`
    - `now?: () => number`
    - `path?: typeof path` (기본 `path`, 테스트에서 `path.win32`)
  - `Settings = { enabled, typingReplay, typingSpeed, highlightSeconds, openBrowser, numberBadges, numberReferences, agentsClaudeCode, agentsCodex, historyMaxRequests, historyDays }`
  - `Pipeline`
    - `scan(): Promise<void>`: 전달 폴더를 읽고, 처리가 끝날 때까지 기다린다
    - `checkResets(): void`
    - `onSnapshot(origin, snap): void`
    - `getScreen(key): { snap, marks } | null`
    - `current(): ReplayPlay[]`: 지금 요청의 파일별 마지막 결과. 이 항목들은 `typing: false`다
  - 패널 메시지
    - `'replay.play'` → `ReplayPlay = { id, root, workspaceId: string|null, file, rel, agent, label, color, newRequest: boolean, typing: boolean, highlightSeconds: number, before: string|null, after: string|null, ops: Array<{ at, del, ins, steps: Array<{ text, delay }> }>|null, marks: Array<{ n, line, color }>, large: boolean }`
    - `'replay.reset'` → `{ root }`
    - `'state'` → `{ fallbackUrl: string }`
  - 값
    - `STALE_MS = 60000`, `LARGE_CHARS = 200000`(`before.length + after.length`가 넘으면 `large: true`이고 `before`, `ops`는 `null`)
    - 단계 예산: `Math.min(3500, Math.max(400, 6000 / Math.max(1, ops.length)))`, `cps = settings.typingSpeed`
    - `label`: 하위 에이전트가 있으면 `` `${agent} · ${subagent}` ``
    - `rel`: `path.relative(root, file).split(path.sep).join('/')`
- 동작
  - `newRequest`는 그 프로젝트에서 새 요청이 시작된 뒤 첫 재생에서만 `true`다(`staleRoots`).
  - `workspaceId !== null`이고, `workspaceId === focused()`이고, 이번 요청에서 아직 패널을 꺼내지 않았을 때만 `openPanel()`을 부른다. `checkResets`가 그 프로젝트의 "꺼냄" 표시를 지운다.
  - `preview_url`이 있고 `settings.openBrowser`가 켜져 있으면 `proxies.ensure(origin, root)` → `browser.ensure(...)`를 한다. 결과가 `fallback`이면 `post('state', { fallbackUrl })`.
  - 번호 네모가 꺼져 있어도 번호는 저장한다. 브라우저로 보내는 것만 `numberBadges`를 따른다(`{type:'marks', marks, flash}`).
  - 새 요청(번호 파일이 사라짐)을 알아채면 `broadcast {type:'capture', kind:'before'}`, `{type:'reset'}`, `post('replay.reset')`, `recorder.close`, `prune(root, { maxRequests: settings.historyMaxRequests, days: settings.historyDays })` 순서로 한다.

- [ ] **Step 1: 실패하는 테스트 작성**
  - 이벤트는 실제 임시 파일과 공유 `buildEvent`로 만든다.
  - `process.env.AGENT_LIVE_VIEW_HOME`은 임시 홈으로 둔다.
  - `deps`는 호출을 기록하는 가짜다.

```js
test('Edit 하나 → replay.play 하나: ops를 이어 붙이면 after, steps의 text를 이으면 ins', ...);
test('번호를 1부터 매겨 Orca 홈에 저장하고, numberBadges면 broadcast에 marks와 flash를 보낸다', ...);
test('numberBadges가 꺼져 있어도 번호는 저장하고 broadcast는 하지 않는다', ...);
test('enabled가 꺼져 있으면 아무것도 보내지 않고 이벤트 파일은 지운다', ...);
test('agentsCodex가 꺼져 있으면 Codex 이벤트를 버린다', ...);
test('1분 넘은 이벤트는 지우고 재생하지 않는다', ...);
test('하위 에이전트: label이 "Claude Code · reviewer"', ...);                         // Review Focus
test('연달아 온 두 이벤트는 ts 순서대로 재생된다', ...);                                  // Review Focus
test('Orca 워크스페이스가 아니면 workspaceId null, 재생은 하고 browser.ensure·openPanel은 없다', ...); // Review Focus
test('UI 파일인데 preview_url이 null이면 proxies.ensure도 browser.ensure도 부르지 않는다', ...);    // Review Focus
test('Windows 경로의 rel은 "src/App.jsx"', ...);                                      // Review Focus (path.win32 주입)
test('지금 보는 워크스페이스의 첫 수정에서만 openPanel 한 번, 새 요청 뒤 다시 한 번', ...);
test('다른 워크스페이스의 수정은 openPanel을 부르지 않는다', ...);
test('번호 파일이 사라지면 replay.reset, 다음 재생은 newRequest: true', ...);
test('200000자가 넘는 파일은 large: true, before·ops는 null, after는 그대로', ...);
test('typingReplay가 꺼져 있으면 typing: false', ...);
test('browser가 fallback을 주면 state에 fallbackUrl을 보낸다', ...);
test('current()는 파일마다 마지막 결과만, typing: false로 돌려준다', ...);              // Review Focus
test('기록: 수정이 기록되고, onSnapshot(after)이 그 요청의 화면으로 붙는다', ...);
```

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/pipeline.test.js`. 기대 결과: FAIL.
- [ ] **Step 3: `createPipeline` 구현**
  - `extension.js`의 같은 이름 함수들을 기준으로 옮긴다.
  - 경로 함수는 테스트에서 `path.win32`를 넣을 수 있게 `deps.path`(기본 `path`)를 받는다.
- [ ] **Step 4: 통과 확인** — 같은 명령. 기대 결과: PASS.
- [ ] **Step 5: 커밋** — `git commit -m "Turn inbox events into replay plans, numbers and history"`

---

### Task 7: 패널 순수 모듈 (`panel/player.js`, `panel/highlight.js`)

**Files:**
- Create: `orca-plugin/panel/player.js`, `orca-plugin/panel/highlight.js`
- Test: `orca-plugin/test/player.test.js`, `orca-plugin/test/highlight.test.js`

**Interfaces:**
- Consumes: Task 6의 `ReplayPlay`
- Produces (`AlvPlayer`)
  - `timeline(play, { speed = 1 }) → Frame[]`
    - `Frame = { text: string, caret: number|null, sel: [number, number]|null, delay: number }`
    - 시간 값은 `playChange`와 같다(ms, 모두 `/ speed`)
      - 첫 장면: 커서 `ops[0].at`, 350
      - op마다: 커서 `at + del.length`, 140
      - 지울 글자가 있으면: `sel [at, at + del.length]`, 320 → 지운 글자, 커서 `at`, 120
      - 그다음 `steps`마다: 글자를 넣고, 커서 이동, `step.delay`
    - 마지막 장면: `text === play.after`, `caret: null`
    - `!play.typing || play.large || !play.ops`면 장면 하나 `{ text: after, caret: null, sel: null, delay: 0 }`
  - `changedLines(after, ops) → number[]`: 0부터 센 줄 번호, 정렬·중복 제거. 지우기만 한 op는 `at`이 있는 줄
  - `shouldAnimate(play, focusedId) → boolean`: `play.workspaceId === null || play.workspaceId === focusedId`
  - `speedFor(backlog) → number`: `1 + backlog`
- Produces (`AlvHighlight`)
  - `langOf(file) → 'js'|'css'|'html'|'plain'`
    - `js`: jsx tsx js ts mjs cjs
    - `css`: css scss sass less
    - `html`: html htm vue svelte astro mdx
  - `tokenize(line, lang) → Array<{ text: string, cls: 'k'|'s'|'c'|'n'|'t'|null }>`: 토큰의 `text`를 이어 붙이면 `line`과 같다

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test('timeline 마지막 장면은 after, caret null — 삽입만/삭제만/교체/여러 op 각각', ...);
test('지울 글자가 있으면 sel 장면이 삭제 장면 바로 앞에 온다', ...);
test('speed 2면 delay 합이 절반', ...);
test('typing:false나 large면 장면 하나', ...);
test('changedLines: 새 줄을 넣으면 그 줄들, 지우기만 했으면 그 자리 줄', ...);
test('shouldAnimate: workspaceId null이면 늘 true, 다르면 false', ...);                  // Review Focus
test('tokenize: 이어 붙이면 원래 줄 (js/css/html 견본 각 3줄)', ...);
test('tokenize js: const는 k, "a"는 s, // x는 c, 42는 n, <button의 button은 t', ...);
test('tokenize css: .btn { color: red; } 에서 /* */는 c', ...);
test('langOf: App.tsx→js, a.scss→css, x.vue→html, README→plain', ...);
```

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/player.test.js orca-plugin/test/highlight.test.js`. 기대 결과: FAIL.
- [ ] **Step 3: 두 모듈 구현** (파일 구조 절의 내보내기 방식)
- [ ] **Step 4: 통과 확인** — 같은 명령. 기대 결과: PASS.
- [ ] **Step 5: 커밋** — `git commit -m "Add the panel's replay timeline and a tiny highlighter"`

---

### Task 8: 워커 연결 (`worker.mjs`) · 매니페스트 완성

**Files:**
- Modify: `orca-plugin/worker.mjs`, `orca-plugin/orca-plugin.json`
- Test: `orca-plugin/test/orca/worker.test.ts` (`orca plugin test` 전용)

**Interfaces:**
- Consumes: Task 2~6의 모든 lib, `R4_OPEN_PANEL`(플러그인 키), `R6_WORKER`
- Produces
  - 패널 요청(`orca.panels.handle`)
    - `'panel.hello'` → `{ plays: ReplayPlay[], hooks: Array<{ agent: string, state: 'none'|'current'|'broken'|'unreadable' }>, fallbackUrl: string|null }` (`hooks`는 `status()` 결과의 `agent`, `state`)
    - `'hooks.register'` → `register()` 결과
  - 명령(`orca.commands.register`): `'toggle'`, `'hooks.register'`, `'hooks.unregister'`, `'panel.open'`
  - 상태 표시줄 `'alv'`
    - 평소: `text: 'Agent Live View', icon: 'activity', tone: 'neutral'`
    - 꺼짐: `text: 'Agent Live View (꺼짐)'`
    - 재생 메시지를 보낼 때마다: `` text: `● ${label} 수정 중`, tone: 'accent' ``, 마지막 메시지 4초 뒤 평소로
    - 누르면 늘 `toggle`(설계 7.8)이다. `statusBar.update`로는 명령을 바꿀 수 없어서, 설계 7.6의 "재생 중에 누르면 패널 열기"는 명령 팔레트의 `panel.open`이 대신한다(계획에서 정함)

- [ ] **Step 1: 매니페스트 완성**
  - `main: "worker.mjs"`
  - `contributes.events: [{ "on": "workspace.changed" }]`
  - `contributes.statusBarItems: [{ "id": "alv", "text": "Agent Live View", "icon": "activity", "command": "toggle" }]`
  - `contributes.commands`
    - `toggle`: "Agent Live View: 켜기/끄기"
    - `hooks.register`: "Agent Live View: 훅 등록"
    - `hooks.unregister`: "Agent Live View: 훅 해제"
    - `panel.open`: "Agent Live View: 패널 열기"
  - `contributes.settings`: 아래 11개. 제목·설명은 VS Code `package.json`의 설명 문구를 쓴다.

| key | type | default | 범위 |
|---|---|---|---|
| `enabled` | boolean | true | |
| `typingReplay` | boolean | true | |
| `typingSpeed` | number | 45 | minimum 5 |
| `highlightSeconds` | number | 6 | minimum 0 |
| `openBrowser` | boolean | true | |
| `numberBadges` | boolean | true | |
| `numberReferences` | boolean | true | |
| `agentsClaudeCode` | boolean | true | |
| `agentsCodex` | boolean | true | |
| `historyMaxRequests` | integer | 100 | 1–1000 |
| `historyDays` | integer | 15 | 1–365 |

- [ ] **Step 2: 실패하는 테스트 작성**

```ts
// test/orca/worker.test.ts — import 전에 process.env.ORCA_LIVE_VIEW_HOME = 임시 폴더
test('켜지면 상태 표시줄을 한 번 이상 갱신하고 alive 표시를 만든다', ...);
test("request('panel.hello')는 plays: [], hooks 상태를 돌려준다", ...);
test("command('toggle')은 enabled 설정을 뒤집는다", ...);
test('deactivate 뒤 alive 표시가 지워진다', ...);
```

- [ ] **Step 3: 실패 확인** — `orca plugin test orca-plugin --json`. 기대 결과: 실패 목록에 위 테스트.
- [ ] **Step 4: `activate(orca)` / `deactivate()` 구현**
  - 공유 CJS는 `createRequire(import.meta.url)`로 불러온다.
  - 켜질 때 순서
    1. `useOrcaHome()`, inbox 폴더 생성(700)
    2. `markAlive(home)`
    3. `installHookFiles(<플러그인 폴더>, hooksDir(home))`
    4. `savePrefs({ numberReferences })`
    5. 중계 서버 표(origin → `createProxy(origin, () => <shared/media/overlay.js 내용>, { onSnapshot, getScreen })`)
    6. `findOrca` → `createCli` → `createBrowser`(`orca.storage`) → `createPipeline`
    7. `fs.watch(inbox)`에 1000ms 간격으로 `scan()`·`checkResets()`
    8. `workspace.changed`로 지금 보는 워크스페이스 id를 기억하고, `workspaceFor`는 `workspace.list`의 `path`를 `projectRoot`와 비교한다
    9. `settings.onDidChange`로 `prefs`, 번호 네모 다시 보내기, 기록 정리
  - `deactivate`: 타이머·감시 정리, 중계 서버 닫기, alive 표시 지우기
  - `openPanel`은 `cli.openPanel(R4 플러그인 키, 'replay')`
- [ ] **Step 5: 통과 확인**
  - `orca plugin test orca-plugin --json`. 기대 결과: 모두 통과.
  - `orca plugin validate orca-plugin --json`. 기대 결과: exit 0.
  - `node --test "orca-plugin/test/*.test.js"`. 기대 결과: PASS.
- [ ] **Step 6: 불러와 보기 (사용자 승인)**
  - `orca plugin dev load orca-plugin --json`을 실행한다. 권한 목록을 사용자에게 보여 주고, 허락을 받은 뒤에만 `--approve <fingerprint>`를 붙인다.
  - `orca plugin logs <키>`에서 `start`를 확인하고, `~/.claude/orca-live-view/alive/`에 pid 파일이 있는지 확인한다.
- [ ] **Step 7: 커밋** — `git commit -m "Wire the Orca worker: inbox, relay, browser split, panel and settings"`

---

### Task 9: 패널 화면 (`panel/replay.html`, `replay.css`, `replay.js`)

**Files:**
- Modify: `orca-plugin/panel/replay.html`
- Create: `orca-plugin/panel/replay.css`, `orca-plugin/panel/replay.js`, `orca-plugin/scripts/demo-event.js`

**Interfaces:**
- Consumes:
  - `AlvPlayer`, `AlvHighlight` (Task 7)
  - 메시지 `replay.play`, `replay.reset`, `state` (Task 6)
  - 요청 `panel.hello`, `hooks.register` (Task 8)
  - 프레임 API: `orca.plugin.on`, `orca.plugin.request`, `orca.on('workspace.changed')`, `orca.on('theme')`, `orca.host.call('editor.readTypography')`, `orca.host.call('shell.openExternal')`
- Produces: `scripts/demo-event.js <file>`. 지정한 파일의 내용을 바꾼 Edit 이벤트를 Orca 홈 inbox에 쓴다(`buildEvent` 사용, env에 `R1_ORCA_ENV` 값을 넣음). 손 확인용이다.
- 화면 동작 (설계 7.6)
  - 위쪽에 파일 탭을 둔다. 같은 `root`에서 `newRequest: true`가 오면 그 프로젝트의 지난 탭을 지운다.
  - 줄 번호, `tokenize` 색칠, 커서 막대와 이름표(에이전트 색), `sel`은 빨간 배경(`rgba(244,63,94,.32)`, 테두리 `.65`), 커서 줄 옅은 색을 그린다.
  - 끝나면 `changedLines`를 초록(`rgba(46,204,113,α)`, α 0.30 → 0.04 여섯 단계)으로 강조한다. `highlightSeconds` 동안 보이고 마지막 1.5초에 옅어진다. 줄 끝에는 번호 배지(①… 20을 넘으면 숫자)를 붙인다.
  - 커서가 화면 밖으로 나가면 따라 스크롤한다.
  - 자체 대기열을 두고 `speedFor(대기 중 개수)`로 재생한다. `shouldAnimate`가 거짓인 메시지는 재생 없이 결과만 넣어 둔다.
  - 처음 열리면 `panel.hello`의 `plays`로 탭을 복원한다(재생 없이).
  - `hooks` 중 하나라도 `state`가 `current`가 아니면 맨 위에 "에이전트 훅이 등록되지 않았습니다 [등록]" 줄을 띄운다(누르면 `hooks.register`). `hooks`가 빈 배열이면(설정 폴더가 없음) "Claude Code·Codex 설정 폴더를 찾지 못했습니다"를 띄운다.
  - `fallbackUrl`이 있으면 "웹 화면: <주소> [복사] [외부 브라우저로 열기]" 줄을 띄운다.
  - 색은 `--orca-*` 변수를, 글꼴은 `editor.readTypography`를 쓴다.
  - 아무것도 없을 때는 "대기 중 · 에이전트가 파일을 고치면 여기서 재생합니다"를 보여 준다.

- [ ] **Step 1: 구현** (`replay.html`이 `player.js`, `highlight.js`, `replay.js`를 순서대로 `<script src>`로 읽는다)
- [ ] **Step 2: 다시 불러오기** — `orca plugin dev reload orca-plugin --json`. 권한이 바뀌었으면 Task 8 Step 6처럼 사용자 승인을 받는다.
- [ ] **Step 3: 재생 중 모습 확인**
  - 저장소 안 임시 파일로 `node orca-plugin/scripts/demo-event.js <파일>`을 실행한다.
  - 1초 안에 `orca plugin shot <키> --panel replay`로 PNG를 남기고 열어 본다. 기대 결과: 이름표 커서와 글자가 일부만 쳐진 상태.
- [ ] **Step 4: 끝난 모습 확인** — 5초 뒤 다시 찍는다. 기대 결과: 최종 내용, 초록 강조, 줄 끝 ①.
- [ ] **Step 5: 안내 줄 확인**
  - 훅을 해제한 상태로 패널을 다시 연다. 기대 결과: [등록] 줄이 보인다.
  - `PATH`와 `ORCA_CLI_COMMAND`를 비운 테스트용 환경에서 확인한다(구현자가 방법을 정함). 기대 결과: 주소 복사 줄이 보인다.
- [ ] **Step 6: 커밋** — `git commit -m "Draw the keystroke replay in the Orca sidebar panel"`

---

### Task 10: 실제 확인(macOS) · 문서

**Files:**
- Create: `docs/08-orca-plugin.md`
- Modify: `docs/README.md`(표에 한 줄), `README.md`(Orca 절 짧게), `HANDOFF.md`(다음 할 일)

- [ ] **Step 1: 시연 프로젝트 준비**
  - `/tmp/alv-demo`에 `git init`을 하고 `index.html`과 `style.css`를 만든다.
  - 그 폴더에서 `python3 -m http.server 5173`으로 개발 서버를 띄운다. `devserver.js`가 작업 폴더로 찾는다.
  - Orca에 이 폴더를 프로젝트로 연다.
- [ ] **Step 2: 훅 등록** — 패널의 [등록]을 누른다(사용자 승인). `~/.claude/settings.json`에 `orca-live-view` 항목 2개가 생겼는지, VS Code 항목이 있었다면 그대로인지 확인한다.
- [ ] **Step 3: 채팅에서 확인** (설계 4장 흐름)
  - 새 Orca 채팅에서 "제목과 버튼 문구를 바꿔 줘"를 보낸다.
  - 패널이 앞으로 오고 한 글자씩 재생되는가
  - 오른쪽에 2열 브라우저 칸이 열리고 번호 네모가 보이는가
  - 초점이 채팅 입력칸에 남는가
  - "2번 더 크게"를 보내면 에이전트가 `#2 =` 문맥을 받는가
- [ ] **Step 4: 터미널에서 확인** — Orca 터미널의 `claude`로 Step 3을 반복한다. 다음 요청에서 브라우저 칸이 다시 나뉘지 않는지도 본다.
- [ ] **Step 5: 기록 찾기 확인** — 에이전트에게 "아까 바꾼 거 뭐였지?"라고 묻는다. 기대 결과: `orca-history.js list`가 실행된다.
- [ ] **Step 6: 함께 쓰기 확인** — VS Code 확장이 깔린 환경이면, VS Code에서 "훅 등록"을 한 번 눌러도 Orca 항목이 남는지 본다.
- [ ] **Step 7: 문서 작성**
  - `docs/08-orca-plugin.md`(한국어)에 설치(폴더, 승인), 훅 등록, 화면, 설정, 한계, 제거를 적는다. 제거 항목에는 "제거 전에 훅 해제"와 Task 1에서 확인 못 한 항목을 넣는다.
  - `docs/README.md`의 표에 한 줄을 더하고, `README.md`에 "Orca" 절을 3~5줄로 적는다.
  - `HANDOFF.md`에 다음 할 일을 적는다: 기록 화면, Git·카탈로그 배포와 태그 이름, Windows 손 확인.
- [ ] **Step 8: 전체 테스트**
  - `node --test "agent-live-view/test/*.test.js"`와 `node --test "orca-plugin/test/*.test.js"`. 기대 결과: 둘 다 PASS.
  - `node orca-plugin/scripts/sync-shared.js --check`. 기대 결과: exit 0.
- [ ] **Step 9: 커밋** — `git commit -m "Document the Orca plugin and record the macOS check"`
