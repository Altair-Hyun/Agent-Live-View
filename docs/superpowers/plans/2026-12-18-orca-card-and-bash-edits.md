# 카드 연결과 Bash 수정 표시 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Orca 카드에서 도는 에이전트가 고친 코드는 어느 레포·폴더의 파일이든, Edit 도구든 Bash 명령이든, 그 카드의 사이드 창에 보이게 한다(git 명령이 바꾼 것은 빼고).

**Architecture:** 훅이 이벤트에 Orca 식별자(`orca: {session, pane}`)를 붙이고, 워커가 `orca agent list`로 세션 → 카드를 찾아 재생을 그 카드에 붙인다. Bash는 새 훅(`hooks/orca-bash-hook.js`)이 명령 전(PreToolUse)에 관련 레포의 `git status`와 고쳐진 파일 내용·git 기록 크기를 찍고, 명령 후(PostToolUse·PostToolUseFailure)에 비교해 바뀐 파일마다 지금의 `Write` 이벤트 꼴로 inbox에 쓴다. 워커는 그대로 재생하되 6개 이상이면 타이핑 없이 묶음으로 보낸다.

**Tech Stack:** Node.js(내장 모듈만), `node:test`, git CLI, Orca CLI(`orca agent list`), Orca 플러그인 테스트 키트(`orca plugin test`).

**Spec:** `docs/superpowers/specs/2026-12-17-orca-card-and-bash-edits-design.md` (실행자는 계획과 함께 읽는다)

## Global Constraints

- `orca-plugin/shared/`와 `agent-live-view/`는 고치지 않는다. `node orca-plugin/scripts/sync-shared.js --check`가 늘 통과해야 한다.
- 훅은 출력 없이 늘 `exit 0`. 모든 예외를 삼킨다.
- 훅은 읽기만 한다. git은 모두 `execFileSync('git', ['--no-optional-locks', '-C', root, …], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })`(셸 없음).
- 의존성 추가 없음. `lib/`·`hooks/`는 CommonJS + `'use strict'`, 주석은 한국어(기존 꼴).
- 값: 관련 레포 최대 **6**, 내용 파일당 **256 KiB**·합계 **4 MiB**, 타이핑 기준 **5개**(6개 이상이면 결과만), `orca agent list` 재조회 간격 **3초**, 남은 스냅숏 **10분**, Bash 훅 시간 제한 **10초**, 훅이 더하는 시간 목표 **0.3초**(macOS, 보통 레포).
- 문구 그대로: 상태 줄 `${label} · Bash 한 번에 파일 ${count}개 → 결과만 보여 줌`, 배너 `Bash 수정도 보려면 훅을 다시 등록해 주세요` + 버튼 `다시 등록`.
- 사용자 프로젝트 이름을 코드·테스트·문서에 쓰지 않는다(A/B, ws1/ws2로).
- **커밋은 작업 브랜치 `orca-card-bash-edits`(작업 폴더 `.worktrees/orca-card-bash-edits`)에서만** 한다(사용자 동의 2026-12-18). main에 합치는 것은 끝난 뒤 사용자에게 묻는다. 각 Task는 테스트 통과 뒤 커밋으로 끝난다(커밋 메시지는 영어 명령형 한 줄 + 본문, 기존 꼴).
- 테스트: `node --test "orca-plugin/test/*.test.js"`. 워커 연결은 `orca plugin test orca-plugin`(Orca CLI: `/Applications/Orca.app/Contents/Resources/bin/orca`).
- Windows: 경로는 `path`로만 잇는다. 같은 코드가 CI(windows-latest)에서 통과해야 한다. 손 확인은 macOS.

## Review Focus

1. **Orca 카드는 대개 linked worktree다.** `logs/HEAD`는 그 worktree의 git-dir에, `logs/refs/stash`는 common-dir에 있다. 기대: worktree에서도 `sed`는 보이고 `stash`는 빠진다 → Task 4 테스트.
2. **커밋이 하나도 없는 레포(HEAD 없음).** `rev-parse HEAD`가 실패해도 새 파일은 보여야 한다 → Task 4 테스트.
3. **공백·따옴표가 든 경로**(`printf x >"my dir/x.txt"`). 기대: 한 경로로 읽힌다 → Task 3 테스트.
4. **Pre 없이 온 Post**(등록 직후의 세션, Pre 시간 초과). 기대: 아무것도 안 쓰고 `exit 0` → Task 5 테스트.
5. **`git status -z`의 이름 바꾸기 항목**(`R  new\0old\0`). 기대: 뒤 항목을 밀지 않는다 → Task 4 테스트.

---

### Task 1: 이벤트에 Orca 식별자, 세션 → 카드 찾기

**Files:**
- Modify: `orca-plugin/lib/home.js` (`orcaIds`, `bashDir` 추가)
- Modify: `orca-plugin/hooks/orca-edit-hook.js` (`ev.orca` 붙이기, `eventName` 내보내기)
- Modify: `orca-plugin/lib/orca-cli.js` (`agentList`)
- Create: `orca-plugin/lib/agent-cards.js`
- Test: `orca-plugin/test/home.test.js`, `hooks.test.js`, `orca-cli.test.js`, Create `orca-plugin/test/agent-cards.test.js`

