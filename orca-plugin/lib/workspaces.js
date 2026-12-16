// Orca 워크스페이스 찾기(순수). 워크스페이스는 실제 경로(real)로 알아본다:
// 이벤트의 workspaceId와 workspace.list의 id가 다를 수 있고, 패널은 workspace.list를 부를 수 없기 때문이다.
'use strict';
const path = require('path');

/** 파일을 담는 워크스페이스 중 가장 긴 경로. 없으면 null (git 하위 폴더·git이 아닌 폴더 워크스페이스도 된다) */
function pickWorkspace(rows, file, P = path) {
  let best = null;
  for (const w of rows || []) {
    const r = w && w.real;
    if (!r) continue;
    const inside = file === r || file.startsWith(r.endsWith(P.sep) ? r : r + P.sep);
    if (inside && (!best || r.length > best.length)) best = r;
  }
  return best;
}

/** workspace.changed의 context → 그 워크스페이스의 경로. id → "저장소::경로" → 이름+브랜치 순서로 찾는다 */
function matchFocus(rows, ctx) {
  if (!ctx) return null;
  const id = ctx.workspaceId ? String(ctx.workspaceId) : '';
  const hit = (rows || []).find((w) => id && w.id === id)
    || (rows || []).find((w) => id && w.path && id.endsWith(`::${w.path}`))
    || (rows || []).find((w) => w.name === ctx.displayName && (w.branch ?? null) === (ctx.branch ?? null));
  return hit ? hit.real : null;
}

module.exports = { pickWorkspace, matchFocus };
