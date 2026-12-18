# Handoff

앱 컨셉·동작·구조·설정·결정 기록은 [docs/](docs/README.md)에 있다. 이 파일은 다음에 할 일만 적는다.

다음에 이어서 할 일. 위에서부터 중요한 순서.

## 0. Orca 플러그인 (orca-plugin/, 2026-12-16 첫 버전)

설명은 [docs/08-orca-plugin.md](docs/08-orca-plugin.md), 설계는 [docs/superpowers/specs/2026-12-16-orca-plugin-design.md](docs/superpowers/specs/2026-12-16-orca-plugin-design.md)에 있다.

- **눈으로 확인할 것:** 브라우저 칸(오른쪽 분할)과 패널이 열릴 때 키보드 초점이 채팅·터미널에 남는지. 아직 확인 못 함.
- **보안 (해결, 2026-12-16):** 공유 중계 서버(`agent-live-view/lib/proxy.js`)가 이제 자기 주소(`127.0.0.1`·`localhost:<포트>`)로 온 요청만 받는다. 다른 `Host`(DNS 리바인딩)나 다른 사이트의 `Origin`은 403이다. VS Code와 Orca 모두 적용됐다.
  - 그래서 다른 사이트가 화면 저장(`snapshot`)으로 HTML을 심는 길도 막혔다.
  - 전·후 화면을 Orca에서 다시 켤 때는 남은 대비를 더한다: 중계 서버마다 비밀 값, 저장 화면 CSP.
- **보안 (해결, 2026-12-16):** 개발 서버 경로가 `//`로 시작하면 브라우저가 다른 호스트를 열던 문제. VS Code는 `lib/proxy.js`의 `relayUrl`로, Orca는 `orca-plugin/lib/browser.js`에서 경로·쿼리만 중계 주소에 바꿔 끼운다.
- **기록 화면 (Orca 다음 버전):** 목록·다시 보기·전·후 화면·대화 이어 가기(`agent.resume`). 전·후 화면은 위 보안 문제를 고친 뒤에 켠다.
- **배포:** 지금은 폴더 설치만 된다. Git·카탈로그로 내려면 정할 것이 있다.
  - 태그 이름: `v*` 태그는 VS Code 릴리스가 쓰고 있다.
  - 하위 폴더 설치가 되는지 확인해야 한다.
  - 라이선스: 지금 `UNLICENSED`.
- **Codex:** Orca에서 Codex 훅·`apply_patch`가 오는지 확인 못 함.
- **Windows (2026-12-16, Windows 11 ARM64 가상 머신, Orca 1.4.308):**
  - 해결: Orca를 설치해도 `PATH`에 `orca`가 없어 웹 화면이 안 열리던 문제. 이제 `findOrca`가 워커를 돌리는 `Orca.exe` 옆의 `resources\bin\orca.exe`를 찾는다.
  - 데모 이벤트로 패널 재생·꺼내기, 2열 브라우저, 번호를 확인했다. 두 테스트 묶음도 ARM64에서 통과했다.
  - 아직: 훅 등록과 실제 에이전트(채팅·터미널)의 수정. `findNode`는 워커의 `PATH`와 `Program Files\nodejs`만 본다.
- **Bash 수정·카드 연결 (2026-12-18, 스펙 `2026-12-17-orca-card-and-bash-edits-design.md`):**
  - Windows: Bash 훅은 손으로 확인하지 못했다(CI만).
  - Codex 셸 명령 수정: 2026-12-18 Bash 훅을 Codex에도 등록(`^Bash$`, Pre·Post). Codex 0.171.0 터미널에서 `apply_patch`·셸·`cd 다른 폴더 && …` 모두 Codex 카드에 붙는 것을 확인(`--dangerously-bypass-hook-trust`로). 실제 사용은 Codex `/hooks` 신뢰가 필요하다. Codex 채팅(Orca 채팅 화면)은 신뢰 뒤에 확인해야 한다.
  - 터미널의 `ORCA_PANE_KEY`가 `orca agent list`의 `paneKey`와 같다: 2026-12-18 확인(터미널 Claude가 카드 밖 폴더에서 고쳐도 그 터미널의 카드에 붙음).
  - 카드 밖 레포·폴더: git 없이 크기·시각을 훑는다(`lib/bash-walk.js`). 실제 Orca에서 스크립트 수정·`cp`/`mv`·heredoc 확인.
  - 남은 것: `run_in_background`, `NotebookEdit`, 한 카드의 에이전트 둘이 같은 폴더를 고칠 때 새 요청이 서로의 탭·번호를 비우는 문제(새 요청 기준이 세션이 아니라 폴더).
  - 속도(`node orca-plugin/scripts/time-bash-hook.js`, macOS `/usr/bin/git`, 부하 약 23(8코어)): 이 저장소 중앙값 357ms, 파일 100개 레포 415ms(목표 300ms). Node 시작이 한 번에 약 50ms(Pre+Post 100ms), Pre가 약 200ms, Post가 약 130ms. 부하가 높을 때 잰 값이라 한가할 때 다시 재야 한다.