**Interfaces:**
- Produces:
  - `orcaIds(env) → { session: string|null, pane: string|null }` — `ORCA_AGENT_SESSION_ID`, `ORCA_PANE_KEY`.
  - `bashDir(home) → string` — `path.join(home, 'bash')`.
  - `eventName(ts) → string` (orca-edit-hook.js에서 내보냄. Task 5가 씀).
  - `cli.agentList() → Promise<object[]>` — `orca agent list --json`의 `result.agents`, 실패면 `[]`.
  - `cardPathOf(rows, ids) → string|null` — `orcaSessionId === ids.session`이 먼저, 없으면 `paneKey === ids.pane`. `worktreeId`의 첫 `::` 뒤를 돌려준다(`::`가 없으면 null).
  - `createAgentCards({ list, now = Date.now, gapMs = 3000 }) → { cardPath(ids): Promise<string|null> }` — 찾은 세션·칸은 기억한다. 모르는 것이 오면 `list()`를 다시 부르되 `gapMs`에 한 번까지. 동시에 불려도 `list()`는 한 번. `list()` 예외면 null.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// home.test.js
test('orcaIds: 채팅 세션 ID와 칸 키를 읽고, 없으면 null', () => {
  assert.deepEqual(orcaIds({ ORCA_AGENT_SESSION_ID: 'S1', ORCA_PANE_KEY: 'P1' }), { session: 'S1', pane: 'P1' });
  assert.deepEqual(orcaIds({}), { session: null, pane: null });
});
// hooks.test.js — 기존 '수정 훅: Orca 환경이고…' 꼴로
test('수정 훅: 이벤트에 orca 식별자를 붙인다', async () => {
  // env: { ...ORCA, ORCA_AGENT_SESSION_ID: 'S1' } → JSON.parse(파일).orca deepEqual { session: 'S1', pane: null }
});
// orca-cli.test.js — 기존 가짜 run 꼴로
test('agentList: agent list --json의 agents, 실패·모양이 다르면 []', async () => {
  // run이 받은 인자 deepEqual ['agent', 'list', '--json']; {ok:true,result:{agents:[{a:1}]}} → [{a:1}]; code 1 → []; result:{} → []
});
// agent-cards.test.js
const ROWS = [
  { orcaSessionId: 'S1', paneKey: 'P1', worktreeId: 'repo-1::/w/a' },
  { orcaSessionId: 'S2', paneKey: 'P2', worktreeId: 'repo-2::/w/b' },
];
test('cardPathOf: 세션 ID가 먼저, 없으면 칸 키, 못 찾거나 ::가 없으면 null', () => {
  assert.equal(cardPathOf(ROWS, { session: 'S2', pane: 'P1' }), '/w/b');
  assert.equal(cardPathOf(ROWS, { session: 'X', pane: 'P1' }), '/w/a');
  assert.equal(cardPathOf(ROWS, { session: 'X', pane: null }), null);
  assert.equal(cardPathOf([{ orcaSessionId: 'S1', worktreeId: 'no-sep' }], { session: 'S1', pane: null }), null);
  assert.equal(cardPathOf([{ orcaSessionId: 'S1', worktreeId: 'r::C:\\w\\a' }], { session: 'S1', pane: null }), 'C:\\w\\a');
});
test('cardPath: 한 번 찾은 세션은 다시 묻지 않는다', async () => { /* 두 번 불러 '/w/a', list 호출 1번 */ });
test('cardPath: 모르는 세션은 3초에 한 번만 다시 묻는다', async () => {
  // now: 0 → list 1번·null, 1000 → list 그대로 1번·null, 3000 → list 2번
});
test('cardPath: ids가 null이거나 둘 다 null이면 묻지 않고 null', async () => {});
test('cardPath: list가 예외를 던져도 null', async () => {});
test('cardPath: 동시에 두 번 불러도 list는 한 번', async () => {});
```

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/agent-cards.test.js orca-plugin/test/home.test.js orca-plugin/test/orca-cli.test.js orca-plugin/test/hooks.test.js` → 새 테스트가 FAIL(`orcaIds is not a function` 등).

- [ ] **Step 3: 구현** — 위 Interfaces대로. `orca-edit-hook.js`는 `buildEvent` 결과에 `ev.orca = orcaIds(env)`를 더한다(공유 `buildEvent`는 고치지 않음).

- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS. 전체 `node --test "orca-plugin/test/*.test.js"`도 PASS.

---

### Task 2: 카드 순서를 파이프라인과 워커에 잇기

**Files:**
- Modify: `orca-plugin/lib/pipeline.js:131` (workspaceId 순서), JSDoc의 deps에 `agentWorkspace` 추가
- Modify: `orca-plugin/worker.mjs` (`createAgentCards` 연결)
- Test: `orca-plugin/test/pipeline.test.js`, `orca-plugin/test/orca/worker.test.ts`

