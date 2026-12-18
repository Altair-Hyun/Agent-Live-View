// 워커 연결(Orca 테스트 키트, `orca plugin test` 전용): 켜지기·패널 인사·켜기/끄기·꺼지기.
// 수정 처리 자체는 lib/pipeline 테스트가 맡는다. 여기서는 Orca가 부르는 자리만 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mountWorker, mockHost } from 'orca/testing';
import * as worker from '../../worker.mjs';

const require = createRequire(import.meta.url);
const { buildEvent } = require('../../shared/edit-hook.js');
const { writeJsonAtomic, loadMarks } = require('../../shared/lib/marks.js');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-worker-'));
process.env.ORCA_LIVE_VIEW_HOME = home;

// 가짜 orca 명령: 받은 인자를 기록하고 성공 답을 준다(워커가 켜질 때 ORCA_CLI_COMMAND로 찾는다)
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-fake-orca-'));
const fakeLog = path.join(fakeDir, 'calls.jsonl');
const fakeOrca = path.join(fakeDir, 'orca');
fs.writeFileSync(fakeOrca, `#!/usr/bin/env node
const a = process.argv.slice(2);
require('fs').appendFileSync(${JSON.stringify(fakeLog)}, JSON.stringify(a) + '\\n');
const result = a[0] === 'tab' && a[1] === 'list' ? { tabs: [] } : a[0] === 'tab' && a[1] === 'create' ? { browserPageId: 'p1' } : a[0] === 'agent' && a[1] === 'list' ? { agents: JSON.parse(process.env.ALV_FAKE_AGENTS || '[]') } : {};
process.stdout.write(JSON.stringify({ ok: true, result }));
`, { mode: 0o755 });
process.env.ORCA_CLI_COMMAND = fakeOrca;
const calls = () => (fs.existsSync(fakeLog) ? fs.readFileSync(fakeLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** 워커는 1초 간격·파일 감시로 전달 폴더를 읽는다: 조건이 될 때까지 기다린다(최대 8초) */
async function until<T>(fn: () => T | undefined | null | false, ms = 8000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v as T;
    if (Date.now() - t0 > ms) throw new Error('시간 초과');
    await new Promise((r) => setTimeout(r, 50));
  }
}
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

test('켜지면 workspaces.json에 워크스페이스 실제 경로를 쓴다', async () => {
  fs.rmSync(path.join(home, 'workspaces.json'), { force: true }); // 앞선 테스트가 남긴 것에 기대지 않는다
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-ws-'));
  const host = mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'folder', name: 'd', project: null, projectId: null, path: dir, branch: 'main', hostId: 'local' }], truncated: false } }, settings: {} });
  const w = await mountWorker(worker, { host });
  try {
    const j = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(home, 'workspaces.json'), 'utf8')); } catch { return null; } });
    assert.deepEqual(j, { v: 1, paths: [fs.realpathSync(dir)] });
  } finally { await w.deactivate(); }
});

test('workspace.list가 실패하면 workspaces.json을 덮어쓰지 않고, 빈 목록이 성공이면 쓴다', async () => {
  const f = path.join(home, 'workspaces.json');
  fs.writeFileSync(f, JSON.stringify({ v: 1, paths: ['/keep/me'] }));
  const bad = mockHost({ results: {}, settings: {} });
  const w1 = await mountWorker(worker, { host: bad });
  try {
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { v: 1, paths: ['/keep/me'] });
  } finally { await w1.deactivate(); }
  const w2 = await mount(); // 빈 목록 성공
  try {
    await until(() => JSON.parse(fs.readFileSync(f, 'utf8')).paths.length === 0);
  } finally { await w2.deactivate(); }
});

test('워크스페이스 목록은 1초 주기에도 다시 읽는다(5초 캐시): 이벤트가 없어도 새 카드가 workspaces.json에 들어간다', async () => {
  const f = path.join(home, 'workspaces.json');
  fs.rmSync(f, { force: true });
  const w = await mount(); // 처음엔 빈 목록
  try {
    await until(() => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).paths.length === 0; } catch { return false; } });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alv-ws-bg-')); // 오케스트레이션이 뒤에서 만든 카드
    w.host.respond('workspace.list', { workspaces: [{ id: 'bg', kind: 'folder', name: 'bg', project: null, projectId: null, path: dir, branch: 'main', hostId: 'local' }], truncated: false });
    const j = await until(() => { try { const x = JSON.parse(fs.readFileSync(f, 'utf8')); return x.paths.length ? x : null; } catch { return null; } }, 9000);
    assert.deepEqual(j, { v: 1, paths: [fs.realpathSync(dir)] });
  } finally { await w.deactivate(); }
});

