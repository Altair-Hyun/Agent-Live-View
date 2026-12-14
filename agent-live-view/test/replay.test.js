// 재생 계산 모듈 테스트 (VS Code 없이 실행)
// 실행: node --test "agent-live-view/test/*.test.js" (저장소 맨 위에서)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const {
  diffOps, applyOps, changesFromEvent, parsePatch, typingPlan, insertedRanges,
} = require('../lib/replay');

const seq = () => 0.5; // 흔들림 없는 난수(테스트용)

test('diffOps: 바뀐 글자만 골라낸다', () => {
  const ops = diffOps('<span>홍길동</span>\n', '<span>홍길동 · 훅 테스트</span>\n');
  assert.deepEqual(ops, [{ at: 9, del: '', ins: ' · 훅 테스트' }]);
});

test('diffOps: 떨어진 두 곳이 바뀌면 두 번에 나눠 입력한다', () => {
  const before = 'a\nb\nc\nd\ne\nf\ng\n';
  const after = 'a\nB1\nc\nd\ne\nF1\ng\n';
  const ops = diffOps(before, after);
  assert.equal(ops.length, 2);
  assert.equal(applyOps(before, ops), after);
});

test('diffOps: 줄 삽입·삭제·한글이 섞여도 적용 결과가 정확하다', () => {
  const before = 'const a = 1;\n// 삭제될 줄\nconst b = 2;\n';
  const after = 'const a = 1;\nconst b = 2;\nconst 새값 = 3;\n';
  assert.equal(applyOps(before, diffOps(before, after)), after);
  assert.deepEqual(diffOps('same', 'same'), []);
});

test('changesFromEvent: Claude Edit은 변경 전 내용을 되살린다', () => {
  const after = 'x\n<span>홍길동 · 훅 테스트</span>\ny\n';
  const [c] = changesFromEvent({
    tool: 'Edit', file: '/p/App.jsx',
    edits: [{ old: '<span>홍길동</span>', new: '<span>홍길동 · 훅 테스트</span>' }],
    snapshots: { '/p/App.jsx': after },
  });
  assert.equal(c.file, '/p/App.jsx');
  assert.equal(c.before, 'x\n<span>홍길동</span>\ny\n');
  assert.equal(c.after, after);
  assert.equal(applyOps(c.before, c.ops), after);
});

test('changesFromEvent: MultiEdit은 순서를 거꾸로 되돌린다', () => {
  const after = 'one TWO three FOUR\n';
  const [c] = changesFromEvent({
    tool: 'MultiEdit', file: '/p/a.txt',
    edits: [{ old: 'two', new: 'TWO' }, { old: 'four', new: 'FOUR' }],
    snapshots: { '/p/a.txt': after },
  });
  assert.equal(c.before, 'one two three four\n');
});

test('changesFromEvent: Write는 원본이 있으면 그걸, 없으면 이전 보기 내용이나 빈 파일에서 시작한다', () => {
  const ev = { tool: 'Write', file: '/p/n.ts', snapshots: { '/p/n.ts': 'new\n' } };
  assert.equal(changesFromEvent({ ...ev, original: 'old\n' })[0].before, 'old\n');
  assert.equal(changesFromEvent(ev, { previous: () => 'prev\n' })[0].before, 'prev\n');
  assert.equal(changesFromEvent(ev)[0].before, '');
});

test('parsePatch: Codex 패치를 파일별 변경으로 나눈다', () => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: src/App.tsx',
    '@@ function App',
    ' const a = 1;',
    '-const t = "Hi";',
    '+const t = "Hello";',
    '*** Add File: src/new.ts',
    '+export const x = 1;',
    '*** Delete File: src/old.ts',
    '*** End Patch',
  ].join('\n');
  const files = parsePatch(patch, '/p');
  assert.deepEqual(files.map((f) => [f.kind, f.file]), [
    ['update', path.join('/p', 'src/App.tsx')], ['add', path.join('/p', 'src/new.ts')], ['delete', path.join('/p', 'src/old.ts')],
  ]);
  assert.deepEqual(files[0].hunks, [{ oldLines: ['const a = 1;', 'const t = "Hi";'], newLines: ['const a = 1;', 'const t = "Hello";'] }]);
});

test('changesFromEvent: Codex 패치는 수정 전 내용을 되살리고 삭제 파일은 뺀다', () => {
  const patch = '*** Begin Patch\n*** Update File: src/App.tsx\n@@\n const a = 1;\n-const t = "Hi";\n+const t = "Hello";\n*** Delete File: src/old.ts\n*** End Patch';
  const after = 'top\nconst a = 1;\nconst t = "Hello";\nend\n';
  const changes = changesFromEvent({ tool: 'apply_patch', cwd: '/p', patch, snapshots: { '/p/src/App.tsx': after } });
  assert.equal(changes.length, 1);
  assert.equal(changes[0].before, 'top\nconst a = 1;\nconst t = "Hi";\nend\n');
  assert.deepEqual(changes[0].ops, [{ at: 29, del: 'i', ins: 'ello' }]);
});

test('changesFromEvent: 되살릴 수 없으면 재생 없이 최종 내용만 보여 준다', () => {
  const [c] = changesFromEvent({
    tool: 'Edit', file: '/p/a.txt', edits: [{ old: 'zzz', new: 'NOT-IN-FILE' }],
    snapshots: { '/p/a.txt': 'hello\n' },
  });
  assert.equal(c.before, 'hello\n');
  assert.deepEqual(c.ops, []);
});

test('typingPlan: 한 글자씩, 줄바꿈 뒤 들여쓰기는 한 번에 들어간다', () => {
  const steps = typingPlan('ab\n    c', { cps: 50, rng: seq });
  assert.deepEqual(steps.map((s) => s.text), ['a', 'b', '\n    ', 'c']);
  assert.ok(steps.every((s) => s.delay > 0));
  const nl = steps[2].delay, ch = steps[0].delay;
  assert.ok(nl > ch, '줄바꿈 뒤에는 잠깐 멈춘다');
});

test('typingPlan: 한글도 글자 단위로 나눈다', () => {
  assert.deepEqual(typingPlan('훅 테스트', { cps: 50, rng: seq }).map((s) => s.text).join('|'), '훅| |테|스|트');
});

test('typingPlan: 긴 입력은 정해진 시간 안에 끝나도록 묶어서 입력한다', () => {
  const long = 'x'.repeat(1000);
  const steps = typingPlan(long, { cps: 45, maxMs: 3000, rng: seq });
  const total = steps.reduce((t, s) => t + s.delay, 0);
  assert.equal(steps.map((s) => s.text).join(''), long);
  assert.ok(total <= 3300, `총 ${total}ms`);
});

test('typingPlan: 아주 긴 여러 줄 입력은 줄 단위로 입력한다', () => {
  const text = Array.from({ length: 80 }, (_, i) => `line ${i}\n`).join('');
  const steps = typingPlan(text, { cps: 45, maxMs: 3000, rng: seq });
  assert.equal(steps.length, 80);
  assert.equal(steps.map((s) => s.text).join(''), text);
});

test('insertedRanges: 최종 내용에서 새로 들어간 구간을 돌려준다', () => {
  const before = 'a\nb\nc\nd\ne\nf\ng\n';
  const after = 'a\nB1\nc\nd\ne\nF1\ng\n';
  const ranges = insertedRanges(diffOps(before, after));
  assert.deepEqual(ranges.map(([s, e]) => after.slice(s, e)), ['B1', 'F1']);
});