**Interfaces:**
- Consumes: Task 1의 `createAgentCards`, `cli.agentList`, 이벤트의 `orca`.
- Produces: pipeline deps `agentWorkspace?: (ids: {session, pane}) => Promise<string|null>`. 순서: `ev.orca`가 있으면 `agentWorkspace(ev.orca)` → cwd의 카드 → 파일의 카드 → null.
- worker.mjs: `agentWorkspace = async (ids) => { const p = await cards.cardPath(ids); return p ? workspaceFor(p) : null; }`, `cards = createAgentCards({ list: () => (cli ? cli.agentList() : Promise.resolve([])) })`.

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `drop()`에 `orca` 옵션을 더해(`if (orca) ev.orca = orca`):

```js
test('Orca가 알려 준 카드가 cwd보다 먼저다', async () => {
  const { home, root, rec, p } = setup({ workspaceFor: () => 'ws2', deps: { agentWorkspace: async (o) => (o.session === 'S1' ? 'ws1' : null) } });
  await drop(home, { file: path.join(root, 'a.txt'), after: 'b\n', old: 'a', neu: 'b', cwd: root, orca: { session: 'S1', pane: null } });
  await p.scan();
  assert.equal(plays(rec)[0].workspaceId, 'ws1');
});
test('Orca 카드를 못 찾으면 cwd → 파일 순서', async () => { /* agentWorkspace → null, 결과 'ws2' */ });
test('이벤트에 orca가 없으면 agentWorkspace를 부르지 않는다', async () => { /* 호출 수 0 */ });
```

`worker.test.ts`: 가짜 orca가 `agent list`에 `process.env.ALV_FAKE_AGENTS`(JSON)를 `{ agents }`로 돌려주게 한다. 테스트 `Orca 세션의 카드(A)에 붙는다: 파일·cwd가 B여도`: `workspace.list`에 A·B 두 줄, 이벤트는 파일·cwd가 B이고 `orca: { session: 'S-A', pane: null }`, `ALV_FAKE_AGENTS=[{orcaSessionId:'S-A',worktreeId:'r::'+A}]` → `replay.play`의 `workspaceId === fs.realpathSync(A)`.

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/pipeline.test.js` → 새 테스트 FAIL(`ws2`가 나옴).
- [ ] **Step 3: 구현** — 위 순서대로.
- [ ] **Step 4: 통과 확인** — `node --test "orca-plugin/test/*.test.js"` PASS, `orca plugin test orca-plugin` PASS.

---

### Task 3: 명령 글자에서 경로 뽑기, git 기록 가리기 (순수 함수)

**Files:**
- Create: `orca-plugin/lib/bash-edits.js` (1부)
- Test: Create `orca-plugin/test/bash-edits.test.js`

**Interfaces:**
- Produces:
  - `pathsInCommand(command, cwd, { homedir = os.homedir(), platform = process.platform } = {}) → string[]` — 절대 경로, 중복 없이, 나온 순서. 셸 따옴표(`'…'`, `"…"`, win32가 아니면 `\` 이스케이프)를 풀고, `; && || | > >> < ( )`에서 끊는다(붙어 있어도: `>out.txt`). 경로로 보는 낱말: `/`, `~/`, `./`, `../`, `$HOME/`, `${HOME}/`로 시작하거나 `/`(win32는 `\`도)가 든 것, win32의 `C:\…`·`/c/…`. `://`가 든 낱말은 뺀다. `-`로 시작하고 `=`가 있으면 `=` 뒤만 본다. 그 밖의 `-`로 시작하는 낱말은 뺀다. 풀기는 `platform`에 맞는 `path.win32`/`path.posix`의 `resolve(cwd, …)`.
  - `classifyReflog(text) → 'none' | 'commit' | 'other'` — 새로 붙은 reflog 줄들. 메시지는 각 줄의 첫 `\t` 뒤. 줄이 없으면 `'none'`. 모두 `commit`으로 시작하고 `commit (merge)`가 아니면 `'commit'`, 아니면 `'other'`.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