- **VS Code 배치 (2026-12-16 바꿈):** 코드 재생은 1열에 탭으로 쌓이고, 브라우저는 그 오른쪽 열(2열)에 새 탭으로 연 뒤 다시 쓴다(전에는 에이전트 칸 아래).
  - Windows VS Code 1.151에서만 눈으로 확인했다. Mac VS Code에서도 확인해야 한다.
  - 사용자가 이미 2열을 쓰고 있으면 브라우저는 그 칸에 탭으로 들어간다.

## 1. README 꾸미기

지금 README는 글만 있다. 첫 화면에서 "무엇을 하는 도구인지"가 한눈에 보이게 다듬는다.

- **데모 GIF (가장 중요):** README 맨 위, 한 줄 소개 바로 아래에 3~5초짜리 GIF.
  - 담을 장면: 에이전트 칸에서 글자가 한 자씩 입력되며 `Claude Code` 이름표 커서가 움직임 → 바뀐 줄 초록 강조 → 내장 브라우저에 ① ② 번호 네모와 "Changed this time" 목록.
  - **개인 정보가 없는 예제 페이지로 찍는다.** resume 화면은 이메일·전화번호가 보여서 쓰지 않는다. 작은 예제(예: 할 일 앱)를 `docs/demo/`에 만들어 쓴다.
  - 녹화하는 동안 VS Code 창이 현재 데스크톱에 있어야 한다.
  - 파일은 `docs/demo.gif`. 너무 크면 GitHub에서 느리므로 수 MB 이하로 줄인다.
- **화면 캡처 2~3장:** 에이전트 칸(이름표 커서), 브라우저 번호 네모, 번호로 말하기 예시.
- **글 다듬기:**
  - 제목마다 붙은 이모지(⌨️ 🏷️ 🟩 …)와 `✦` 기호를 빼거나 줄인다. 흔한 AI README처럼 보인다.
  - 기능 6개를 짧은 한 줄씩으로 줄이고, 자세한 내용은 접는 칸(`<details>`)으로 보낸다.
  - 첫 화면은 제목, 한 줄 소개, GIF, 설치 세 줄만.
- 아스키 화면 구성 그림은 GIF와 캡처가 생기면 지운다.

## 2. 배포

- **VS Code Marketplace에 올리기 (해야 함):** 다른 PC에서 확장 화면 검색으로 설치하고 자동 업데이트를 받으려면 필요하다.
  - 사람이 직접 할 일 (계정·토큰은 에이전트가 대신 만들거나 입력하지 않는다):
    1. 배포자 만들기: https://marketplace.visualstudio.com/manage 에 Microsoft 계정으로 로그인 → Create publisher → ID `altair`. 이미 쓰이는 ID면 다른 ID로 만들고 `package.json`의 `publisher`를 바꾼다.
    2. 토큰 발급: https://dev.azure.com 에서 조직을 만든 뒤 사용자 설정 → Personal access tokens → New Token. Organization은 **All accessible organizations**, Scopes는 **Marketplace → Manage**.
    3. 로그인: `npx --yes @vscode/vsce login altair`를 실행하고 토큰을 직접 붙여 넣는다.
  - 그다음 에이전트가 할 일:
    1. 패키지 확인: README 포함(아래 "릴리스 만들 때" 방법), 아이콘, 저장소 주소, 버전.
    2. 올리기 전에 사용자에게 한 번 더 묻고 `vsce publish`. 버전을 올릴 때는 `vsce publish patch`처럼 쓴다.
    3. 올라간 뒤 다른 PC에서 `Agent Live View`로 검색되는지 확인한다.
  - 2026-12-14 확인: Marketplace에서 배포자 ID `altair`로 공개된 확장은 없었다(비어 있을 가능성이 높지만 확정은 아님).
  - 같은 표시 이름 "Agent Live View"(x2Network)가 이미 있다. 공식 문서에서 표시 이름이 겹치면 안 된다는 내용은 못 찾았다. 확장은 `altair.agent-live-view`로 구분되니 올라갈 가능성이 높지만 가설이다. 거절되면 표시 이름을 바꾼다.
  - 다른 PC에서는 확장을 설치하고 "훅 등록"만 누르면 된다.
- **릴리스 만들 때:** `vsce`는 확장 폴더 안의 README만 읽는다. 루트 README를 `agent-live-view/README.md`로 잠깐 복사해 패키징하고 바로 지운다(그 경로는 `.gitignore`에 있음). 이미지·링크 경로는 `--baseImagesUrl`·`--baseContentUrl`로 GitHub 주소를 붙인다.

## 3. 기능

- **Windows 실제 확인:** 훅·등록·경로는 JS로 바뀌었고 GitHub Actions가 Windows에서 테스트를 돌린다. Windows PC의 VS Code에서 재생·브라우저·개발 서버 찾기(PowerShell)를 직접 확인해야 한다.
- **Codex 실제 확인:** 훅은 등록돼 있지만 Codex에서 실제로 돌려 보지 못했다. 처음 한 번 `/hooks`에서 신뢰해야 한다.
- **번호 줄 번호가 밀림:** 같은 요청 안에서 뒤에 고친 내용 때문에 앞 번호의 줄 번호가 밀릴 수 있다(가설, 확인 안 함).
