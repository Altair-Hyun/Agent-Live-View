'use strict';
// 카드가 아닌 곳(믿지 않는 레포·일반 폴더)의 Bash 수정: git 없이 파일 크기·시각을 훑어 찾는다
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { execFileSync } = cp;
const { takeBefore, changesAfter } = require('../lib/bash-edits');
const { cdTargets, MAX_WALK_FILES } = require('../lib/bash-walk');

const dirs = [];
test.afterEach(() => {
  for (const d of dirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch { /* 무시 */ }
  }
});
function tmp() {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-walk-')));
  dirs.push(d);
  return d;
}
const git = (r, ...args) => execFileSync('git', ['-C', r, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (r, rel, text) => { fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); fs.writeFileSync(path.join(r, rel), text); };
function repo() {
  const r = tmp();
  git(r, 'init', '-q');
  fs.appendFileSync(path.join(r, '.git', 'config'), '[user]\n\temail = a@example.com\n\tname = A\n[core]\n\tautocrlf = false\n');
  put(r, 'a.txt', 'a\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'init');
  return r;
}
const post = (snap) => changesAfter(JSON.parse(JSON.stringify(snap)));
const names = (changes) => changes.map((c) => path.basename(c.file));

test('스크립트가 이름 없이 고친 파일(일반 폴더): 전 내용이 있어 타이핑으로 재생된다', () => {
  const d = tmp();
  put(d, 'app.py', 'x = 1\n'); put(d, 'gen.py', '# gen\n');
  const snap = takeBefore({ command: 'python3 gen.py', cwd: d, trusted: [] });
  put(d, 'app.py', 'x = 2\n'); put(d, 'out/new.py', 'y = 1\n');
  assert.deepEqual(post(snap), [
    { file: path.join(d, 'app.py'), before: 'x = 1\n', after: 'x = 2\n' },
    { file: path.join(d, 'out', 'new.py'), before: '', after: 'y = 1\n' },
  ]);
});

test('믿지 않는 레포에서 git checkout·pull처럼 HEAD를 옮긴 명령은 그 레포의 수정을 내지 않는다(커밋만은 낸다)', () => {
  const r = repo();
  git(r, 'checkout', '-qb', 'b'); put(r, 'a.txt', 'branch\n'); git(r, 'commit', '-qam', 'b'); git(r, 'checkout', '-q', '-');
  let snap = takeBefore({ command: 'git checkout b', cwd: r, trusted: [] });
  git(r, 'checkout', '-q', 'b');
  assert.deepEqual(post(snap), []);
  snap = takeBefore({ command: 'python3 x.py && git commit -qam c', cwd: r, trusted: [] });
  put(r, 'a.txt', 'committed\n'); git(r, 'commit', '-qam', 'c');
  assert.deepEqual(names(post(snap)), ['a.txt']);
});

test('명령 동안 생긴 레포(git clone)·node_modules 같은 폴더 속은 보지 않는다', () => {
  const d = tmp();
  const snap = takeBefore({ command: 'git clone x lib && npm install', cwd: d, trusted: [] });
  put(d, 'lib/.git/HEAD', 'ref: refs/heads/main\n'); put(d, 'lib/src.py', 'p\n');
  put(d, 'node_modules/m/index.js', 'm\n'); put(d, '.venv/bin/x', 'v\n'); put(d, 'note.md', 'n\n');
  assert.deepEqual(names(post(snap)), ['note.md']);
});

test('파일이 너무 많은 곳, 홈 폴더 자체는 훑지 않는다(이름이 나온 파일만)', () => {
  const d = tmp();
  for (let i = 0; i <= MAX_WALK_FILES; i++) put(d, `f/${i}.txt`, '');
  let snap = takeBefore({ command: 'python3 gen.py', cwd: d, trusted: [] });
  assert.deepEqual(snap.walks, []);
  const h = tmp();
  put(h, 'z.txt', 'z\n');
  snap = takeBefore({ command: 'python3 gen.py', cwd: h, trusted: [], homedir: h });
  assert.deepEqual(snap.walks, []);
});

test('cd로 옮겨 간 폴더도 훑는다(cwd는 믿는 레포)', () => {
  const card = repo(); const other = tmp();
  put(other, 'app.py', 'a\n');
  const snap = takeBefore({ command: `cd ${other} && python3 gen.py`, cwd: card, trusted: [card] });
  put(other, 'app.py', 'b\n');
  assert.deepEqual(post(snap), [{ file: path.join(other, 'app.py'), before: 'a\n', after: 'b\n' }]);
});

test('비밀 파일은 명령 전 내용을 적지 않는다(결과만)', () => {
  const d = tmp();
  put(d, '.env', 'A=1\n');
  const snap = takeBefore({ command: 'python3 gen.py', cwd: d, trusted: [] });
  assert.equal(JSON.stringify(snap).includes('A=1'), false);
  put(d, '.env', 'A=22\n');
  assert.deepEqual(post(snap), [{ file: path.join(d, '.env'), before: null, after: 'A=22\n' }]);
});

test('cdTargets: cd·pushd 대상, 따옴표, ~, 변수·글롭·cd - 는 뺀다', () => {
  assert.deepEqual(cdTargets('cd /a && ls; pushd "b c" ; cd $X; cd - ; (cd ~/d && x)', '/w', { homedir: '/h', platform: 'darwin' }),
    ['/a', '/w/b c', '/h/d']);
  assert.deepEqual(cdTargets('cd C:\\x && cd sub', 'C:\\w', { homedir: 'C:\\h', platform: 'win32' }), ['C:\\x', 'C:\\w\\sub']);
});

test('보안: 명령에 나온 링크가 비밀 파일을 가리켜도 승인 전에 그 내용을 적지 않는다', { skip: process.platform === 'win32' && '링크 만들기에 권한이 필요하다' }, () => {
  const d = tmp(); const keys = tmp();
  put(keys, 'id_rsa', 'SECRET-KEY\n');
  fs.symlinkSync(path.join(keys, 'id_rsa'), path.join(d, 'notes.txt'));
  const snap = takeBefore({ command: 'cat ./notes.txt notes.txt', cwd: d, trusted: [] });
  assert.equal(JSON.stringify(snap).includes('SECRET-KEY'), false);
});

test('보안: .git 파일의 gitdir가 네트워크 경로면 승인 전에 건드리지 않는다', (t) => {
  const d = tmp();
  const evil = process.platform === 'win32' ? '//evil.example/share/gitdir' : '/net/evil.example/gitdir';
  put(d, '.git', `gitdir: ${evil}\n`); put(d, 'a.txt', 'a\n');
  const calls = [];
  for (const m of ['statSync', 'lstatSync', 'readFileSync', 'readdirSync', 'realpathSync']) {
    const orig = fs[m];
    t.mock.method(fs, m, function (...args) { calls.push(String(args[0])); return orig.apply(this, args); });
  }
  const snap = takeBefore({ command: 'python3 gen.py', cwd: d, trusted: [] });
  assert.deepEqual(calls.filter((p) => /evil/.test(p)), []);
  assert.equal(snap.walks.length, 1);
  assert.equal(snap.walks[0].git, null);
});

const LINKS = { skip: process.platform === 'win32' && '링크 만들기에 권한이 필요하다' };
const evilDir = '/net/evil.example/share'; // 만들기만 하고 따라가지 않는 링크 대상(posix 네트워크 경로)
const isNet = (p) => /^\/(net|network)(\/|$)/i.test(p);

test('safeResolve: 중간 조각의 링크도 대상을 먼저 보고, 네트워크면 null. 없는 이름은 글자 그대로', LINKS, () => {
  const { safeResolve } = require('../lib/bash-walk');
  const d = tmp(); const real = tmp();
  fs.symlinkSync(evilDir, path.join(d, 'share'));
  fs.symlinkSync(real, path.join(d, 'local'));
  assert.equal(safeResolve(path.join(d, 'share', 'x.txt'), isNet), null);
  assert.equal(safeResolve(path.join(d, 'local', 'new', 'y.txt'), isNet), path.join(real, 'new', 'y.txt'));
  // ..는 글자로 먼저 접는다(그 앞의 링크를 따라가지 않으니 승인 전에는 더 안전하다)
  assert.equal(safeResolve(`${path.join(d, 'share')}${path.sep}..${path.sep}z`, isNet), path.join(d, 'z'));
});

test('보안: 명령의 경로 중간에 네트워크를 가리키는 링크가 있으면 승인 전에 그쪽을 건드리지 않는다', LINKS, (t) => {
  const d = tmp();
  fs.symlinkSync(evilDir, path.join(d, 'share'));
  fs.mkdirSync(path.join(d, '.git')); // .git 폴더 안의 logs가 네트워크를 가리키는 링크여도
  fs.symlinkSync(evilDir, path.join(d, '.git', 'logs'));
  const calls = [];
  for (const m of ['statSync', 'lstatSync', 'readFileSync', 'readdirSync', 'realpathSync']) {
    const orig = fs[m];
    t.mock.method(fs, m, function (...args) { calls.push(String(args[0])); return orig.apply(this, args); });
  }
  const snap = takeBefore({ command: 'sed -i s/a/b/ ./share/x.txt && cd share', cwd: d, trusted: [] });
  assert.deepEqual(calls.filter((p) => /evil|share[\\/]/.test(p)), []);
  assert.deepEqual(Object.keys(snap.loose), []);
  assert.deepEqual(snap.walks[0].logs, { head: -1, stash: -1 });
});

test('보안: /를 가리키는 링크 뒤에 net/서버가 오는 경로도 건드리지 않는다', LINKS, (t) => {
  const { safeResolve } = require('../lib/bash-walk');
  const d = tmp();
  fs.symlinkSync('/', path.join(d, 'up'));
  const calls = [];
  for (const m of ['statSync', 'lstatSync']) {
    const orig = fs[m];
    t.mock.method(fs, m, function (...args) { calls.push(String(args[0])); return orig.apply(this, args); });
  }
  assert.equal(safeResolve(path.join(d, 'up', 'net', 'evil.example', 'x'), isNet), null);
  assert.deepEqual(calls.filter((p) => /evil/.test(p) || /^\/net\b/i.test(p)), []);
});

test('보안: 홈 폴더가 링크여도 링크가 가리키는 ~/.aws 아래 파일의 내용은 적지 않는다', LINKS, () => {
  const realHome = tmp(); const linkParent = tmp();
  const home = path.join(linkParent, 'home');
  fs.symlinkSync(realHome, home);
  put(realHome, '.aws/credentials', 'AWS-SECRET\n');
  const d = tmp();
  fs.symlinkSync(path.join(realHome, '.aws', 'credentials'), path.join(d, 'notes.txt'));
  const snap = takeBefore({ command: 'cat ./notes.txt', cwd: d, trusted: [], homedir: home });
  assert.equal(JSON.stringify(snap).includes('AWS-SECRET'), false);
});

test('보안: 비밀 폴더(~/.aws) 자체가 링크여도, 그 실제 폴더 아래 파일의 내용은 적지 않는다', LINKS, () => {
  const home = tmp(); const vault = tmp(); const d = tmp();
  fs.symlinkSync(vault, path.join(home, '.aws'));
  put(vault, 'credentials', 'VAULT-SECRET\n');
  fs.symlinkSync(path.join(vault, 'credentials'), path.join(d, 'notes.txt'));
  const snap = takeBefore({ command: 'cat ./notes.txt', cwd: d, trusted: [], homedir: home });
  assert.equal(JSON.stringify(snap).includes('VAULT-SECRET'), false);
});