const O = { homedir: '/h', platform: 'darwin' };
test('pathsInCommand: 절대·~·./·../·/가 든 낱말을 cwd 기준으로 푼다', () => {
  assert.deepEqual(pathsInCommand(`cd /w/b && sed -i '' 's/x/y/' src/a.py ~/n.md ../c.txt`, '/w/a', O),
    ['/w/b', '/w/a/s/x/y', '/w/a/src/a.py', '/h/n.md', '/w/c.txt']);
});
test('pathsInCommand: 따옴표 속 공백, 붙은 리다이렉트, $HOME', () => {
  assert.deepEqual(pathsInCommand(`printf hi >"my dir/x.txt"; cat </tmp/in $HOME/z`, '/w', O),
    ['/w/my dir/x.txt', '/tmp/in', '/h/z']);
});
test('pathsInCommand: URL과 옵션은 빼고 --out=경로는 값만', () => {
  assert.deepEqual(pathsInCommand(`curl https://x.y/z -o ./o.txt --out=/tmp/p`, '/w', O), ['/w/o.txt', '/tmp/p']);
});
test('pathsInCommand: win32는 C:\\…와 /c/…를 푼다', () => {
  assert.deepEqual(pathsInCommand(`type C:\\w\\a.txt /c/w/b.txt`, 'C:\\w', { homedir: 'C:\\h', platform: 'win32' }),
    ['C:\\w\\a.txt', 'C:\\w\\b.txt']);
});
const line = (msg) => `${'0'.repeat(40)} ${'1'.repeat(40)} A <a@b> 1700000000 +0900\t${msg}\n`;
test('classifyReflog: 커밋만 있으면 commit, 다른 git 명령이 하나라도 있으면 other', () => {
  assert.equal(classifyReflog(''), 'none');
  assert.equal(classifyReflog(line('commit: x') + line('commit (amend): y') + line('commit (initial): z')), 'commit');
  for (const m of ['pull: Fast-forward', 'reset: moving to HEAD', 'checkout: moving from a to b', 'merge b: Fast-forward',
    'rebase (finish): returning to refs/heads/a', 'cherry-pick: x', 'revert: Revert "x"', 'commit (merge): x']) {
    assert.equal(classifyReflog(line('commit: x') + line(m)), 'other', m);
  }
});
```

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/bash-edits.test.js` → FAIL(모듈 없음).
- [ ] **Step 3: 구현** — 위 Interfaces대로.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS.

---

### Task 4: 명령 전후 비교 (git)

**Files:**
- Modify: `orca-plugin/lib/bash-edits.js` (2부)
- Test: `orca-plugin/test/bash-edits.test.js`

**Interfaces:**
- Consumes: Task 3의 `pathsInCommand`, `classifyReflog`.
- Produces:
  - 상수 `MAX_REPOS = 6`, `MAX_FILE_BYTES = 256 * 1024`, `MAX_TOTAL_BYTES = 4 * 1024 * 1024`.
  - `takeBefore({ command, cwd, at = Date.now(), homedir, platform, trusted = [] }) → Snapshot` — `trusted`: Orca 워크스페이스 실제 경로들(스펙 5장 "믿을 수 있는 레포에서만 git을 돌린다")
  - `changesAfter(snap) → { file: string, before: string|null, after: string }[]` — 레포 순서대로, 레포 안에서는 상대 경로 순, 그다음 loose.
  - 타입: `Snapshot = { v: 1, at, cwd, repos: RepoSnap[], loose: { [abs]: FileSnap } }`, `RepoSnap = { root, gitDir, commonDir, head: string|null, files: { [rel]: FileSnap }, logs: { head: number, stash: number } }`(로그 크기, 없으면 -1), `FileSnap = { exists: boolean, size?: number, mtimeMs?: number, text: string|null }`.

정해 둔 규칙(나머지는 스펙 5장 "흐름"):
- 믿음 규칙(2026-12-18 보안 결정): 폴더 D가 `trusted`의 어떤 W 안(같음 포함)에 있을 때만 D에서 `git rev-parse`를 부른다. 찾은 최상위 R은 어떤 W가 R과 같거나 R 안에 있을 때만 믿는다. 믿지 않는 곳의 경로는 git 없이 loose로만 본다(파일일 때).
- 관련 레포: cwd의 git 최상위가 먼저, 그다음 `pathsInCommand` 경로의 최상위. 경로가 폴더면 그 폴더, 아니면 부모 폴더가 있을 때 그 부모. 둘 다 없으면 버린다. 이미 찾은 레포 안의 경로는 git을 다시 부르지 않는다. 6개까지.
- 레포를 못 찾았거나 믿지 않는 레포의 경로 중 폴더가 아닌 것만 `loose`에 넣는다(없는 파일이면 `exists: false`).
- `changesAfter`는 스냅숏을 다시 검사한다: `head`는 `/^[0-9a-f]{40,64}$/`일 때만 쓰고, `rel`은 상대 경로이고 `..` 조각이 없을 때만, loose 경로는 절대 경로일 때만 쓴다.
- 훅 안의 "전 = 후" 비교는 CRLF를 LF로 맞춘 뒤 한다(Windows autocrlf: `git show`는 LF, 파일은 CRLF). 이벤트에 싣는 내용은 바꾸지 않는다(워커가 맞춤).
- 레포마다 Pre: 최상위·git-dir·common-dir(최상위 기준 절대 경로)과 HEAD. HEAD가 없어도 앞의 셋은 얻어야 한다. `status --porcelain=v1 -z --untracked-files=all`에서 X나 Y가 `R`/`C`인 항목은 다음 NUL 칸(옛 이름)을 건너뛴다. 목록의 파일마다 `FileSnap`(내용은 상한 안에서만, 넘으면 `text: null`).
- 레포마다 Post: stash 로그 크기가 바뀌었거나 HEAD 로그가 줄었으면 그 레포는 건너뛴다. HEAD 로그가 늘었으면 늘어난 바이트를 `classifyReflog`에 넘겨 `'other'`면 건너뛴다. `'commit'`이고 Pre의 HEAD가 있으면 `git diff --name-only -z <전 HEAD> HEAD`를 후보에 더한다.
- 후보마다: 지금 파일이 아니면(지워짐) 빼고, Pre `FileSnap`과 크기·수정 시각이 같으면 뺀다. 전 = Pre의 `text`(목록에 있었으면, 상한을 넘었으면 null), 아니면 `git show <전 HEAD>:<rel>`(실패·HEAD 없음이면 `''`). 전이나 후에 NUL이 있으면 빼고, 전 = 후면 뺀다.
- `loose`도 같은 비교(전에 없던 파일은 전 `''`).

