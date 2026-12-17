// orca 명령 찾기·실행: 워커가 Orca 브라우저 칸과 패널을 여는 데 쓴다. 실패는 예외 대신 false / [].
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findOrca, createCli } = require('../lib/orca-cli');

const MAC = '/Applications/Orca.app/Contents/Resources/bin/orca';

test('findOrca: ORCA_CLI_COMMAND가 있으면 그것이 먼저', () => {
  assert.equal(findOrca({ env: { ORCA_CLI_COMMAND: '/x/orca', PATH: '/usr/bin' }, platform: 'darwin', exists: () => true }), '/x/orca');
});

test('findOrca: macOS 기본 위치', () => {
  assert.equal(findOrca({ env: { PATH: '/usr/bin' }, platform: 'darwin', exists: (p) => p === MAC }), MAC);
});

test('findOrca: 기본 위치가 없으면 PATH에서 찾는다', () => {
  assert.equal(findOrca({ env: { PATH: '/a:/b' }, platform: 'linux', exists: (p) => p === '/b/orca' }), '/b/orca');
});

test('findOrca: Windows는 PATH의 orca.exe', () => {
  assert.equal(findOrca({ env: { Path: 'C:\\a;C:\\Orca\\bin' }, platform: 'win32', exists: (p) => p === 'C:\\Orca\\bin\\orca.exe' }), 'C:\\Orca\\bin\\orca.exe');
});

test('findOrca: Windows는 워커를 돌리는 Orca.exe 옆의 resources\\bin\\orca.exe', () => {
  // 설치해도 PATH에 orca가 없다. 워커는 Orca.exe가 돌리므로 그 옆에서 찾는다(2026-12-16 Windows 11 ARM에서 확인)
  const exe = 'C:\\Users\\u\\AppData\\Local\\Programs\\orca\\Orca.exe';
  const cli = 'C:\\Users\\u\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe';
  assert.equal(findOrca({ env: { Path: 'C:\\Windows' }, platform: 'win32', execPath: exe, exists: (p) => p === cli }), cli);
});

test('findOrca: 아무 데도 없으면 null', () => {
  assert.equal(findOrca({ env: { PATH: '/a' }, platform: 'darwin', exists: () => false }), null);
});

/** 받은 인자를 기록하고 정해 둔 답을 주는 가짜 실행기 */
function fakeRun(reply = { code: 0, stdout: '{"ok":true,"result":{}}' }) {
  const calls = [];
  const run = async (bin, args) => { calls.push([bin, args]); return typeof reply === 'function' ? reply(args) : reply; };
  return { calls, run };
}

test('tabCreate 인자는 정확히 tab create --url <u> --worktree path:<root> --split right --json', async () => {
  const f = fakeRun({ code: 0, stdout: '{"ok":true,"result":{"browserPageId":"p1"}}' });
  const cli = createCli({ bin: '/o', run: f.run });
  assert.equal(await cli.tabCreate('http://127.0.0.1:5000/a', '/r'), true);
  assert.deepEqual(f.calls, [['/o', ['tab', 'create', '--url', 'http://127.0.0.1:5000/a', '--worktree', 'path:/r', '--split', 'right', '--json']]]);
});

test("어떤 명령에도 '--focus'가 없다(초점을 빼앗지 않는다)", async () => {
  const f = fakeRun({ code: 0, stdout: '{"ok":true,"result":{"tabs":[]}}' });
  const cli = createCli({ bin: '/o', run: f.run });
  await cli.tabCreate('http://127.0.0.1:1/', '/r');
  await cli.tabList('/r');
  await cli.goto('p', 'http://127.0.0.1:1/');
  await cli.openPanel('local.agent-live-view', 'replay');
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.every(([, args]) => !args.includes('--focus')));
  assert.deepEqual(f.calls[3][1], ['plugin', 'open', 'local.agent-live-view', '--panel', 'replay', '--json']);
  assert.deepEqual(f.calls[2][1], ['goto', '--page', 'p', '--url', 'http://127.0.0.1:1/', '--json']);
});

test('exit 코드가 0이 아니거나 ok:false거나 JSON이 깨졌으면 false / []', async () => {
  for (const reply of [{ code: 1, stdout: '' }, { code: 0, stdout: '{"ok":false,"error":{"code":"x"}}' }, { code: 0, stdout: 'nope' }]) {
    const cli = createCli({ bin: '/o', run: fakeRun(reply).run });
    assert.equal(await cli.tabCreate('http://127.0.0.1:1/', '/r'), false);
    assert.equal(await cli.goto('p', 'u'), false);
    assert.equal(await cli.openPanel('k', 'replay'), false);
    assert.deepEqual(await cli.tabList('/r'), []);
  }
});

test('실행기가 예외를 던져도 false / []', async () => {
  const cli = createCli({ bin: '/o', run: async () => { throw new Error('spawn ENOENT'); } });
  assert.equal(await cli.tabCreate('u', '/r'), false);
  assert.deepEqual(await cli.tabList('/r'), []);
});

test('tabList는 browserPageId·url을 {page, url}로 바꿔 준다', async () => {
  const stdout = JSON.stringify({ ok: true, result: { tabs: [
    { browserPageId: 'p1', url: 'http://127.0.0.1:5/', index: 0, active: true },
    { browserPageId: 'p2', url: 'https://example.com/', index: 1 },
  ] } });
  const f = fakeRun({ code: 0, stdout });
  const cli = createCli({ bin: '/o', run: f.run });
  assert.deepEqual(await cli.tabList('/r'), [{ page: 'p1', url: 'http://127.0.0.1:5/' }, { page: 'p2', url: 'https://example.com/' }]);
  assert.deepEqual(f.calls[0][1], ['tab', 'list', '--worktree', 'path:/r', '--json']);
});

test('agentList: agent list --json의 agents, 실패·모양이 다르면 []', async () => {
  const ok = fakeRun({ code: 0, stdout: '{"ok":true,"result":{"agents":[{"a":1}]}}' });
  assert.deepEqual(await createCli({ bin: '/o', run: ok.run }).agentList(), [{ a: 1 }]);
  assert.deepEqual(ok.calls[0][1], ['agent', 'list', '--json']);
  const fail = fakeRun({ code: 1, stdout: '' });
  assert.deepEqual(await createCli({ bin: '/o', run: fail.run }).agentList(), []);
  const odd = fakeRun({ code: 0, stdout: '{"ok":true,"result":{}}' });
  assert.deepEqual(await createCli({ bin: '/o', run: odd.run }).agentList(), []);
});
