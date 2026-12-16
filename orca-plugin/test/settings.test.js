// 설정 읽기: Orca 설정 화면 값 + 기본값, 숫자는 VS Code 확장과 같은 범위로 맞춘다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULTS, readSettings } = require('../lib/settings');

test('값이 없으면 VS Code 확장과 같은 기본값', () => {
  assert.deepEqual(readSettings({}), {
    enabled: true, typingReplay: true, typingSpeed: 45, highlightSeconds: 6, openBrowser: true, numberBadges: true,
    numberReferences: true, agentsClaudeCode: true, agentsCodex: true, historyMaxRequests: 100, historyDays: 15,
  });
  assert.deepEqual(readSettings({}), DEFAULTS);
});

test('사용자 값을 쓰고, 모르는 키는 버린다', () => {
  const s = readSettings({ enabled: false, typingSpeed: 90, unknown: 1 });
  assert.equal(s.enabled, false);
  assert.equal(s.typingSpeed, 90);
  assert.equal('unknown' in s, false);
});

test('숫자는 범위 안으로: 속도 ≥5, 강조 ≥0, 기록 1–1000개·1–365일, 정수 설정은 내림', () => {
  const s = readSettings({ typingSpeed: 1, highlightSeconds: -3, historyMaxRequests: 5000, historyDays: 0.5 });
  assert.equal(s.typingSpeed, 5);
  assert.equal(s.highlightSeconds, 0);
  assert.equal(s.historyMaxRequests, 1000);
  assert.equal(s.historyDays, 1);
  assert.equal(readSettings({ historyDays: 30.9 }).historyDays, 30);
});

test('타입이 틀린 값은 기본값', () => {
  const s = readSettings({ enabled: 'no', typingSpeed: 'fast', historyDays: null });
  assert.equal(s.enabled, true);
  assert.equal(s.typingSpeed, 45);
  assert.equal(s.historyDays, 15);
});
