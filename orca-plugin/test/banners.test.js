// 패널 배너 결정(순수): 훅 등록 상태 → 문구와 버튼.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { hookBanner } = require('../panel/banners');

test('hookBanner: broken > none > outdated 순서, 모두 current면 null', () => {
  assert.deepEqual(hookBanner([{ state: 'outdated' }, { state: 'current' }]), { text: 'Bash 수정도 보려면 훅을 다시 등록해 주세요', button: '다시 등록' });
  assert.equal(hookBanner([{ state: 'broken' }, { state: 'outdated' }]).text, '훅이 가리키는 Node.js를 찾을 수 없습니다.');
  assert.equal(hookBanner([{ state: 'broken' }, { state: 'outdated' }]).button, '다시 등록');
  assert.equal(hookBanner([{ state: 'none' }, { state: 'outdated' }]).button, '등록');
  assert.equal(hookBanner([{ state: 'unreadable' }]).text, '에이전트 훅이 등록되지 않았습니다. 등록해야 수정이 여기에 보입니다.');
  assert.equal(hookBanner([{ state: 'current' }]), null);
  assert.equal(hookBanner([]).button, null);
  assert.match(hookBanner([]).text, /설정 폴더/);
  assert.equal(hookBanner(null), null);
});
