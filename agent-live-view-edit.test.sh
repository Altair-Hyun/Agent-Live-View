#!/bin/bash
# agent-live-view-edit.sh 테스트. 전달 폴더(inbox)에 남긴 이벤트 파일을 jq로 확인한다.
# 실행: bash ~/.claude/hooks/agent-live-view-edit.test.sh
set -u
HOOK="$(cd "$(dirname "$0")" && pwd)/agent-live-view-edit.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
INBOX="$T/inbox"

P="$T/proj"
mkdir -p "$P/src" "$P/docs"
printf 'line one\nconst title = "Hello";\nline three\n' > "$P/src/App.tsx"
printf 'a\nb\nnew text here\n' > "$P/src/new.ts"
printf '# doc\nhello\n' > "$P/docs/notes.md"

pass=0; fail=0
ok()  { pass=$((pass+1)); echo "ok   - $1"; }
bad() { fail=$((fail+1)); echo "FAIL - $1"; echo "       $2"; }

# $1=설명 $2=입력 JSON, 나머지=env. 이벤트 파일 수를 EVENTS, 마지막 이벤트 JSON을 EV에 둔다.
fire() {
  local json="$2"; shift 2
  rm -rf "$INBOX"
  printf '%s' "$json" | env -i PATH="$PATH" HOME="$HOME" AGENT_LIVE_VIEW_INBOX="$INBOX" "$@" bash "$HOOK"
  CODE=$?
  EVENTS=$(ls "$INBOX" 2>/dev/null | grep -c '\.json$')
  EV=$(cat "$INBOX"/*.json 2>/dev/null | tail -1)
}
# $1=설명 $2=jq 조건(마지막 이벤트에 대해 true여야 함)
expect() {
  if [ "$CODE" -eq 0 ] && [ "$EVENTS" -eq 1 ] && printf '%s' "$EV" | jq -e "$2" >/dev/null 2>&1; then ok "$1"
  else bad "$1" "exit=$CODE events=$EVENTS ev=$(printf '%s' "$EV" | cut -c1-300)"; fi
}
expect_none() {
  if [ "$CODE" -eq 0 ] && [ "$EVENTS" -eq 0 ]; then ok "$1"; else bad "$1" "exit=$CODE events=$EVENTS"; fi
}

EDIT="{\"cwd\":\"$P\",\"tool_name\":\"Edit\",\"tool_input\":{\"file_path\":\"$P/src/App.tsx\",\"old_string\":\"const title = \\\"Hi\\\";\",\"new_string\":\"const title = \\\"Hello\\\";\"}}"

fire "" "$EDIT" TERM_PROGRAM=vscode
expect "Claude Edit: 에이전트·파일·변경 전후·현재 내용을 남긴다" \
  ".v == 1 and .agent == \"Claude Code\" and .tool == \"Edit\" and .file == \"$P/src/App.tsx\"
   and .edits == [{\"old\":\"const title = \\\"Hi\\\";\",\"new\":\"const title = \\\"Hello\\\";\"}]
   and (.snapshots[\"$P/src/App.tsx\"] | contains(\"Hello\")) and .preview_url == null"

fire "" "{\"cwd\":\"$P\",\"tool_name\":\"MultiEdit\",\"tool_input\":{\"file_path\":\"$P/src/App.tsx\",\"edits\":[{\"old_string\":\"one\",\"new_string\":\"ONE\"},{\"old_string\":\"three\",\"new_string\":\"THREE\"}]}}" TERM_PROGRAM=vscode
expect "Claude MultiEdit: 변경 목록을 순서대로 남긴다" '.edits | map(.new) == ["ONE","THREE"]'

fire "" "{\"cwd\":\"$P\",\"tool_name\":\"Write\",\"tool_input\":{\"file_path\":\"$P/src/new.ts\",\"content\":\"a\"},\"tool_response\":{\"originalFile\":\"old body\\n\"}}" TERM_PROGRAM=vscode
expect "Claude Write: 원본이 오면 함께 남긴다" '.tool == "Write" and .original == "old body\n"'

fire "" "$(printf '%s' "$EDIT" | jq -c '. + {agent_type: "Explore"}')" TERM_PROGRAM=vscode
expect "하위 에이전트 이름이 오면 함께 남긴다" '.subagent == "Explore"'

fire "" "$EDIT" CLAUDE_CODE_ENTRYPOINT=claude-vscode
expect "Claude Code VS Code 확장(사이드바)에서도 동작" '.agent == "Claude Code"'

fire "" "$EDIT"
expect_none "편집기 밖(데스크톱 앱 등)에서는 아무것도 남기지 않는다"

PATCH='*** Begin Patch\n*** Add File: src/new.ts\n+a\n*** Delete File: src/old.ts\n*** Update File: src/App.tsx\n@@\n-const title = \"Hi\";\n+const title = \"Hello\";\n*** End Patch'
fire "" "{\"cwd\":\"$P\",\"turn_id\":\"t1\",\"tool_name\":\"apply_patch\",\"tool_input\":{\"command\":\"$PATCH\"}}" TERM_PROGRAM=vscode
expect "Codex apply_patch: 패치와 고친 파일들의 현재 내용을 남긴다(삭제 파일 제외)" \
  ".agent == \"Codex\" and .tool == \"apply_patch\" and (.patch | contains(\"*** Update File: src/App.tsx\"))
   and (.snapshots | keys == [\"$P/src/App.tsx\", \"$P/src/new.ts\"])"

fire "" "{\"cwd\":\"$P\",\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"ls\"}}" TERM_PROGRAM=vscode
expect_none "Edit이 아닌 도구(Bash 등)는 무시한다"

fire "" "{\"cwd\":\"$P\",\"tool_name\":\"Edit\",\"tool_input\":{\"file_path\":\"$P/nope.ts\",\"new_string\":\"x\"}}" TERM_PROGRAM=vscode
expect_none "존재하지 않는 파일은 무시한다"

fire "" "not json" TERM_PROGRAM=vscode
expect_none "깨진 입력이어도 실패하지 않는다"

fire "" "$EDIT" TERM_PROGRAM=vscode AGENT_LIVE_VIEW_PREVIEW_URL=http://127.0.0.1:5199/
expect "화면 파일(.tsx) + 미리보기 주소 지정: 주소를 함께 남긴다" '.preview_url == "http://127.0.0.1:5199/"'

fire "" "{\"cwd\":\"$P\",\"tool_name\":\"Edit\",\"tool_input\":{\"file_path\":\"$P/docs/notes.md\",\"old_string\":\"hi\",\"new_string\":\"hello\"}}" TERM_PROGRAM=vscode AGENT_LIVE_VIEW_PREVIEW_URL=http://127.0.0.1:5199/
expect "화면 파일이 아니면(.md) 미리보기 주소는 남기지 않는다" '.preview_url == null'

PORT=$((52000 + RANDOM % 1000))
(cd "$P" && exec python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1) &
SRV=$!
for _ in $(seq 1 40); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 0.1; done
fire "" "$EDIT" TERM_PROGRAM=vscode
expect "켜진 개발 서버(프로젝트 폴더에서 실행된 서버)를 찾아 주소를 남긴다" ".preview_url == \"http://127.0.0.1:$PORT/\""
kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null

fire "" "$EDIT" TERM_PROGRAM=vscode
perm=$(stat -f '%Lp' "$INBOX" 2>/dev/null)
if [ "$perm" = "700" ] && ! ls -a "$INBOX" | grep -q '^\.tmp'; then ok "전달 폴더는 본인만 읽을 수 있고, 쓰다 만 파일이 남지 않는다"
else bad "전달 폴더 권한·임시 파일" "perm=$perm files=$(ls -a "$INBOX" | tr '\n' ' ')"; fi

echo "통과 $pass / 실패 $fail"
[ "$fail" -eq 0 ]
