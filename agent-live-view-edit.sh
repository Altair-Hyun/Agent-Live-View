#!/bin/bash
# agent-live-view-edit.sh
# Claude Code / Codex가 파일을 고친 직후(PostToolUse 훅), "누가·어느 파일을·무엇으로 바꿨는지"와
# (화면 파일이면) 켜진 개발 서버 주소를 전달 폴더에 남긴다.
# VS Code의 Agent Live View 확장(~/.claude/hooks/agent-live-view)이 이를 읽어
# 에이전트 칸에 타이핑 재생 + 이름 커서 + 바뀐 줄 강조를 보여 주고, 내장 브라우저를 띄운다.
#
# 등록 위치: ~/.claude/settings.json, ~/.codex/hooks.json (PostToolUse)
# 테스트:   bash ~/.claude/hooks/agent-live-view-edit.test.sh
# 끄기:     AGENT_LIVE_VIEW_DISABLE=1, 또는 두 설정 파일에서 이 훅 항목을 지운다.
#
# 전달 파일에는 수정 내용(코드 일부)이 들어간다. 확장이 읽는 즉시 지우고,
# 남은 파일은 1분 뒤 확장이 정리한다. 폴더는 본인만 읽을 수 있다(700).
#
# 무엇을 하든 exit 0, 출력 없음: 에이전트 작업을 절대 막지 않는다.

[ -n "${AGENT_LIVE_VIEW_DISABLE-}" ] && exit 0

# 1) VS Code·Cursor 안에서 실행된 에이전트일 때만 동작한다.
in_editor() {
  [ "${TERM_PROGRAM-}" = "vscode" ] && return 0                     # 편집기 통합 터미널
  [ "${CLAUDE_CODE_ENTRYPOINT-}" = "claude-vscode" ] && return 0    # Claude Code 확장(사이드바)
  [ -n "${VSCODE_IPC_HOOK_CLI-}" ] && return 0                      # 편집기가 띄운 프로세스
  return 1
}
in_editor || exit 0

command -v jq >/dev/null 2>&1 || exit 0
input=$(cat)
printf '%s' "$input" | jq -e . >/dev/null 2>&1 || exit 0

cwd=$(printf '%s' "$input" | jq -r '.cwd // empty')
tool=$(printf '%s' "$input" | jq -r '.tool_name // empty')

# 2) 고친 파일 목록(삭제 파일 제외)
files() {
  case "$tool" in
    Edit|MultiEdit|Write) printf '%s' "$input" | jq -r '.tool_input.file_path // empty' ;;
    apply_patch)
      printf '%s' "$input" | jq -r '.tool_input.command // .tool_input.input // empty' | awk '
        /^\*\*\* (Update|Add) File: / { if (p != "") print p; sub(/^\*\*\* (Update|Add) File: /, ""); p = $0; next }
        /^\*\*\* Move to: /           { sub(/^\*\*\* Move to: /, ""); p = $0; next }
        /^\*\*\* /                    { if (p != "") print p; p = ""; next }
        END { if (p != "") print p }' ;;
  esac
}

# 3) 화면 파일이면 그 프로젝트에서 켜진 개발 서버 주소를 찾는다.
#    AGENT_LIVE_VIEW_PREVIEW_URL이 있으면 그 주소를 쓴다.
#    없으면: 프로젝트 폴더 안에서 실행된 프로세스가 열어 둔 TCP 포트 중 HTML을 돌려주는 첫 주소.
UI_FILE_RE='\.(jsx|tsx|js|ts|mjs|cjs|vue|svelte|astro|css|scss|sass|less|html|htm|mdx)$'

preview_url() { # $1 = 고친 파일
  if [ -n "${AGENT_LIVE_VIEW_PREVIEW_URL-}" ]; then echo "$AGENT_LIVE_VIEW_PREVIEW_URL"; return; fi
  local root
  root=$(git -C "$(dirname "$1")" rev-parse --show-toplevel 2>/dev/null) || root="$cwd"
  root=$(cd "$root" 2>/dev/null && pwd -P) || return
  local lsof; lsof=$(command -v lsof || echo /usr/sbin/lsof)
  "$lsof" -nP -iTCP -sTCP:LISTEN -Fpn 2>/dev/null |
    awk '/^p/ { pid = substr($0, 2) } /^n/ { print pid, substr($0, 2) }' | sort -u |
    while read -r pid addr; do
      local pcwd host port="${addr##*:}"
      pcwd=$("$lsof" -a -p "$pid" -d cwd -Fn 2>/dev/null | awk '/^n/ { print substr($0, 2); exit }')
      case "$pcwd/" in "$root"/*) ;; *) continue ;; esac
      case "$addr" in 127.0.0.1:*) host=127.0.0.1 ;; *) host=localhost ;; esac
      case "$(curl -s -m 1 -o /dev/null -w '%{content_type}' "http://$host:$port/")" in
        text/html*) echo "http://$host:$port/" ;;
      esac
    done | head -1
}

# 4) 고친 파일의 현재 내용(스냅숏)을 모은다. 재생은 이 내용을 기준으로 한다.
snapshots='{}'
ui_file=""
while IFS= read -r path; do
  [ -n "$path" ] || continue
  case "$path" in /*) ;; *) path="$cwd/$path" ;; esac
  [ -f "$path" ] || continue
  snapshots=$(jq -c --arg p "$path" --rawfile c "$path" '. + {($p): $c}' <<<"$snapshots") || continue
  printf '%s' "$path" | grep -qiE "$UI_FILE_RE" && ui_file="$path"
done < <(files)
[ "$snapshots" = '{}' ] && exit 0

url=""
[ -n "$ui_file" ] && url=$(preview_url "$ui_file")

# 5) 전달 파일 쓰기: 임시 이름으로 쓴 뒤 옮겨서, 확장이 쓰다 만 파일을 읽지 않게 한다.
inbox="${AGENT_LIVE_VIEW_INBOX:-$HOME/.claude/agent-live-view/inbox}"
mkdir -p "$inbox" && chmod 700 "$inbox" || exit 0
name="$(date +%s)-$$-$RANDOM.json"
tmp="$inbox/.tmp-$name"

printf '%s' "$input" | jq -c --argjson snaps "$snapshots" --arg url "$url" '
  {
    v: 1,
    agent: (if (.tool_name == "apply_patch" or has("turn_id")) then "Codex" else "Claude Code" end),
    subagent: (.agent_type // null),
    tool: .tool_name,
    cwd: .cwd,
    file: (.tool_input.file_path // null),
    edits: (if .tool_name == "Edit" then [{old: (.tool_input.old_string // ""), new: (.tool_input.new_string // "")}]
            elif .tool_name == "MultiEdit" then [.tool_input.edits[]? | {old: (.old_string // ""), new: (.new_string // "")}]
            else null end),
    original: (.tool_response.originalFile? // null),
    patch: (if .tool_name == "apply_patch" then (.tool_input.command // .tool_input.input) else null end),
    snapshots: $snaps,
    preview_url: (if $url == "" then null else $url end),
    ts: (now * 1000 | floor)
  }' > "$tmp" 2>/dev/null && mv "$tmp" "$inbox/$name" || rm -f "$tmp"

exit 0
