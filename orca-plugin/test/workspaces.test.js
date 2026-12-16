// Orca 워크스페이스 찾기: 파일을 담는 워크스페이스(가장 긴 경로), 지금 보는 워크스페이스(id → 경로).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pickWorkspace, matchFocus } = require('../lib/workspaces');

const rows = [
  { id: 'repo::/w/repo', name: 'repo', branch: 'main', real: '/w/repo' },
  { id: 'web', name: 'web', branch: 'main', real: '/w/repo/web' },
  { id: 'notes', name: 'notes', branch: null, real: '/w/notes' },
];

// POSIX 경로 견본은 path.posix로 본다(Windows CI에서도 같은 뜻이 되게). Windows 경로는 아래에서 따로
const X = path.posix;

test('파일을 담는 워크스페이스 중 가장 긴 경로를 고른다(git 하위 폴더 워크스페이스)', () => {
  assert.equal(pickWorkspace(rows, '/w/repo/web/src/App.jsx', X), '/w/repo/web');
  assert.equal(pickWorkspace(rows, '/w/repo/server/index.js', X), '/w/repo');
});

test('git이 아닌 폴더 워크스페이스의 하위 파일도 그 워크스페이스', () => {
  assert.equal(pickWorkspace(rows, '/w/notes/2026/a.md', X), '/w/notes');
});

test('경로 이름이 앞부분만 같은 폴더(/w/repo-old)는 고르지 않고, 어디에도 없으면 null', () => {
  assert.equal(pickWorkspace(rows, '/w/repo-old/a.js', X), null);
  assert.equal(pickWorkspace(rows, '/tmp/x.js', X), null);
});

test('Windows 경로도 구분자 기준으로 고른다', () => {
  const win = [{ real: 'C:\\w\\repo' }];
  assert.equal(pickWorkspace(win, 'C:\\w\\repo\\src\\App.jsx', path.win32), 'C:\\w\\repo');
  assert.equal(pickWorkspace(win, 'C:\\w\\repo2\\a.js', path.win32), null);
});

test('보는 워크스페이스: id가 같으면 그 경로', () => {
  assert.equal(matchFocus(rows, { workspaceId: 'web', displayName: 'x', branch: 'y' }), '/w/repo/web');
});

test('보는 워크스페이스: id가 "저장소::경로" 꼴이면 경로로', () => {
  assert.equal(matchFocus([{ id: 'other-id', name: 'n', branch: 'b', path: '/w/notes', real: '/w/notes' }], { workspaceId: 'abc::/w/notes', displayName: 'n2', branch: 'b2' }), '/w/notes');
});

test('보는 워크스페이스: id로 못 찾으면 이름+브랜치로, 그래도 없거나 context가 null이면 null', () => {
  assert.equal(matchFocus(rows, { workspaceId: 'zzz', displayName: 'notes', branch: null }), '/w/notes');
  assert.equal(matchFocus(rows, { workspaceId: 'zzz', displayName: 'nope', branch: 'main' }), null);
  assert.equal(matchFocus(rows, null), null);
});
