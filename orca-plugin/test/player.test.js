// 패널 재생기(순수): 재생 계획 → 장면 목록. 시간 값은 VS Code 확장의 playChange와 같다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { diffOps, typingPlan } = require('../shared/lib/replay');
const { timeline, changedLines, shouldAnimate, speedFor, takesFocus, batchNote } = require('../panel/player');

/** 공유 diff·타이핑 계획으로 패널이 받는 것과 같은 모양의 재생 계획을 만든다 */
function planOf(before, after, extra = {}) {
  const ops = diffOps(before, after).map((op) => ({ ...op, steps: typingPlan(op.ins, { cps: 45, maxMs: 3500, rng: () => 0.5 }) }));
  return { before, after, ops, typing: true, large: false, workspaceId: 'ws1', ...extra };
}

const CASES = {
  '삽입만': ['a\nb\n', 'a\nNEW\nb\n'],
  '삭제만': ['a\nold line\nb\n', 'a\nb\n'],
  '교체': ['<button>Save</button>\n', '<button>Save PDF</button>\n'],
  '여러 op': ['one\ntwo\nthree\nfour\n', 'one\nTWO\nthree\nFOUR!\n'],
};

for (const [name, [before, after]] of Object.entries(CASES)) {
  test(`timeline(${name}): 타이핑을 다 하면 after가 되고, 마지막 장면은 after·caret null`, () => {
    const frames = timeline(planOf(before, after));
    assert.equal(frames.at(-2).text, after);
    assert.deepEqual(frames.at(-1), { text: after, caret: null, sel: null, delay: 0 });
    assert.equal(frames[0].text, before);
    assert.equal(frames[0].delay, 350);
  });
}

test('지울 글자가 있으면 빨간 선택 장면(320ms)이 삭제 장면 바로 앞에 온다', () => {
  const frames = timeline(planOf('a\nold line\nb\n', 'a\nb\n'));
  const i = frames.findIndex((f) => f.sel);
  assert.deepEqual(frames[i].sel, [2, 11]);
  assert.equal(frames[i].text, 'a\nold line\nb\n');
  assert.equal(frames[i].delay, 320);
  assert.deepEqual(frames[i + 1], { text: 'a\nb\n', caret: 2, sel: null, delay: 120 });
});

test('speed 2면 delay 합이 절반', () => {
  const plan = planOf('one\ntwo\n', 'one\nTWO and more\n');
  const sum = (fs) => fs.reduce((t, f) => t + f.delay, 0);
  assert.ok(Math.abs(sum(timeline(plan, { speed: 2 })) - sum(timeline(plan)) / 2) < 1e-9);
});

test('typing:false나 large거나 ops가 없으면 장면 하나(바로 결과)', () => {
  const one = [{ text: 'b\n', caret: null, sel: null, delay: 0 }];
  assert.deepEqual(timeline(planOf('a\n', 'b\n', { typing: false })), one);
  assert.deepEqual(timeline({ before: null, after: 'b\n', ops: null, typing: true, large: true }), one);
  assert.deepEqual(timeline({ before: 'b\n', after: 'b\n', ops: [], typing: true, large: false }), one);
});

test('changedLines: 넣은 줄들(0부터), 지우기만 했으면 그 자리 줄', () => {
  assert.deepEqual(changedLines('a\nNEW\nMORE\nb\n', diffOps('a\nb\n', 'a\nNEW\nMORE\nb\n')), [1, 2]);
  assert.deepEqual(changedLines('one\nTWO\nthree\nFOUR\n', diffOps('one\ntwo\nthree\nfour\n', 'one\nTWO\nthree\nFOUR\n')), [1, 3]);
  assert.deepEqual(changedLines('a\nb\n', diffOps('a\nold\nb\n', 'a\nb\n')), [1]);
});

test('shouldAnimate: workspaceId가 null이면 늘 재생, 같으면 재생, 다르면 결과만', () => {
  assert.equal(shouldAnimate({ workspaceId: null }, 'ws1'), true);
  assert.equal(shouldAnimate({ workspaceId: 'ws1' }, 'ws1'), true);
  assert.equal(shouldAnimate({ workspaceId: 'ws2' }, 'ws1'), false);
  assert.equal(shouldAnimate({ workspaceId: 'ws2' }, null), false);
});

test('speedFor: 밀린 재생이 있으면 그만큼 빨리', () => {
  assert.equal(speedFor(0), 1);
  assert.equal(speedFor(3), 4);
});

test('takesFocus: 묶음은 첫 파일만, 묶음이 아니면 늘', () => {
  assert.equal(takesFocus({}), true);
  assert.equal(takesFocus({ batch: { id: 'b', index: 0, count: 9 } }), true);
  assert.equal(takesFocus({ batch: { id: 'b', index: 3, count: 9 } }), false);
});

test('batchNote: 묶음의 첫 파일에만 문구, 상한에 걸렸으면(total > count) "N개 중 M개만"', () => {
  assert.equal(batchNote({ label: 'Claude Code', batch: { id: 'b', index: 0, count: 12 } }), 'Claude Code · Bash 한 번에 파일 12개 → 결과만 보여 줌');
  assert.equal(batchNote({ label: 'Claude Code', batch: { id: 'b', index: 0, count: 12, total: 12 } }), 'Claude Code · Bash 한 번에 파일 12개 → 결과만 보여 줌');
  assert.equal(batchNote({ label: 'Claude Code', batch: { id: 'b', index: 0, count: 200, total: 1000 } }), 'Claude Code · Bash 한 번에 파일 1000개 중 200개만 보여 줌');
  assert.equal(batchNote({ label: 'Claude Code', batch: { id: 'b', index: 1, count: 200, total: 1000 } }), null);
  assert.equal(batchNote({ label: 'Claude Code', batch: { id: 'b', index: 1, count: 12 } }), null);
  assert.equal(batchNote({ label: 'Claude Code' }), null);
});