- [ ] **Step 1: 실패하는 테스트를 쓴다** — 도우미 `repo()`: 임시 폴더를 실제 경로로, `git init -q`, user 설정, `a.txt`='a\n' 커밋. `git(r, ...args)`도 둔다.

```js
test('sed처럼 추적 파일을 고치면 전·후가 나온다', () => {
  const r = repo(); const snap = takeBefore({ command: `sed -i '' s/a/b/ a.txt`, cwd: r });
  fs.writeFileSync(path.join(r, 'a.txt'), 'b\n');
  assert.deepEqual(changesAfter(snap), [{ file: path.join(r, 'a.txt'), before: 'a\n', after: 'b\n' }]);
});
test('새 파일은 전이 빈 글, 지운 파일·바이너리·무시 파일은 빠진다', () => {});
test('명령 전에 이미 고쳐져 있던 파일: 명령이 안 건드리면 빠지고, 건드리면 그때 내용이 전', () => {});
test('고치고 커밋까지 한 명령은 보인다', () => { /* 창 안에서 a.txt 쓰고 git commit -qam x → before 'a\n' after 'b\n' */ });
test('git 명령이 바꾼 레포는 통째로 빠진다', () => {
  // 각각 새 레포에서: reset --hard(같은 HEAD, 고쳐 둔 파일 되돌림), checkout -qb 뒤 다른 브랜치로 switch, stash, stash pop → []
});
test('sed와 git reset이 한 명령이면 그 레포는 빠지지만 다른 레포 수정은 남는다', () => {});
test('cwd가 git이 아니면 명령에 직접 나온 파일만 본다', () => { /* printf x > ./n.txt → before '' */ });
test('명령 글자의 다른 레포도 본다(cd B && sed …)', () => {});
test('관련 레포는 6개까지', () => { /* 7개 레포 경로가 든 명령 → snap.repos.length 6 */ });
test('256 KiB 넘게 고쳐져 있던 파일은 전이 null', () => {});
test('worktree 카드: sed는 보이고 stash는 빠진다', () => { /* git worktree add 뒤 그 폴더를 cwd로 */ });          // Review Focus 1
test('커밋이 없는 레포에서도 새 파일이 보인다', () => {});                                                          // Review Focus 2
test('이름 바꾸기 항목이 있어도 다음 항목을 읽는다', () => { /* git mv a.txt b.txt + 고쳐 둔 c.txt → c.txt만 고치면 c.txt 하나 */ }); // Review Focus 5
```

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/bash-edits.test.js` → 새 테스트 FAIL.
- [ ] **Step 3: 구현** — 위 규칙대로.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS, 전체 테스트 PASS.

---

### Task 5: Bash 훅 스크립트

**Files:**
- Create: `orca-plugin/hooks/orca-bash-hook.js`
- Modify: `orca-plugin/lib/orca-hooks.js` (`HOOK_FILES`에 `'hooks/orca-bash-hook.js'`, `'lib/bash-edits.js'`, `'lib/home.js'`는 이미 있음)
- Modify: `orca-plugin/worker.mjs` (`workspaces.json` 쓰기)
- Test: `orca-plugin/test/hooks.test.js`

**Interfaces:**
- Consumes: Task 1의 `orcaIds`, `bashDir`, `eventName`, Task 4의 `takeBefore`·`changesAfter`, 공유 `extensionRunning`·`writeJsonAtomic`·`projectRoot`(marks), `findDevServer`·`UI_FILE_RE`(devserver).
- Produces: `handle(input, { env = process.env, home, now = Date.now } = {}) → Promise<string[]>` — 쓴 파일 경로(Pre: 스냅숏 하나, Post: 이벤트들, 그 밖: `[]`).
  - 아무것도 안 하는 경우: `env.AGENT_LIVE_VIEW_DISABLE`, `!isOrcaAgent(env)`, `!extensionRunning(home)`, `tool_name !== 'Bash'`.
  - id = `tool_use_id`, 없으면 `sha1(session_id + '\0' + command)`의 앞 16자. 파일 이름은 `[^A-Za-z0-9_-]`를 `_`로 바꾼 `<id>.json`(`bashDir(home)` 안).
  - `PreToolUse`: 10분 넘은 `bash/*.json`을 지우고, `takeBefore` 결과를 쓴다(700/600, `writeJsonAtomic`). `trusted`는 `<home>/workspaces.json`의 `paths`(없거나 깨졌으면 `[]`).
  - 워커(`worker.mjs`): `workspaces()`가 목록을 새로 읽을 때마다 `<home>/workspaces.json`에 `{ v: 1, paths: [실제 경로…] }`를 `writeJsonAtomic`으로 쓴다. 켜질 때도 한 번 읽어 쓴다.
  - `PostToolUse`·`PostToolUseFailure`: 스냅숏을 읽고 지운다(없으면 `[]`). `changesAfter(snap, { trusted })`(Pre와 같은 `workspaces.json` 목록, **늘 배열** — 없으면 `[]`, 절대 undefined를 넘기지 않음) 결과 i번째마다 이벤트:
    `{ v: 1, agent: 'Claude Code', subagent: input.agent_type || null, session: { id: input.session_id || null, transcript: input.transcript_path || null }, tool: 'Write', cwd: input.cwd, file, edits: null, original: before, patch: null, snapshots: { [file]: after }, preview_url, ts: now() + i, bash: { id, command: command.slice(0, 1000), count, index: i }, orca: orcaIds(env) }`.
  - `preview_url`: 바뀐 파일 중 첫 화면 파일(`UI_FILE_RE`)이 있으면 `env.AGENT_LIVE_VIEW_PREVIEW_URL` 또는 `findDevServer(projectRoot(dirname(그 파일)))`. 그 명령의 이벤트 모두에 같은 값.
  - `main`: stdin JSON → `handle` → 무엇이든 `exit 0`, 출력 없음(`orca-edit-hook.js`와 같은 꼴).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
const bashInput = (event, cwd, command, id = 'toolu_1') =>
  ({ hook_event_name: event, tool_name: 'Bash', tool_use_id: id, session_id: 's1', cwd, tool_input: { command } });
test('Bash 훅: Pre → 명령 → Post면 바뀐 파일마다 Write 이벤트, 스냅숏은 지운다', async () => {
  // home + markAlive, 임시 git 레포(a.txt='a\n'), env { ...ORCA, ORCA_AGENT_SESSION_ID: 'S1' }
  // handle(Pre) → a.txt를 'b\n'로 → handle(PostToolUse) → 파일 1개
  // ev.tool 'Write', ev.original 'a\n', ev.snapshots[a] 'b\n',
  // ev.bash deepEqual { id: 'toolu_1', command, count: 1, index: 0 }, ev.orca deepEqual { session: 'S1', pane: null }
  // fs.readdirSync(path.join(home, 'bash')) deepEqual []
});
test('Bash 훅: PostToolUseFailure도 같은 처리', async () => {});
test('Bash 훅: Pre 없이 온 Post는 아무것도 쓰지 않는다', async () => {});            // Review Focus 4
test('Bash 훅: 워커 표시가 없거나 Orca가 아니면 Pre도 쓰지 않는다', async () => {});
test('Bash 훅: 10분 넘은 스냅숏은 다음 Pre가 지운다', async () => {});
test('Bash 훅: 파일 셋이면 ts가 index만큼 늘고 count는 3', async () => {});
test('Bash 훅 스크립트: 깨진 stdin이어도 출력 없이 exit 0', () => { /* run('orca-bash-hook.js', '{bad', ORCA) → status 0, stdout·stderr '' */ });
test('Bash 훅: workspaces.json에 없는 레포는 git을 부르지 않고, 명령에 직접 나온 파일만 본다', async () => {
  // workspaces.json 없음 → 레포의 a.txt를 `sed -i … a.txt`(이름이 나옴)로 고치면 잡히고, 이름이 안 나온 b.txt 수정은 안 잡힘
});
```
기존 `복사한 훅 폴더(installHookFiles)에서…` 테스트에 Bash 훅 Pre/Post 한 번을 더한다. `orca/worker.test.ts`에 "켜지면 workspaces.json에 워크스페이스 실제 경로를 쓴다"를 더한다.

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/hooks.test.js` → 새 테스트 FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 전체 테스트 PASS.

