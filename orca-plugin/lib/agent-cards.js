// Orca 식별자(세션 ID·칸 키) → 에이전트가 도는 카드(워크스페이스) 경로.
// `orca agent list`의 행에서 찾고, 한 번 찾은 것은 기억한다. 모르는 것이 오면 다시 묻되 gapMs에 한 번까지.
'use strict';

/** rows에서 세션 ID가 먼저, 없으면 칸 키로 찾아 worktreeId의 첫 '::' 뒤(경로)를 돌려준다. 없으면 null */
function cardPathOf(rows, ids) {
  if (!Array.isArray(rows) || !ids) return null;
  let row = null;
  if (ids.session) row = rows.find((r) => r && r.orcaSessionId === ids.session);
  if (!row && ids.pane) row = rows.find((r) => r && r.paneKey === ids.pane);
  const id = row && typeof row.worktreeId === 'string' ? row.worktreeId : '';
  const i = id.indexOf('::');
  return i < 0 ? null : id.slice(i + 2) || null;
}

/** @param {{ list(): Promise<object[]>, now?(): number, gapMs?: number }} opts */
function createAgentCards({ list, now = Date.now, gapMs = 3000 }) {
  const bySession = new Map();
  const byPane = new Map();
  let lastAt = -Infinity;
  let pending = null;

  const known = (ids) => (ids.session && bySession.get(ids.session)) || (ids.pane && byPane.get(ids.pane)) || null;

  async function refresh() {
    lastAt = now();
    let rows;
    try { rows = await list(); } catch { return; }
    // 목록의 모든 행을 기억해 다음 조회를 줄인다
    for (const r of Array.isArray(rows) ? rows : []) {
      const p = cardPathOf([r], { session: r && r.orcaSessionId, pane: r && r.paneKey });
      if (!p) continue;
      if (r.orcaSessionId) bySession.set(r.orcaSessionId, p);
      if (r.paneKey) byPane.set(r.paneKey, p);
    }
  }

  return {
    async cardPath(ids) {
      if (!ids || (!ids.session && !ids.pane)) return null;
      const hit = known(ids);
      if (hit) return hit;
      if (pending) { await pending; return known(ids); }
      if (now() - lastAt < gapMs) return null;
      pending = refresh().finally(() => { pending = null; });
      await pending;
      return known(ids);
    },
  };
}

module.exports = { cardPathOf, createAgentCards };
