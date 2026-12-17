// 세션 ID·칸 키 → 카드 경로: orca agent list 행에서 찾고, 다시 묻는 것은 간격을 둔다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cardPathOf, createAgentCards } = require('../lib/agent-cards');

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

/** list 호출 횟수를 세는 가짜 */
function counting(rows = ROWS) {
  const s = { n: 0, list: async () => { s.n++; return rows; } };
  return s;
}

test('cardPath: 한 번 찾은 세션은 다시 묻지 않는다', async () => {
  const c = counting();
  const cards = createAgentCards({ list: c.list });
  assert.equal(await cards.cardPath({ session: 'S1', pane: null }), '/w/a');
  assert.equal(await cards.cardPath({ session: 'S1', pane: null }), '/w/a');
  assert.equal(c.n, 1);
});

test('cardPath: 모르는 세션은 3초에 한 번만 다시 묻는다', async () => {
  const c = counting();
  let t = 0;
  const cards = createAgentCards({ list: c.list, now: () => t });
  const ids = { session: 'X', pane: null };
  assert.equal(await cards.cardPath(ids), null);
  assert.equal(c.n, 1);
  t = 1000;
  assert.equal(await cards.cardPath(ids), null);
  assert.equal(c.n, 1);
  t = 3000;
  assert.equal(await cards.cardPath(ids), null);
  assert.equal(c.n, 2);
});

test('cardPath: ids가 null이거나 둘 다 null이면 묻지 않고 null', async () => {
  const c = counting();
  const cards = createAgentCards({ list: c.list });
  assert.equal(await cards.cardPath(null), null);
  assert.equal(await cards.cardPath({ session: null, pane: null }), null);
  assert.equal(c.n, 0);
});

test('cardPath: list가 예외를 던져도 null', async () => {
  const cards = createAgentCards({ list: async () => { throw new Error('boom'); } });
  assert.equal(await cards.cardPath({ session: 'S1', pane: null }), null);
});

test('cardPath: 동시에 두 번 불러도 list는 한 번', async () => {
  const c = counting();
  const cards = createAgentCards({ list: c.list });
  const [a, b] = await Promise.all([cards.cardPath({ session: 'S1', pane: null }), cards.cardPath({ session: 'S2', pane: null })]);
  assert.equal(a, '/w/a');
  assert.equal(b, '/w/b');
  assert.equal(c.n, 1);
});