---

### Task 6: 훅 등록과 `outdated` 안내

**Files:**
- Modify: `orca-plugin/lib/orca-hooks.js` (`handlers`, `addOurs`, `stateOf`/`status`)
- Create: `orca-plugin/panel/banners.js` (player.js와 같은 UMD 꼴, `globalThis.AlvBanners`)
- Modify: `orca-plugin/panel/replay.html` (`banners.js`를 `replay.js` 앞에), `orca-plugin/panel/replay.js` (`renderBanners`가 `hookBanner`를 씀)
- Test: `orca-plugin/test/orca-hooks.test.js`, Create `orca-plugin/test/banners.test.js`

**Interfaces:**
- Produces:
  - `handlers(...)['Claude Code'].bash = { type: 'command', command: node, args: [<hooks>/orca-bash-hook.js], timeout: 10 }`. Codex에는 없다.
  - Claude Code 등록 결과: 기존 두 묶음 + `PreToolUse`·`PostToolUse`·`PostToolUseFailure`에 `{ matcher: 'Bash', hooks: [bash] }` 하나씩.
  - `status()`의 `state`: `'none' | 'current' | 'broken' | 'outdated' | 'unreadable'`. `outdated` = 우리 항목의 (이벤트, matcher, 스크립트 파일 이름) 묶음이 지금 등록할 묶음과 다름. 지금 묶음은 `addOurs({}, t, handlers(…)[agent])`로 만들어 비교한다. 순서: none → broken → outdated → current.
  - `hookBanner(states) → { text: string, button: string|null } | null`:
    - `[]` → 지금 replay.js의 "설정 폴더를 찾지 못했습니다…" 문구, 버튼 null
    - broken이 있으면 `'훅이 가리키는 Node.js를 찾을 수 없습니다.'`, `'다시 등록'`
    - none·unreadable이 있으면 `'에이전트 훅이 등록되지 않았습니다. 등록해야 수정이 여기에 보입니다.'`, `'등록'`
    - outdated가 있으면 `'Bash 수정도 보려면 훅을 다시 등록해 주세요'`, `'다시 등록'`
    - 모두 current면 null

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// orca-hooks.test.js
test('등록하면 Claude Code에 Bash 항목 셋(Pre·Post·PostFailure, matcher "Bash")이 생기고 Codex에는 없다', () => {});
test('status: 예전 등록(Bash 항목 없음)은 outdated, 다시 등록하면 current', () => {
  // settings.json에 PostToolUse(Edit|Write|MultiEdit)·UserPromptSubmit의 우리 항목만 써 두고(실제 node 경로) → 'outdated'
});
// banners.test.js
test('hookBanner: broken > none > outdated 순서, 모두 current면 null', () => {
  assert.deepEqual(hookBanner([{ state: 'outdated' }, { state: 'current' }]), { text: 'Bash 수정도 보려면 훅을 다시 등록해 주세요', button: '다시 등록' });
  assert.equal(hookBanner([{ state: 'broken' }, { state: 'outdated' }]).text, '훅이 가리키는 Node.js를 찾을 수 없습니다.');
  assert.equal(hookBanner([{ state: 'none' }, { state: 'outdated' }]).button, '등록');
  assert.equal(hookBanner([{ state: 'current' }]), null);
  assert.equal(hookBanner([]).button, null);
});
```
기존 테스트 `등록하면 Claude Code PostToolUse("Edit|Write|MultiEdit")와 UserPromptSubmit에 우리 항목이 하나씩 생긴다`와 `두 번 등록해도 우리 항목은 이벤트마다 하나다`는 "matcher마다 하나"로 고친다.

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/orca-hooks.test.js orca-plugin/test/banners.test.js` → FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 전체 테스트 PASS.