test('켜질 때 오래된 Bash 스냅숏(10분 넘은 json)과 남은 tmp는 지우고 새것은 둔다', async () => {
  const dir = path.join(home, 'bash');
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, 'old.json');
  const fresh = path.join(dir, 'fresh.json');
  const tmpf = path.join(dir, 'x.json.123.tmp');
  for (const f of [old, fresh, tmpf]) fs.writeFileSync(f, '{}');
  const t = new Date(Date.now() - 11 * 60 * 1000);
  fs.utimesSync(old, t, t);
  const w = await mount();
  try {
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(tmpf), false);
    assert.equal(fs.existsSync(fresh), true);
  } finally { fs.rmSync(fresh, { force: true }); await w.deactivate(); }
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

test('수정 이벤트 하나 → 패널 재생·번호 저장·패널 꺼내기·브라우저 오른쪽 분할 명령, 다시 연 패널은 결과를 받는다', async () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-repo-')));
  execFileSync('git', ['init', '-q', repo]);
  const dev = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html><head></head><body><button>Save PDF</button></body></html>'); });
  await new Promise<void>((r) => dev.listen(0, '127.0.0.1', () => r()));
  const devUrl = `http://127.0.0.1:${(dev.address() as { port: number }).port}/`;
  const host = mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'folder', name: 'demo', project: null, projectId: null, path: repo, branch: 'main', hostId: 'local' }], truncated: false } }, settings: {} });
  const w = await mountWorker(worker, { host });
  try {
    await w.emit('workspace.changed', { context: { workspaceId: 'w1', branch: 'main', displayName: 'demo', terminals: [] } });
    const file = path.join(repo, 'src', 'App.jsx');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '<button>Save PDF</button>\n');
    const ev = await buildEvent({ tool_name: 'Edit', cwd: repo, session_id: 's1', tool_input: { file_path: file, old_string: 'Save', new_string: 'Save PDF' } }, { AGENT_LIVE_VIEW_PREVIEW_URL: devUrl });
    writeJsonAtomic(path.join(home, 'inbox', `${String(ev.ts).padStart(13, '0')}-1-1.json`), ev);

    const play = await until(() => w.posts.find((p) => p.event === 'replay.play'));
    const payload = play.payload as { rel: string; workspaceId: string; marks: { n: number }[] };
    assert.equal(payload.rel, 'src/App.jsx');
    assert.equal(payload.workspaceId, repo);
    assert.deepEqual(payload.marks.map((m) => m.n), [1]);
    assert.equal(loadMarks(repo, home).length, 1);
    const sent = await until(() => (calls().some((a) => a[0] === 'tab' && a[1] === 'create') ? calls() : null));
    assert.ok(sent.some((a) => JSON.stringify(a) === JSON.stringify(['plugin', 'open', 'local.agent-live-view', '--panel', 'replay', '--json'])));
    const create = sent.find((a) => a[0] === 'tab' && a[1] === 'create')!;
    assert.deepEqual(create.slice(4), ['--worktree', `path:${repo}`, '--split', 'right', '--json']);
    assert.ok(!sent.flat().includes('--focus'));
    const hello = await w.request('panel.hello') as { plays: { rel: string; typing: boolean }[]; focused: string };
    assert.equal(hello.focused, repo);
    assert.deepEqual(hello.plays.map((p) => [p.rel, p.typing]), [['src/App.jsx', false]]);
  } finally { await w.deactivate(); dev.close(); }
});

test('Orca 세션의 카드(A)에 붙는다: 파일·cwd가 B여도', async () => {
  const mk = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-card-'))); execFileSync('git', ['init', '-q', d]); return d; };
  const A = mk();
  const B = mk();
  const row = (id: string, p: string) => ({ id, kind: 'folder', name: id, project: null, projectId: null, path: p, branch: 'main', hostId: 'local' });
  process.env.ALV_FAKE_AGENTS = JSON.stringify([{ orcaSessionId: 'S-A', worktreeId: `r::${A}` }]);
  const host = mockHost({ results: { 'workspace.list': { workspaces: [row('wa', A), row('wb', B)], truncated: false } }, settings: {} });
  const w = await mountWorker(worker, { host });
  try {
    const file = path.join(B, 'x.txt');
    fs.writeFileSync(file, 'new\n');
    const ev = await buildEvent({ tool_name: 'Edit', cwd: B, session_id: 's-card', tool_input: { file_path: file, old_string: 'old', new_string: 'new' } }, {});
    ev.orca = { session: 'S-A', pane: null };
    writeJsonAtomic(path.join(home, 'inbox', `${String(ev.ts).padStart(13, '0')}-1-2.json`), ev);
    const play = await until(() => w.posts.find((p) => p.event === 'replay.play' && (p.payload as { rel: string }).rel === 'x.txt'));
    assert.equal((play.payload as { workspaceId: string }).workspaceId, fs.realpathSync(A));
  } finally { delete process.env.ALV_FAKE_AGENTS; await w.deactivate(); }
});
