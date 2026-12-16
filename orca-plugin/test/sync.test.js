// shared/는 agent-live-view/의 복사본이다. 원본과 바이트 단위로 같아야 한다(손으로 고치지 않는다).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SHARED_FILES, syncShared } = require('../scripts/sync-shared');

const ROOT = path.join(__dirname, '..', '..');
const FROM = path.join(ROOT, 'agent-live-view');
const TO = path.join(ROOT, 'orca-plugin', 'shared');

for (const rel of SHARED_FILES) {
  test(`shared/${rel}이 agent-live-view/${rel}과 바이트 단위로 같다`, () => {
    assert.ok(fs.readFileSync(path.join(FROM, rel)).equals(fs.readFileSync(path.join(TO, rel))));
  });
}

test('syncShared check 모드는 다른 파일 이름을 돌려주고 아무것도 쓰지 않는다', () => {
  const os = require('os');
  const to = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-shared-'));
  const r = syncShared({ from: FROM, to, check: true });
  assert.deepEqual(r.changed.sort(), [...SHARED_FILES].sort());
  assert.equal(fs.readdirSync(to).length, 0);
});

test('syncShared는 복사한 뒤 다시 부르면 바뀐 파일이 없다', () => {
  const os = require('os');
  const to = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-shared-'));
  assert.equal(syncShared({ from: FROM, to }).changed.length, SHARED_FILES.length);
  assert.equal(syncShared({ from: FROM, to }).changed.length, 0);
  assert.ok(fs.existsSync(path.join(to, 'lib', 'replay.js')));
});