---

### Task 7: 묶음 재생(6개 이상은 결과만), 중복 건너뛰기, 패널

**Files:**
- Modify: `orca-plugin/lib/pipeline.js` (`playChange`)
- Modify: `orca-plugin/panel/player.js` (`takesFocus`, `batchNote`), `orca-plugin/panel/replay.js` (`play`, 상태 줄)
- Test: `orca-plugin/test/pipeline.test.js`, `orca-plugin/test/player.test.js`

**Interfaces:**
- Consumes: Task 5 이벤트의 `bash: { id, command, count, index }`.
- Produces:
  - pipeline 상수 `BASH_TYPING_MAX = 5`. 재생 계획에 `batch: { id, index, count } | null` — `ev.bash.count > 5`일 때만 값, 그때 `typing: false`.
  - `ev.bash`가 있고 `lastShown.get(raw.file) === raw.after`면 번호·기록·재생 없이 건너뛴다(로그만).
  - `takesFocus(play) → boolean` — `!(play.batch && play.batch.index > 0)`.
  - `batchNote(play) → string|null` — `play.batch && play.batch.index === 0`이면 `` `${play.label} · Bash 한 번에 파일 ${play.batch.count}개 → 결과만 보여 줌` ``.
  - replay.js `play()`: 재생하는 경로에서 `takesFocus(p)`일 때만 `activeKey = t.key`. `batchNote(p)`가 있으면 "입력 중…" 대신 그 글을 상태 줄에 띄우고 적어도 4초(`NOTE_HOLD_MS = 4000`) 둔다(그 사이 다른 재생이 상태 줄을 바꾸는 것은 괜찮음, 줄이 비었다고 바로 '대기 중'으로 돌리지 않음).

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `pipeline.test.js`에 도우미 `dropBash(home, { file, before, after, id = 'b1', count, index, ts })`(Task 5의 이벤트 꼴, 파일도 `after`로 씀).

