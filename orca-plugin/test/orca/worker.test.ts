// 워커 연결(Orca 테스트 키트, `orca plugin test` 전용): 켜지기·패널 인사·켜기/끄기·꺼지기.
// 수정 처리 자체는 lib/pipeline 테스트가 맡는다. 여기서는 Orca가 부르는 자리만 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mountWorker, mockHost } from 'orca/testing';
import * as worker from '../../worker.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-worker-'));
process.env.ORCA_LIVE_VIEW_HOME = home;
const alive = () => fs.existsSync(path.join(home, 'alive', String(process.pid)));

async function mount() {
  const host = mockHost({ results: { 'workspace.list': { workspaces: [], truncated: false } }, settings: {} });
  return mountWorker(worker, { host });
}

test('켜지면 상태 표시줄을 갱신하고, 워커가 살아 있다는 표시를 남기며, 훅 파일을 Orca 홈에 복사한다', async () => {
  const w = await mount();
  try {
    assert.ok(w.host.callsOf('statusBar.update').length >= 1);
    assert.equal(alive(), true);
    assert.ok(fs.existsSync(path.join(home, 'hooks', 'hooks', 'orca-edit-hook.js')));
    assert.ok(fs.existsSync(path.join(home, 'inbox')));
  } finally { await w.deactivate(); }
});

test("request('panel.hello')는 지금 요청의 재생(빈 목록)과 훅 상태를 돌려준다", async () => {
  const w = await mount();
  try {
    const r = await w.request('panel.hello') as { plays: unknown[]; hooks: unknown[]; fallbackUrl: unknown; focused: unknown };
    assert.deepEqual(r.plays, []);
    assert.ok(Array.isArray(r.hooks));
    assert.equal(r.fallbackUrl, null);
  } finally { await w.deactivate(); }
});

test("command('toggle')은 enabled 설정을 뒤집는다", async () => {
  const w = await mount();
  try {
    await w.command('toggle');
    assert.equal(w.host.data().settings.enabled, false);
  } finally { await w.deactivate(); }
});

test('deactivate 뒤에는 살아 있다는 표시가 지워진다', async () => {
  const w = await mount();
  assert.equal(alive(), true);
  await w.deactivate();
  assert.equal(alive(), false);
});
