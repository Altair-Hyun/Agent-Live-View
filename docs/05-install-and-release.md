# 설치와 배포

## 필요한 것

macOS 또는 Windows · VS Code 1.90 이상(내장 브라우저가 있는 판) · [Node.js](https://nodejs.org/) · VS Code **안에서** 도는 Claude Code(2.1.139 이상) 또는 Codex

## 설치

1. [최신 릴리스](https://github.com/Altair-Hyun/Agent-Live-View/releases/latest)의 `agent-live-view-*.vsix`를 받아 확장 화면 `···` → Install from VSIX…(또는 `code --install-extension agent-live-view-X.Y.Z.vsix`).
2. 처음 켜지면 "훅을 등록할까요?" 알림에서 **등록**. 놓쳤으면 명령 팔레트에서 `Agent Live View: 훅 등록 (Claude Code·Codex)`.
3. **Codex만:** 새 훅을 처음 한 번 `/hooks`에서 신뢰합니다(Codex 보안 절차라 확장이 대신할 수 없음).
4. 에이전트 세션을 새로 시작합니다.

등록이 무엇을 바꾸는지는 [03-architecture.md](03-architecture.md#훅-등록-libhooks-setupjs)에 있습니다.

> `code` 명령이 PATH에 없으면 macOS에서는 `"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"`를 씁니다.

### 개발용 설치(이 저장소를 바로 쓰기)

확장 폴더를 링크로 연결하면 코드를 고친 뒤 Reload Window만 하면 됩니다.

```bash
git clone https://github.com/Altair-Hyun/Agent-Live-View.git ~/Lab/Agent-Live-View
ln -s ~/Lab/Agent-Live-View/agent-live-view ~/.vscode/extensions/altair.agent-live-view-dev
```

- 확장이 켜질 때마다 훅 파일을 `~/.claude/agent-live-view/hooks/`로 복사하므로, 저장소의 훅을 고친 뒤에도 Reload Window를 하면 훅이 새것이 됩니다.
- VS Code는 버전을 폴더 이름이 아니라 `package.json`에서 읽습니다. 링크로 설치하면 확장 상세 화면에 "No README available"이 뜨는데, README가 그 폴더에 없어서이고 정상입니다.

## 테스트

```bash
cd ~/Lab/Agent-Live-View
node --test "agent-live-view/test/*.test.js"   # 재생·번호·중계·수정 훅·훅 등록·제거·기록 73개
```

- 따옴표로 감싼 패턴을 Node가 직접 풀므로 macOS·Windows 모두 같은 명령입니다.
- 푸시할 때마다 GitHub Actions(`.github/workflows/test.yml`)가 macOS·Windows·Linux에서 같은 테스트를 돌립니다.

### 손으로 확인하는 법

1. 개발 서버가 켜진 프로젝트를 VS Code로 엽니다.
2. 실제 파일을 고친 뒤, Claude Code와 같은 형식의 수정 알림을 `TERM_PROGRAM=vscode`로 수정 훅에 넣습니다:
   ```bash
   jq -n --arg cwd "$R" --arg f "$R/src/App.jsx" --arg o "옛 글자" --arg n "새 글자" \
     '{session_id:"demo",hook_event_name:"PostToolUse",cwd:$cwd,tool_name:"Edit",tool_input:{file_path:$f,old_string:$o,new_string:$n}}' \
     | TERM_PROGRAM=vscode node ~/.claude/agent-live-view/hooks/edit-hook.js
   ```
3. 새 요청 흉내: `echo '{"cwd":"'$R'","prompt":"#1 크게"}' | node ~/.claude/agent-live-view/hooks/prompt-hook.js`
4. 확장 로그: VS Code 출력 창의 "Agent Live View", 또는 `~/Library/Application Support/Code/logs/<날짜>/window*/exthost/output_logging_*/1-Agent Live View.log`.
5. 끝나면 시험으로 고친 파일을 `git checkout --`으로 되돌립니다.

## 릴리스 만드는 순서

1. `agent-live-view/package.json`의 `version`과 README 설치 예시의 파일 이름을 올립니다.
2. 테스트를 돌립니다(푸시 뒤 GitHub Actions 3개 OS도 확인).
3. 루트 README를 확장 폴더로 잠깐 복사해 패키징하고 바로 지웁니다(`vsce`는 확장 폴더의 README만 읽음, 그 경로는 `.gitignore`에 있음):
   ```bash
   cd ~/Lab/Agent-Live-View
   cp README.md agent-live-view/README.md
   (cd agent-live-view && npx --yes @vscode/vsce package --no-dependencies \
     --baseContentUrl https://github.com/Altair-Hyun/Agent-Live-View/blob/main \
     --baseImagesUrl https://raw.githubusercontent.com/Altair-Hyun/Agent-Live-View/main \
     -o /tmp/agent-live-view-X.Y.Z.vsix)
   rm agent-live-view/README.md
   ```
4. `.vsix`를 풀어 버전·새 코드 포함 여부·개인정보가 없는지 확인합니다.
5. 커밋 "Release X.Y.Z" → 푸시 → `gh release create vX.Y.Z <vsix> --title vX.Y.Z --notes-file <노트>`.
6. 받은 `.vsix`를 별도 폴더에 설치해 봅니다: `code --extensions-dir <임시폴더> --install-extension <vsix>`.

## 저장소 규칙

- `main`은 보호됨: 강제 푸시·삭제 불가, 관리자에게도 적용.
- 공개 저장소이므로 개인정보(이메일·전화번호 등)가 보이는 화면이나 파일을 올리지 않습니다.

## 지우기

확장만 제거하면 됩니다. VS Code가 확장을 실제로 지울 때 `uninstall.js`를 실행해, 우리 훅 항목과 기록 찾기 스킬만 빼고(원본은 `.bak`) `~/.claude/agent-live-view`를 지웁니다. **요청 기록도 함께 지워집니다.**

- **언제 도는가:** 공식 문서는 "제거 후 VS Code를 다시 시작할 때"라고 합니다. 임시 프로필로 시험해 보니(명령줄로 제거) 첫 재시작에서 "지울 것"으로 표시되고, **두 번째 재시작에서 스크립트가 돌고 폴더가 지워졌습니다.** 스크립트는 0.14초 걸렸습니다(VS Code 제한은 5초).
- **그 사이:** 훅 등록은 남아 있지만, 확장이 켜져 있지 않으니 수정 훅이 아무것도 쓰지 않습니다(`alive/` 표시).
- **두 편집기에 깔았다면**(VS Code와 Cursor 등): 한쪽에서 지우면 등록이 같이 빠집니다. 남은 쪽에서 `훅 등록`을 다시 실행합니다.
- 직접 빼고 싶으면 명령 팔레트의 `Agent Live View: 훅 해제`.