```js
test('Bash 수정 5개 이하: 타이핑 재생, batch 없음', async () => { /* count 5 → typing true, batch null */ });
test('Bash 수정 6개 이상: typing false, batch {id, index, count}', async () => {
  // count 6, index 0..5 → 모두 typing false, plays[2].batch deepEqual { id: 'b1', index: 2, count: 6 }
});
test('Bash 이벤트의 후 내용이 마지막으로 보여 준 내용과 같으면 건너뛴다(동시 실행 중복)', async () => {
  // 같은 파일·같은 after로 id 'b1', 'b2' 두 번 → replay.play 하나
});
// player.test.js
test('takesFocus: 묶음은 첫 파일만, 묶음이 아니면 늘', () => {
  assert.equal(takesFocus({}), true);
  assert.equal(takesFocus({ batch: { id: 'b', index: 0, count: 9 } }), true);
  assert.equal(takesFocus({ batch: { id: 'b', index: 3, count: 9 } }), false);
});
test('batchNote: 묶음의 첫 파일에만 문구', () => {
  assert.equal(batchNote({ label: 'Claude Code', batch: { id: 'b', index: 0, count: 12 } }), 'Claude Code · Bash 한 번에 파일 12개 → 결과만 보여 줌');
  assert.equal(batchNote({ label: 'Claude Code', batch: { id: 'b', index: 1, count: 12 } }), null);
  assert.equal(batchNote({ label: 'Claude Code' }), null);
});
```

- [ ] **Step 2: 실패 확인** — `node --test orca-plugin/test/pipeline.test.js orca-plugin/test/player.test.js` → FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 전체 테스트 PASS.

---

### Task 8: 속도 재기, 문서, 실제 Orca 확인

**Files:**
- Create: `orca-plugin/scripts/time-bash-hook.js` — `node orca-plugin/scripts/time-bash-hook.js [repo] [n=10]`: 그 레포를 cwd로 `true` 명령의 Pre+Post 훅을 프로세스로 n번 돌려(가짜 Orca 환경, 임시 홈 + `markAlive`) 중앙값 ms를 찍는다.
- Modify: `docs/08-orca-plugin.md`, `HANDOFF.md`, 스펙의 상태 줄(`상태: 구현됨`)

- [ ] **Step 1: 속도** — `node orca-plugin/scripts/time-bash-hook.js .` → 중앙값 ≤ 300ms. 넘으면 무엇이 느린지(git 호출 수, Node 시작) 재서 고친 뒤 다시 잰다.
- [ ] **Step 2: 문서** — `08-orca-plugin.md`: 카드 연결 순서(Orca 카드 → cwd → 파일), Bash 수정(5개/6개 규칙, git 명령 제외, 다시 등록 배너), 한계(명령 시간 안의 다른 저장도 섞임, git 명령과 섞인 명령은 그 레포가 빠짐, 동시 실행 Bash는 한쪽에만, Codex 셸·NotebookEdit·`run_in_background`는 아직). HANDOFF: Windows Bash 훅 손 확인, Codex 셸 수정, 터미널 `ORCA_PANE_KEY` 확인 결과.
- [ ] **Step 3: 전체 확인** — `node --test "orca-plugin/test/*.test.js"`, `node --test "agent-live-view/test/*.test.js"`, `node orca-plugin/scripts/sync-shared.js --check`, `orca plugin test orca-plugin` 모두 PASS.
- [ ] **Step 4: 실제 Orca(macOS)** — *구현 서브에이전트는 하지 않는다.* 지금 쓰는 플러그인을 바꾸는 일이라 컨트롤러가 마지막 검토 뒤 사용자 동의를 받고 한다. 플러그인이 다시 뜬 뒤:
  1. 패널에 "Bash 수정도 보려면…" 배너가 뜨고 [다시 등록]을 누르면 사라진다.
  2. 새 Claude 채팅(카드 A)에서 B 레포 파일을 `sed -i`로 고치게 한다 → A의 사이드 창에 타이핑 재생, B 카드에는 안 뜸.
  3. 같은 채팅에서 파일 6개 이상을 한 명령으로 고치게 한다 → 결과만, 첫 파일 탭이 앞, 상태 줄 문구.
  4. `git stash && git stash pop`, `git switch -c tmp && git switch -` → 아무것도 안 뜸.
  5. Orca 터미널에서 `claude`를 띄워 `ORCA_PANE_KEY`가 `orca agent list`의 `paneKey`와 같은지 보고, 그 에이전트의 수정이 그 카드에 붙는지 본다. 결과를 HANDOFF에 적는다.
  6. 임시 레포에서 파일 200개를 한 명령으로 고치게 한다(포매터 전체 실행 흉내) → 패널이 멈추지 않고 탭이 다 생기는지 본다. 버티지 못하면 상한과 "파일 N개 중 M개만 보여 줌" 안내를 더하는 일을 사용자에게 먼저 알린다(스펙 6장).
