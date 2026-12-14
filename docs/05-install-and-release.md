# 설치와 배포

## 필요한 것

macOS · VS Code 1.90 이상(내장 브라우저가 있는 판) · Node.js · `jq` `git` `curl` `lsof` · VS Code **안에서** 도는 Claude Code 또는 Codex

## 설치

### 1. 받기와 훅 연결

```bash
git clone https://github.com/Altair-Hyun/Agent-Live-View.git ~/Lab/Agent-Live-View
mkdir -p ~/.claude/hooks
ln -s ~/Lab/Agent-Live-View/agent-live-view-edit.sh ~/.claude/hooks/agent-live-view-edit.sh
ln -s ~/Lab/Agent-Live-View/agent-live-view        ~/.claude/hooks/agent-live-view
```

복사 대신 링크를 걸어 `git pull` 한 번으로 훅이 최신이 되게 합니다.

### 2. 확장 설치

- **일반 설치:** [최신 릴리스](https://github.com/Altair-Hyun/Agent-Live-View/releases/latest)의 `agent-live-view-*.vsix`를 받아 확장 화면 `···` → Install from VSIX…, 또는 `code --install-extension agent-live-view-X.Y.Z.vsix`.
- **개발용(지금 개발 PC 방식):** 확장 폴더를 링크로 연결합니다. 코드를 고치면 Reload Window만 하면 됩니다.
  ```bash
  ln -s ~/Lab/Agent-Live-View/agent-live-view ~/.vscode/extensions/altair.agent-live-view-dev
  ```
  VS Code는 버전을 폴더 이름이 아니라 `package.json`에서 읽습니다. 링크로 설치하면 확장 상세 화면에 "No README available"이 뜨는데, README가 그 폴더에 없어서이고 정상입니다.

> `code` 명령이 PATH에 없으면 `"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"`를 씁니다.

### 3. 훅 등록

- **Claude Code** `~/.claude/settings.json`: `PostToolUse`(matcher `Edit|Write|MultiEdit`)에 `bash "$HOME/.claude/hooks/agent-live-view-edit.sh"`, `UserPromptSubmit`에 `prompt-hook.js` 실행. 정확한 JSON은 [README](../README.md#3--register-the-hooks)에 있습니다.
- **Codex** `~/.codex/hooks.json`: matcher `^apply_patch$`. 처음 한 번 Codex에서 `/hooks`로 신뢰해야 합니다.
- 같은 이벤트에 다른 훅이 있으면 배열에 항목을 하나 더 넣습니다.

## 테스트

```bash
cd ~/Lab/Agent-Live-View
node --test agent-live-view/test/*.test.js   # 확장: 재생·번호·중계 35개
bash agent-live-view-edit.test.sh            # 수정 훅 14개
```

`node --test agent-live-view/test/`처럼 폴더를 넘기면 가짜 실패 1개가 나오므로 파일 패턴으로 넘깁니다.

### 손으로 확인하는 법

1. 개발 서버가 켜진 프로젝트를 VS Code로 엽니다.
2. 실제 파일을 고친 뒤, Claude Code와 같은 형식의 수정 알림을 `TERM_PROGRAM=vscode`로 수정 훅에 넣습니다:
   ```bash
   jq -n --arg cwd "$R" --arg f "$R/src/App.jsx" --arg o "옛 글자" --arg n "새 글자" \
     '{session_id:"demo",hook_event_name:"PostToolUse",cwd:$cwd,tool_name:"Edit",tool_input:{file_path:$f,old_string:$o,new_string:$n}}' \
     | TERM_PROGRAM=vscode bash ~/.claude/hooks/agent-live-view-edit.sh
   ```
3. 새 요청 흉내: `echo '{"cwd":"'$R'","prompt":"#1 크게"}' | node ~/.claude/hooks/agent-live-view/prompt-hook.js`
4. 확장 로그: VS Code 출력 창의 "Agent Live View", 또는 `~/Library/Application Support/Code/logs/<날짜>/window*/exthost/output_logging_*/1-Agent Live View.log`.
5. 끝나면 시험으로 고친 파일을 `git checkout --`으로 되돌립니다.

## 릴리스 만드는 순서

1. `agent-live-view/package.json`의 `version`과 README 설치 예시의 파일 이름을 올립니다.
2. 테스트 두 개를 돌립니다.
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

```bash
code --uninstall-extension altair.agent-live-view
rm -rf ~/.claude/hooks/agent-live-view ~/.claude/hooks/agent-live-view-edit.sh ~/.claude/agent-live-view
```

그다음 `~/.claude/settings.json`, `~/.codex/hooks.json`에서 훅 항목을 지웁니다.
