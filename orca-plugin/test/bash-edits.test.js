'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { execFileSync } = cp; // 테스트 도우미용 원본. 라이브러리 호출만 t.mock.method(cp, …)로 센다
const {
  pathsInCommand, classifyReflog, takeBefore, changesAfter, MAX_REPOS, MAX_FILE_BYTES, MAX_TOTAL_BYTES,
} = require('../lib/bash-edits');

const O = { homedir: '/h', platform: 'darwin' };
test('pathsInCommand: 절대·~·./·../·/가 든 낱말을 cwd 기준으로 푼다', () => {
  assert.deepEqual(pathsInCommand(`cd /w/b && sed -i '' 's/x/y/' src/a.py ~/n.md ../c.txt`, '/w/a', O),
    ['/w/b', '/w/a/s/x/y', '/w/a/src/a.py', '/h/n.md', '/w/c.txt']);
});
test('pathsInCommand: 따옴표 속 공백, 붙은 리다이렉트, $HOME', () => {
  assert.deepEqual(pathsInCommand(`printf hi >"my dir/x.txt"; cat </tmp/in $HOME/z`, '/w', O),
    ['/w/my dir/x.txt', '/tmp/in', '/h/z']);
});
test('pathsInCommand: URL과 옵션은 빼고 --out=경로는 값만', () => {
  assert.deepEqual(pathsInCommand(`curl https://x.y/z -o ./o.txt --out=/tmp/p`, '/w', O), ['/w/o.txt', '/tmp/p']);
});
test('pathsInCommand: win32는 C:\\…와 /c/…를 푼다', () => {
  assert.deepEqual(pathsInCommand(`type C:\\w\\a.txt /c/w/b.txt`, 'C:\\w', { homedir: 'C:\\h', platform: 'win32' }),
    ['C:\\w\\a.txt', 'C:\\w\\b.txt']);
});
test('pathsInCommand: 2>/dev/null, &>, 빈 명령, 중복, ${HOME}', () => {
  assert.deepEqual(pathsInCommand('ls 2>/dev/null &>/tmp/o ${HOME}/a /tmp/o', '/w', O), ['/dev/null', '/tmp/o', '/h/a']);
  assert.deepEqual(pathsInCommand('', '/w', O), []);
});
test('pathsInCommand: 이스케이프된 공백은 한 낱말', () => {
  assert.deepEqual(pathsInCommand('touch my\\ dir/x', '/w', O), ['/w/my dir/x']);
});

test('pathsInCommand: 백슬래시 줄 잇기는 낱말 구분(posix)', () => {
  assert.deepEqual(pathsInCommand('cat a \\\n/tmp/x', '/w', O), ['/tmp/x']);
  assert.deepEqual(pathsInCommand('cp "a\\\nb" /d/b', '/w', O), ['/d/b']);
});
test('pathsInCommand: heredoc 본문은 건너뛰고 같은 줄 리다이렉트와 뒤 명령은 찾는다', () => {
  assert.deepEqual(pathsInCommand("cat <<EOF > a/b.txt\ndon't\nEOF\ncp x/y z/w", '/w', O), ['/w/a/b.txt', '/w/x/y', '/w/z/w']);
  assert.deepEqual(pathsInCommand("cat <<-'E' >o/p\n\t\"q/r\nE\n\tx/s", '/w', O), ['/w/o/p', '/w/x/s']);
  assert.deepEqual(pathsInCommand("cat <<<'a/b' >c/d", '/w', O), ['/w/a/b', '/w/c/d']);
  assert.deepEqual(pathsInCommand("cat <<E >a/b\nbody it's", '/w', O), ['/w/a/b']);
});

const line = (msg) => `${'0'.repeat(40)} ${'1'.repeat(40)} A <a@b> 1700000000 +0900\t${msg}\n`;
test('classifyReflog: 커밋만 있으면 commit, 다른 git 명령이 하나라도 있으면 other', () => {
  assert.equal(classifyReflog(''), 'none');
  assert.equal(classifyReflog(line('commit: x') + line('commit (amend): y') + line('commit (initial): z')), 'commit');
  for (const m of ['pull: Fast-forward', 'reset: moving to HEAD', 'checkout: moving from a to b', 'merge b: Fast-forward',
    'rebase (finish): returning to refs/heads/a', 'cherry-pick: x', 'revert: Revert "x"', 'commit (merge): x']) {
    assert.equal(classifyReflog(line('commit: x') + line(m)), 'other', m);
  }
});

// ── 2부: 명령 전후 비교. 명령은 테스트가 직접 흉내 내고(파일 쓰기·git), 명령 글자는 경로 찾기에만 쓰인다
const dirs = [];
test.afterEach(() => {
  for (const d of dirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch { /* 못 지워도 테스트 실패는 아니다 */ }
  }
});
function tmp() {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'alv-bash-'))); // git이 돌려주는 모양
  dirs.push(d);
  return d;
}
const git = (r, ...args) => execFileSync('git', ['-C', r, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (r, rel, text) => fs.writeFileSync(path.join(r, rel), text);
const read = (r, rel) => fs.readFileSync(path.join(r, rel), 'utf8');
/** 임시 레포: user 설정, 줄 끝 변환 끔(Windows CI에서도 쓴 그대로), a.txt='a\n' 커밋 */
function repo({ commit = true } = {}) {
  const r = tmp();
  git(r, 'init', '-q');
  // git config 세 번(git 실행마다 수십 ms) 대신 이 레포의 설정 파일에 바로 더한다
  fs.appendFileSync(path.join(r, '.git', 'config'), '[user]\n\temail = a@example.com\n\tname = A\n[core]\n\tautocrlf = false\n');
  if (commit) { put(r, 'a.txt', 'a\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'init'); }
  return r;
}
const post = (snap) => changesAfter(JSON.parse(JSON.stringify(snap))); // 훅은 스냅숏을 파일로 넘긴다
const ch = (file, before, after) => ({ file, before, after });

test('sed처럼 추적 파일을 고치면 전·후가 나온다', () => {
  const r = repo(); const snap = takeBefore({ command: `sed -i '' s/a/b/ a.txt`, cwd: r, trusted: [r] });
  fs.writeFileSync(path.join(r, 'a.txt'), 'b\n');
  assert.deepEqual(changesAfter(snap), [{ file: path.join(r, 'a.txt'), before: 'a\n', after: 'b\n' }]);
});

test('새 파일은 전이 빈 글, 지운 파일·바이너리·무시 파일은 빠진다', () => {
  const r = repo();
  put(r, '.gitignore', 'ign.txt\n'); put(r, 'd.txt', 'd\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'more');
  const snap = takeBefore({ command: 'printf n > ./new.txt; rm ./d.txt; printf x > ./bin.dat ./ign.txt', cwd: r, trusted: [r] });
  put(r, 'new.txt', 'n\n'); fs.rmSync(path.join(r, 'd.txt')); put(r, 'bin.dat', 'x\0y'); put(r, 'ign.txt', 'i\n');
  fs.mkdirSync(path.join(r, 'sub')); put(r, 'sub/s.txt', 's\n'); // 새 폴더 속 새 파일도 하나씩
  assert.deepEqual(post(snap), [ch(path.join(r, 'new.txt'), '', 'n\n'), ch(path.join(r, 'sub', 's.txt'), '', 's\n')]);
});

test('명령 전에 이미 고쳐져 있던 파일: 명령이 안 건드리면 빠지고, 건드리면 그때 내용이 전', () => {
  const r = repo();
  put(r, 'c.txt', 'c\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'c');
  put(r, 'a.txt', 'a1\n'); put(r, 'c.txt', 'c1\n'); put(r, 'u.txt', 'u1\n'); // 명령 전의 수정·새 파일
  const snap = takeBefore({ command: 'npm run fmt', cwd: r, trusted: [r] });
  put(r, 'c.txt', 'c22\n'); put(r, 'u.txt', 'u22\n'); // 크기도 바꾼다(리눅스 수정 시각은 몇 ms 단위)
  assert.deepEqual(post(snap), [ch(path.join(r, 'c.txt'), 'c1\n', 'c22\n'), ch(path.join(r, 'u.txt'), 'u1\n', 'u22\n')]);
});

test('고치고 커밋까지 한 명령은 보인다', () => {
  const r = repo();
  const snap = takeBefore({ command: `sed -i '' s/a/b/ a.txt && git commit -qam x`, cwd: r, trusted: [r] });
  put(r, 'a.txt', 'b\n'); git(r, 'commit', '-qam', 'x');
  assert.deepEqual(post(snap), [ch(path.join(r, 'a.txt'), 'a\n', 'b\n')]);
});

test('git 명령이 바꾼 레포는 통째로 빠진다', () => {
  const cases = [
    ['reset --hard', (r) => git(r, 'reset', '-q', '--hard')], // 같은 HEAD, 고쳐 둔 파일 되돌림
    ['checkout -b, switch', (r) => { git(r, 'checkout', '-qb', 'x'); git(r, 'switch', '-qf', 'o'); }],
    ['stash', (r) => git(r, 'stash', '-q')],
    ['stash pop', (r) => git(r, 'stash', 'pop', '-q'), (r) => git(r, 'stash', '-q')],
  ];
  for (const [name, run, prepare] of cases) {
    const r = repo();
    git(r, 'checkout', '-qb', 'o'); put(r, 'a.txt', 'o\n'); git(r, 'commit', '-qam', 'o'); git(r, 'checkout', '-q', '-');
    put(r, 'a.txt', 'mm\n');
    if (prepare) prepare(r);
    const was = read(r, 'a.txt');
    const snap = takeBefore({ command: `git ${name}`, cwd: r, trusted: [r] });
    run(r);
    assert.notEqual(read(r, 'a.txt'), was, name); // git이 파일을 바꿨다
    assert.deepEqual(post(snap), [], name);
  }
});

test('sed와 git reset이 한 명령이면 그 레포는 빠지지만 다른 레포 수정은 남는다', () => {
  const a = repo(); const b = repo();
  put(a, 'a.txt', 'mm\n');
  const snap = takeBefore({ command: `git reset -q --hard && sed -i '' s/a/b/ a.txt && printf x > "${path.join(b, 'n.txt')}"`, cwd: a, trusted: [a, b] });
  assert.deepEqual(snap.repos.map((x) => x.root), [a, b]);
  git(a, 'reset', '-q', '--hard'); put(a, 'a.txt', 'b\n'); put(b, 'n.txt', 'x');
  assert.deepEqual(post(snap), [ch(path.join(b, 'n.txt'), '', 'x')]);
});

test('cwd가 git이 아니면 명령에 직접 나온 파일만 본다', () => {
  const d = tmp();
  assert.deepEqual(takeBefore({ command: '', cwd: d, at: 5 }), { v: 1, at: 5, cwd: d, repos: [], loose: {} });
  put(d, 'old.txt', 'o\n'); put(d, 'keep.txt', 'k\n');
  const snap = takeBefore({ command: 'printf x > ./n.txt && sed -i "" s/o/p/ ./old.txt ./keep.txt && touch other.txt', cwd: d, trusted: [d] });
  assert.deepEqual(Object.keys(snap.loose), ['n.txt', 'old.txt', 'keep.txt'].map((f) => path.join(d, f)));
  put(d, 'n.txt', 'x'); put(d, 'old.txt', 'pp\n'); put(d, 'other.txt', 'z');
  assert.deepEqual(post(snap), [ch(path.join(d, 'n.txt'), '', 'x'), ch(path.join(d, 'old.txt'), 'o\n', 'pp\n')]);
});

test('명령 글자의 다른 레포도 본다(cd B && sed …)', () => {
  const a = repo(); const b = repo();
  const snap = takeBefore({ command: `cd "${b}" && sed -i '' s/a/b/ a.txt`, cwd: a, trusted: [a, b] });
  put(b, 'a.txt', 'b\n');
  assert.deepEqual(post(snap), [ch(path.join(b, 'a.txt'), 'a\n', 'b\n')]);
});

test('관련 레포는 6개까지', () => {
  const rs = Array.from({ length: 7 }, () => repo({ commit: false }));
  const snap = takeBefore({ command: `ls ${rs.slice(1).map((r) => `"${r}"`).join(' ')}`, cwd: rs[0], trusted: rs });
  assert.equal(MAX_REPOS, 6);
  assert.deepEqual(snap.repos.map((x) => x.root), rs.slice(0, 6));
});

test('256 KiB 넘게 고쳐져 있던 파일은 전이 null', () => {
  const r = repo();
  const big = 'x'.repeat(MAX_FILE_BYTES) + '\n';
  put(r, 'a.txt', 'a1\n'); put(r, 'big.txt', big); put(r, 'big2.txt', big);
  const snap = takeBefore({ command: 'gen', cwd: r, trusted: [r] });
  const { files } = snap.repos[0];
  assert.equal(files['a.txt'].text, 'a1\n');
  assert.equal(files['big.txt'].text, null);
  assert.equal(files['big.txt'].size, MAX_FILE_BYTES + 1);
  put(r, 'big.txt', big + 'y\n'); // big2.txt는 그대로: 내용이 없어도 크기·수정 시각으로 빠진다
  assert.deepEqual(post(snap), [ch(path.join(r, 'big.txt'), null, big + 'y\n')]);
});

test('내용은 스냅숏 전체에서 4 MiB까지', () => {
  const r = repo();
  const n = MAX_TOTAL_BYTES / MAX_FILE_BYTES; // 꽉 차는 개수
  const name = (i) => `f${String(i).padStart(2, '0')}.txt`;
  for (let i = 0; i <= n; i++) put(r, name(i), 'x'.repeat(MAX_FILE_BYTES));
  const { files } = takeBefore({ command: 'gen', cwd: r, trusted: [r] }).repos[0];
  for (let i = 0; i < n; i++) assert.equal(files[name(i)].text.length, MAX_FILE_BYTES, name(i));
  assert.equal(files[name(n)].text, null);
});

test('worktree 카드: sed는 보이고 stash는 빠진다', () => {
  const r = repo();
  const wt = path.join(tmp(), 'wt');
  git(r, 'worktree', 'add', '-q', '-b', 'w', wt);
  let snap = takeBefore({ command: `sed -i '' s/a/b/ a.txt`, cwd: wt, trusted: [wt] });
  const [w] = snap.repos;
  assert.equal(w.root, wt);
  assert.equal(w.commonDir, path.join(r, '.git'));
  assert.equal(w.gitDir, path.join(r, '.git', 'worktrees', 'wt')); // logs/HEAD는 여기, logs/refs/stash는 commonDir
  put(wt, 'a.txt', 'b\n');
  assert.deepEqual(post(snap), [ch(path.join(wt, 'a.txt'), 'a\n', 'b\n')]);

  snap = takeBefore({ command: 'git stash', cwd: wt, trusted: [wt] });
  git(wt, 'stash', '-q');
  assert.equal(read(wt, 'a.txt'), 'a\n');
  assert.deepEqual(post(snap), []);

  snap = takeBefore({ command: 'git stash pop', cwd: wt, trusted: [wt] }); // logs/HEAD엔 흔적이 없다 → commonDir의 stash 기록으로 안다
  git(wt, 'stash', 'pop', '-q');
  assert.equal(read(wt, 'a.txt'), 'b\n');
  assert.deepEqual(post(snap), []);

  snap = takeBefore({ command: 'git reset --hard', cwd: wt, trusted: [wt] }); // 이 worktree의 logs/HEAD에만 남는다
  git(wt, 'reset', '-q', '--hard');
  assert.equal(read(wt, 'a.txt'), 'a\n');
  assert.deepEqual(post(snap), []);
});

test('cwd가 레포 하위 폴더면 git-dir·common-dir를 그 폴더 기준으로 푼다', () => {
  const r = repo();
  fs.mkdirSync(path.join(r, 'sub'));
  const [x] = takeBefore({ command: 'ls', cwd: path.join(r, 'sub'), trusted: [r] }).repos; // 여기서 git은 common-dir를 '../.git'으로 준다
  assert.deepEqual([x.root, x.gitDir, x.commonDir], [r, path.join(r, '.git'), path.join(r, '.git')]);
});

test('커밋이 없는 레포에서도 새 파일이 보인다', () => {
  const r = repo({ commit: false });
  put(r, 'u.txt', 'u1\n');
  const snap = takeBefore({ command: 'printf x > n.txt', cwd: r, trusted: [r] });
  assert.deepEqual(snap.repos.map((x) => [x.root, x.head]), [[r, null]]);
  put(r, 'n.txt', 'x'); put(r, 'u.txt', 'u22\n');
  assert.deepEqual(post(snap), [ch(path.join(r, 'n.txt'), '', 'x'), ch(path.join(r, 'u.txt'), 'u1\n', 'u22\n')]);
});

test('이름 바꾸기 항목이 있어도 다음 항목을 읽는다', () => {
  const r = repo();
  put(r, 'c.txt', 'c\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'c');
  git(r, 'mv', 'a.txt', 'b.txt'); put(r, 'c.txt', 'c1\n'); // status -z: 'R  b.txt\0a.txt\0 M c.txt\0'
  const snap = takeBefore({ command: 'fmt', cwd: r, trusted: [r] });
  assert.deepEqual(Object.keys(snap.repos[0].files).sort(), ['b.txt', 'c.txt']);
  put(r, 'c.txt', 'c22\n');
  assert.deepEqual(post(snap), [ch(path.join(r, 'c.txt'), 'c1\n', 'c22\n')]);
});

test('없는 cwd·지워진 레포·git 없음·이상한 스냅숏에도 던지지 않는다', () => {
  assert.deepEqual(takeBefore({ command: 'x ./y /z/w', cwd: path.join(os.tmpdir(), 'alv-bash-none', 'z') }).repos, []);
  assert.deepEqual(takeBefore({}).repos, []);
  for (const bad of [null, undefined, {}, { v: 1 }, { v: 1, repos: [{}, null], loose: { '': null, x: {} } }]) {
    assert.deepEqual(changesAfter(bad), []);
  }
  const r = repo();
  const snap = takeBefore({ command: 'x', cwd: r, trusted: [r] });
  fs.rmSync(r, { recursive: true, force: true });
  assert.deepEqual(post(snap), []);

  const d = tmp(); // git이 없으면 명령에 직접 나온 파일만
  const old = process.env.PATH;
  process.env.PATH = '';
  try {
    const s = takeBefore({ command: 'printf x > ./n.txt', cwd: d, trusted: [d] });
    put(d, 'n.txt', 'x');
    assert.deepEqual(post(s), [ch(path.join(d, 'n.txt'), '', 'x')]);
  } finally { process.env.PATH = old; }
});

// ── 고침 1회차: git 횟수, 믿음 규칙, 스냅숏 검사, CRLF, 작은 것들 ──
const gitCalls = (spy) => spy.mock.calls.filter((c) => c.arguments[0] === 'git').map((c) => c.arguments[1]);
const sub = (args) => args[3]; // ['--no-optional-locks', '-C', 폴더, 하위 명령, …]

test('명령 전에 깨끗했던 파일 100개를 고쳐도 git은 status와 cat-file 한 번씩', (t) => {
  const r = repo();
  const names = Array.from({ length: 100 }, (_, i) => `f${String(i).padStart(3, '0')}.txt`);
  for (const n of names) put(r, n, `${n}\n`);
  git(r, 'add', '-A'); git(r, 'commit', '-qm', 'many');
  const snap = takeBefore({ command: 'fmt', cwd: r, trusted: [r] });
  for (const n of names) put(r, n, `${n} changed\n`);
  const spy = t.mock.method(cp, 'execFileSync');
  const changes = post(snap);
  assert.deepEqual(gitCalls(spy).map(sub), ['status', 'cat-file']);
  assert.deepEqual(changes, names.map((n) => ch(path.join(r, n), `${n}\n`, `${n} changed\n`)));
});

test('cat-file 한 번: 상한을 넘는 전은 null, 그 뒤 파일과 그때 없던 파일도 맞게 읽는다', () => {
  const r = repo();
  const big = 'x'.repeat(MAX_FILE_BYTES) + '\n';
  put(r, 'big.txt', big); put(r, 'c.txt', 'c\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'big');
  const snap = takeBefore({ command: 'fmt', cwd: r, trusted: [r] });
  put(r, 'big.txt', big + 'y\n'); put(r, 'c.txt', 'c22\n'); put(r, 'n.txt', 'n\n');
  assert.deepEqual(post(snap), [
    ch(path.join(r, 'big.txt'), null, big + 'y\n'), ch(path.join(r, 'c.txt'), 'c\n', 'c22\n'), ch(path.join(r, 'n.txt'), '', 'n\n'),
  ]);
});

test('믿지 않는 레포: git 없이 명령에 나온 파일만 본다', (t) => {
  const r = repo();
  put(r, 'c.txt', 'c\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'c');
  for (const trusted of [undefined, [], [tmp()]]) { // 기본값, 빈 목록, 다른 워크스페이스
    const spy = t.mock.method(cp, 'execFileSync');
    const snap = takeBefore({ command: `sed -i '' s/a/b/ ./a.txt`, cwd: r, trusted });
    put(r, 'a.txt', 'bb\n'); put(r, 'c.txt', 'c22\n'); // loose는 크기·시각으로 거르니 크기도 바꾼다. c.txt는 명령에 없다
    const changes = post(snap);
    assert.deepEqual(gitCalls(spy), [], String(trusted));
    assert.deepEqual(snap.repos, []);
    assert.deepEqual(changes, [ch(path.join(r, 'a.txt'), 'a\n', 'bb\n')]);
    spy.mock.restore();
    git(r, 'checkout', '-q', '--', '.');
  }
});

test('믿는 워크스페이스 안에 따로 놓인 레포는 믿지 않는다', (t) => {
  const w = repo();
  const inner = path.join(w, 'sub');
  fs.mkdirSync(inner);
  git(inner, 'init', '-q');
  fs.appendFileSync(path.join(inner, '.git', 'config'), '[user]\n\temail = a@example.com\n\tname = A\n[core]\n\tautocrlf = false\n');
  put(inner, 's.txt', 's\n'); put(inner, 'u.txt', 'u\n'); git(inner, 'add', '-A'); git(inner, 'commit', '-qm', 'i');
  const spy = t.mock.method(cp, 'execFileSync');
  const snap = takeBefore({ command: `sed -i '' s/s/t/ ./sub/s.txt`, cwd: w, trusted: [w] });
  put(inner, 's.txt', 'tt\n'); put(inner, 'u.txt', 'u22\n'); // u.txt는 명령에 없다
  const changes = post(snap);
  assert.deepEqual(snap.repos.map((x) => x.root), [w]);
  assert.deepEqual(Object.keys(snap.loose), [path.join(inner, 's.txt')]);
  // 안쪽 레포에서는 rev-parse(워크스페이스 안이라 허용)만, status·diff·cat-file은 없다
  assert.deepEqual(gitCalls(spy).filter((a) => a[2] === inner).map(sub), ['rev-parse']);
  assert.deepEqual(changes, [ch(path.join(inner, 's.txt'), 's\n', 'tt\n')]);
});

/** 레포 r 안에 폴더 pkg(파일 p.txt)와 최상위 c.txt를 커밋해 둔다 */
function repoWithPkg() {
  const r = repo();
  put(r, 'c.txt', 'c\n'); fs.mkdirSync(path.join(r, 'pkg')); put(r, 'pkg/p.txt', 'p\n');
  git(r, 'add', '-A'); git(r, 'commit', '-qm', 'pkg');
  return r;
}

test('워크스페이스가 레포의 하위 폴더면 그 폴더만 git으로 보고, 밖은 명령에 나온 파일만', (t) => {
  const r = repoWithPkg();
  const w = path.join(r, 'pkg');
  const spy = t.mock.method(cp, 'execFileSync');
  const snap = takeBefore({ command: `sed -i '' s/a/b/ ../a.txt`, cwd: w, trusted: [w] });
  assert.deepEqual(snap.repos.map((x) => [x.root, x.scope]), [[r, ['pkg']]]);
  assert.deepEqual(Object.keys(snap.loose), [path.join(r, 'a.txt')]); // 범위 밖이라 직접 본다
  put(r, 'pkg/p.txt', 'p22\n'); put(r, 'a.txt', 'bb\n'); put(r, 'c.txt', 'c22\n'); // c.txt: 범위 밖, 명령에 없다
  assert.deepEqual(post(snap), [ch(path.join(w, 'p.txt'), 'p\n', 'p22\n'), ch(path.join(r, 'a.txt'), 'a\n', 'bb\n')]);
  const statuses = gitCalls(spy).filter((a) => sub(a) === 'status');
  assert.equal(statuses.length, 2);
  for (const args of statuses) assert.deepEqual(args.slice(-2), ['--', ':(literal)pkg']);
});

test('범위가 있으면 커밋 비교(diff)에도 그 범위만 준다', (t) => {
  const r = repoWithPkg();
  const w = path.join(r, 'pkg');
  const snap = takeBefore({ command: 'git commit -qam x', cwd: w, trusted: [w] });
  put(r, 'pkg/p.txt', 'p22\n'); put(r, 'c.txt', 'c22\n'); git(r, 'commit', '-qam', 'x');
  const spy = t.mock.method(cp, 'execFileSync');
  assert.deepEqual(post(snap), [ch(path.join(w, 'p.txt'), 'p\n', 'p22\n')]);
  const [diff] = gitCalls(spy).filter((a) => sub(a) === 'diff');
  assert.deepEqual(diff.slice(-2), ['--', ':(literal)pkg']);
});

test('워크스페이스 하나가 레포 최상위면 레포 전체를 본다', () => {
  const r = repoWithPkg();
  const w = path.join(r, 'pkg');
  const snap = takeBefore({ command: 'fmt', cwd: w, trusted: [w, r] });
  assert.equal(snap.repos[0].scope, null);
  put(r, 'c.txt', 'c22\n');
  assert.deepEqual(post(snap), [ch(path.join(r, 'c.txt'), 'c\n', 'c22\n')]);
});

test('범위 폴더 이름의 [ ]는 글롭이 아니라 글자 그대로 맞춘다', () => {
  const r = repo();
  const w = path.join(r, 'w[1]');
  fs.mkdirSync(w); put(r, 'w[1]/t.txt', 't\n'); put(r, 'w1', 'f\n'); // 글롭 w[1]이면 최상위 파일 w1도 걸린다
  git(r, 'add', '-A'); git(r, 'commit', '-qm', 'w');
  put(r, 'w[1]/t.txt', 't1\n'); put(r, 'w1', 'f1\n'); // 둘 다 명령 전에 고쳐져 있다
  const snap = takeBefore({ command: 'fmt', cwd: w, trusted: [w] });
  assert.deepEqual(snap.repos[0].scope, ['w[1]']);
  assert.deepEqual(Object.keys(snap.repos[0].files), ['w[1]/t.txt']);
  put(r, 'w[1]/t.txt', 't22\n'); put(r, 'w1', 'f22\n');
  assert.deepEqual(post(snap), [ch(path.join(w, 't.txt'), 't1\n', 't22\n')]);
});

test('고친 범위(..·.·글자 아님·빈 목록)면 그 레포는 git 없이 건너뛴다', (t) => {
  const r = repoWithPkg();
  const w = path.join(r, 'pkg');
  const base = JSON.stringify(takeBefore({ command: 'fmt', cwd: w, trusted: [w] }));
  put(r, 'pkg/p.txt', 'p22\n'); put(r, 'c.txt', 'c22\n');
  assert.deepEqual(changesAfter(JSON.parse(base)), [ch(path.join(w, 'p.txt'), 'p\n', 'p22\n')]); // 고치지 않은 스냅숏
  const outside = JSON.parse(base); // 범위 밖 후보를 끼워 넣어도 빠진다
  outside.repos[0].files['c.txt'] = { exists: true, size: 0, mtimeMs: 0, text: 'old\n' };
  assert.deepEqual(changesAfter(outside), [ch(path.join(w, 'p.txt'), 'p\n', 'p22\n')]);
  for (const scope of [['pkg', '..'], ['../x'], ['.'], ['pkg/./x'], [5], [], 'pkg', undefined]) {
    const snap = JSON.parse(base);
    snap.repos[0].scope = scope;
    const spy = t.mock.method(cp, 'execFileSync');
    assert.deepEqual(changesAfter(snap), [], JSON.stringify(scope));
    assert.deepEqual(gitCalls(spy), [], JSON.stringify(scope));
    spy.mock.restore();
  }
});

test('고친 스냅숏: 옵션 같은 head는 git에 넘기지 않고, 레포 밖·상대 경로는 읽지 않는다', (t) => {
  const r = repo();
  const other = tmp();
  const evil = path.join(other, 'evil.txt');
  put(other, 'x.txt', 'x\n');
  const snap = JSON.parse(JSON.stringify(takeBefore({ command: 'x', cwd: r, trusted: [r] })));
  snap.repos[0].head = `--output=${evil}`;
  const out = { exists: true, size: 0, mtimeMs: 0, text: 'before\n' }; // 검사가 없으면 바뀐 파일로 나온다
  snap.repos[0].files[path.relative(r, path.join(other, 'x.txt')).split(path.sep).join('/')] = out; // '../…/x.txt'
  snap.repos[0].files[path.join(other, 'x.txt')] = out; // 절대 경로
  snap.loose['x.txt'] = out; // 상대 loose 경로
  put(r, 'a.txt', 'b\n'); git(r, 'commit', '-qam', 'x'); // 커밋: 검사가 없으면 diff <head> HEAD가 돈다
  put(r, 'n.txt', 'n\n');
  const spy = t.mock.method(cp, 'execFileSync');
  const changes = changesAfter(snap);
  assert.equal(fs.existsSync(evil), false);
  for (const args of gitCalls(spy)) assert.ok(args.slice(3).every((a) => !a.includes('--output')), args.join(' '));
  assert.deepEqual(changes, [ch(path.join(r, 'n.txt'), '', 'n\n')]); // head 없음으로 본다
});

test('줄 끝만 CRLF로 바뀐 파일은 빠지고, 내용이 바뀌면 읽은 그대로 싣는다', () => {
  const r = repo();
  put(r, 'c.txt', 'c\n'); put(r, 'd.txt', 'd\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'cd');
  put(r, 'd.txt', 'd1\n');
  const snap = takeBefore({ command: 'fmt', cwd: r, trusted: [r] });
  put(r, 'a.txt', 'a\r\n'); put(r, 'c.txt', 'c2\r\n'); put(r, 'd.txt', 'd1\r\n');
  assert.deepEqual(post(snap), [ch(path.join(r, 'c.txt'), 'c\n', 'c2\r\n')]);
});

test('__proto__라는 파일도 여느 파일과 같다', () => {
  const r = repo();
  put(r, '__proto__', 'p1\n');
  const snap = takeBefore({ command: 'fmt', cwd: r, trusted: [r] });
  assert.deepEqual(Object.keys(snap.repos[0].files), ['__proto__']);
  put(r, '__proto__', 'p22\n');
  assert.deepEqual(post(snap), [ch(path.join(r, '__proto__'), 'p1\n', 'p22\n')]);
});

test('합계 상한(4 MiB)보다 큰 파일은 읽지 않고 빠진다', () => {
  const r = repo();
  const snap = takeBefore({ command: 'printf x > ./huge.txt', cwd: r, trusted: [r] });
  put(r, 'huge.txt', 'x'.repeat(MAX_TOTAL_BYTES + 1)); put(r, 'n.txt', 'n\n');
  assert.deepEqual(post(snap), [ch(path.join(r, 'n.txt'), '', 'n\n')]);
});

test('git은 모두 GIT_NO_LAZY_FETCH=1로, 커밋 비교는 --no-renames로 부른다', (t) => {
  const r = repo();
  const spy = t.mock.method(cp, 'execFileSync');
  const snap = takeBefore({ command: 'x', cwd: r, trusted: [r] });
  put(r, 'a.txt', 'b\n'); git(r, 'commit', '-qam', 'x');
  assert.deepEqual(post(snap), [ch(path.join(r, 'a.txt'), 'a\n', 'b\n')]);
  const calls = spy.mock.calls.filter((c) => c.arguments[0] === 'git');
  assert.deepEqual(calls.map((c) => sub(c.arguments[1])), ['rev-parse', 'status', 'diff', 'status', 'cat-file']);
  for (const c of calls) assert.equal(c.arguments[2].env.GIT_NO_LAZY_FETCH, '1');
  assert.ok(calls[2].arguments[1].includes('--no-renames'));
});

// ── 고침 2회차 ──
test('워크스페이스 폴더 이름이 NFD(macOS Finder 한글)여도 범위 안 수정이 보인다', () => {
  const r = repo();
  const w = path.join(r, '프로젝트'.normalize('NFD')); // macOS git은 이 안의 경로를 NFC로 준다
  fs.mkdirSync(w); put(w, 'x.txt', 'a\n'); put(w, 'y.txt', 'y\n');
  git(r, 'add', '-A'); git(r, 'commit', '-qm', 'w');
  const real = fs.realpathSync.native(w);
  const nfc = (c) => ({ ...c, file: c.file.normalize('NFC') }); // 내는 경로는 git·파일 시스템이 준 꼴 그대로
  for (const trusted of [[real], [real.normalize('NFC')]]) { // Orca 목록이 어느 꼴이어도
    const snap = takeBefore({ command: `sed -i '' s/a/b/ ./x.txt`, cwd: real, trusted });
    assert.deepEqual(snap.repos.map((x) => x.root), [r]);
    assert.deepEqual(snap.loose, {}); // 이름이 나온 x.txt도 범위 안(레포 쪽)으로 본다
    put(w, 'x.txt', 'bb\n'); put(w, 'y.txt', 'yy\n');
    assert.deepEqual(post(snap).map(nfc), [ch(path.join(w, 'x.txt'), 'a\n', 'bb\n'), ch(path.join(w, 'y.txt'), 'y\n', 'yy\n')].map(nfc));
    git(r, 'checkout', '-q', '--', '.');
  }
  const snap = JSON.parse(JSON.stringify(takeBefore({ command: 'fmt', cwd: real, trusted: [real] })));
  snap.repos[0].scope = snap.repos[0].scope.map((s) => s.normalize('NFD')); // 범위가 NFD로 적혀 있어도 git의 rel과 맞춘다
  put(w, 'y.txt', 'yyy\n');
  assert.deepEqual(post(snap).map(nfc), [ch(path.join(w, 'y.txt'), 'y\n', 'yyy\n')].map(nfc));
});

/** 디스크의 폴더 이름표(dev:ino, bigint라 NTFS 64비트 번호도 반올림 없이). 없으면 null */
function fileId(p) {
  try { const s = fs.statSync(p, { bigint: true }); return `${s.dev}:${s.ino}`; } catch { return null; }
}

test('NFC로 받은 워크스페이스와 이름만 NFD로 다른 딴 폴더(딴 레포)는 믿지 않는다', (t) => {
  const base = tmp();
  const good = path.join(base, '프로젝트'.normalize('NFC'));
  const evil = path.join(base, '프로젝트'.normalize('NFD'));
  fs.mkdirSync(good);
  try { fs.mkdirSync(evil); } catch { /* APFS 등: 같은 이름이라 이미 있다 */ }
  if (fileId(good) === fileId(evil)) {
    t.skip('이 파일 시스템은 NFC·NFD 이름을 같은 폴더로 본다(macOS APFS)');
    return;
  }
  git(evil, 'init', '-q'); // 리눅스 ext4·NTFS: 이름만 정규화가 다른 딴 폴더에 남의 레포
  put(evil, 'x.txt', 'a\n');
  const spy = t.mock.method(cp, 'execFileSync');
  const snap = takeBefore({ command: `sed -i '' s/a/b/ ./x.txt`, cwd: evil, trusted: [good] });
  assert.deepEqual(gitCalls(spy), []); // 승인 전에 남의 레포에서 git을 돌리지 않는다
  assert.deepEqual(snap.repos, []);
  assert.deepEqual(Object.keys(snap.loose), [path.join(evil, 'x.txt')]); // 이름이 나온 파일만 직접 본다
});

test('이름이 \\r로 끝나는 파일은 전을 cat-file에 묻지 않고 null', { skip: process.platform === 'win32' && 'Windows는 이름에 \\r를 못 쓴다' }, () => {
  const r = repo();
  put(r, 'cr', 'one\n'); put(r, 'cr\r', 'two\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'cr'); // cat-file은 줄 끝 \r를 떼어 cr로 읽는다
  const snap = takeBefore({ command: 'fmt', cwd: r, trusted: [r] });
  put(r, 'cr', 'one1\n'); put(r, 'cr\r', 'two2\n');
  assert.deepEqual(post(snap), [ch(path.join(r, 'cr'), 'one\n', 'one1\n'), ch(path.join(r, 'cr\r'), null, 'two2\n')]);
});

test('사용자 환경의 GIT_*_PATHSPECS는 git에 넘기지 않는다(범위 pathspec이 깨지지 않게)', () => {
  const r = repoWithPkg();
  const w = path.join(r, 'pkg');
  for (const name of ['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS']) {
    const old = process.env[name];
    process.env[name] = '1';
    try {
      const snap = takeBefore({ command: 'fmt', cwd: w, trusted: [w] });
      put(r, 'pkg/p.txt', 'p22\n');
      assert.deepEqual(post(snap), [ch(path.join(w, 'p.txt'), 'p\n', 'p22\n')], name);
    } finally {
      if (old === undefined) delete process.env[name]; else process.env[name] = old;
    }
    git(r, 'checkout', '-q', '--', '.');
  }
});

// ── 고침 4회차: 믿음 판단은 조각마다 글자 그대로(드라이브 글자만 예외), changesAfter도 믿는 레포만 ──
const { _within: within } = require('../lib/bash-edits');

test('within(win32): 대소문자·KELVIN SIGN·ß/ẞ만 다른 이름은 디스크에서 같은 폴더가 아니면 밖이다', () => {
  const X = 'C:\\alv-none'; // 없는 폴더: 디스크에서 같은 폴더인지 확인할 수 없다
  for (const [root, p] of [
    [`${X}\\K`, `${X}\\\u212A\\x`], // toLowerCase()로는 둘 다 k
    [`${X}\\ß`, `${X}\\ẞ\\x`],
    [`${X}\\Proj`, `${X}\\proj\\x`], [`${X}\\Proj`, `${X}\\proj`],
    ['c:\\alv-none\\W', `${X}\\w`], // 드라이브 글자 밖은 접지 않는다
    ['\\\\srv\\share\\w', '\\\\SRV\\share\\w\\x'], // UNC 서버 이름도 글자 그대로
    [`${X}\\w`, `${X}\\wx`], [`${X}\\w\\x`, `${X}\\w`], ['D:\\alv-none', X],
  ]) assert.equal(within(root, p, 'win32'), false, `${root} ⊇ ${p}`);
  for (const [root, p] of [
    [`${X}\\Proj`, `${X}\\Proj`], [`${X}\\Proj`, `${X}\\Proj\\x\\y`],
    [`${X}\\w`, 'c:\\alv-none\\w\\x'], ['c:\\alv-none\\w', `${X}\\w`], // C:와 c:는 같다
    ['C:/alv-none/w', `${X}\\w\\x`], [`${X}\\w`, 'c:/alv-none/w/x'], // \와 / 모두 구분자
    ['\\\\srv\\share\\w', '//srv/share/w/x'],
  ]) assert.equal(within(root, p, 'win32'), true, `${root} ⊇ ${p}`);
  assert.equal(within('/alv-none/Proj', '/alv-none/proj/x', 'darwin'), false);
  assert.equal(within('/alv-none/Proj', '/alv-none/Proj/x', 'darwin'), true);
});

test('within: 실제 디스크에서 대소문자만 다른 이름은 같은 폴더일 때만 안이다(macOS APFS·NTFS는 같은 폴더)', () => {
  const base = tmp();
  const real = path.join(base, 'Proj');
  const variant = path.join(base, 'proj');
  fs.mkdirSync(real);
  const same = fileId(real) === fileId(variant);
  assert.equal(within(real, path.join(variant, 'x')), same);
  assert.equal(within(variant, real), same);
  assert.equal(within(path.join(base, 'Other'), path.join(real, 'x')), false);
});

test('대소문자만 다른 꼴로 받은 워크스페이스도 디스크에서 같은 폴더면 믿고 레포 전체를 본다', (t) => {
  const r = repo();
  const w = path.join(path.dirname(r), path.basename(r).toUpperCase());
  if (fileId(w) !== fileId(r)) { t.skip('대소문자를 가리는 파일 시스템'); return; }
  const snap = takeBefore({ command: `sed -i '' s/a/b/ a.txt`, cwd: r, trusted: [w] });
  assert.deepEqual(snap.repos.map((x) => [x.root, x.scope]), [[r, null]]);
  put(r, 'a.txt', 'b\n');
  assert.deepEqual(post(snap), [ch(path.join(r, 'a.txt'), 'a\n', 'b\n')]);
});

test('changesAfter에 trusted를 주면 믿지 않는 최상위의 레포에서는 git을 부르지 않는다', (t) => {
  const a = repo(); const b = repo(); const d = tmp();
  const snap = JSON.parse(JSON.stringify(
    takeBefore({ command: `ls "${b}"; printf x > "${path.join(d, 'n.txt')}"`, cwd: a, trusted: [a, b] })));
  assert.deepEqual(snap.repos.map((x) => x.root), [a, b]);
  put(a, 'a.txt', 'aa\n'); put(b, 'a.txt', 'bb\n'); put(d, 'n.txt', 'x');
  const [ca, cb, cn] = [ch(path.join(a, 'a.txt'), 'a\n', 'aa\n'), ch(path.join(b, 'a.txt'), 'a\n', 'bb\n'), ch(path.join(d, 'n.txt'), '', 'x')];
  const spy = t.mock.method(cp, 'execFileSync');
  for (const [trusted, want, roots] of [
    [[a], [ca, cn], [a]], [[b, tmp()], [cb, cn], [b]], [[], [cn], []], [['rel', 5, d], [cn], []],
    [null, [cn], []], // 목록이 아닌 값이면 아무 레포도 믿지 않는다
    [[a, b], [ca, cb, cn], [a, b]], [undefined, [ca, cb, cn], [a, b]], // 주지 않으면 지금처럼
  ]) {
    spy.mock.resetCalls();
    assert.deepEqual(changesAfter(snap, { trusted }), want, String(trusted));
    assert.deepEqual([...new Set(gitCalls(spy).map((x) => x[2]))], roots, String(trusted));
  }
  const evil = JSON.parse(JSON.stringify(snap)); // 고친 스냅숏: a의 기록을 믿지 않는 b로
  evil.repos = [{ ...snap.repos[1], files: snap.repos[0].files, logs: snap.repos[0].logs }];
  spy.mock.resetCalls();
  assert.deepEqual(changesAfter(evil, { trusted: [a] }), [cn]);
  assert.deepEqual(gitCalls(spy), []);
});

test('changesAfter의 trusted: 워크스페이스가 레포 하위 폴더여도 그 레포는 본다', () => {
  const r = repoWithPkg();
  const w = path.join(r, 'pkg');
  const snap = JSON.parse(JSON.stringify(takeBefore({ command: 'fmt', cwd: w, trusted: [w] })));
  put(r, 'pkg/p.txt', 'p22\n');
  assert.deepEqual(changesAfter(snap, { trusted: [w] }), [ch(path.join(w, 'p.txt'), 'p\n', 'p22\n')]);
  assert.deepEqual(changesAfter(snap, { trusted: [`${r}-other`] }), []); // 이름이 r로 시작할 뿐인 옆 폴더
});

test('pathsInCommand: /가 없어도 리다이렉트 대상은 경로, 2>&1·>&2는 아니다', () => {
  assert.deepEqual(pathsInCommand('echo b > a.txt; sed -i s/a/z/ a.txt; cat > notes.md <<EOF', '/w/ws1', O), ['/w/ws1/a.txt', '/w/ws1/s/a/z', '/w/ws1/notes.md']);
  assert.deepEqual(pathsInCommand('ls 2>&1 >&2 1>>out.log 2>err.log &>all.log <in.txt >|f.txt', '/w', O), ['/w/out.log', '/w/err.log', '/w/all.log', '/w/in.txt', '/w/f.txt']);
  assert.deepEqual(pathsInCommand('diff <(sort a) b', '/w', O), []);
});

test('takeBefore: 믿는 레포 밖 cwd에서 새 파일(>)·기존 파일 이름(sed)·heredoc 대상을 loose로 잡는다', () => {
  const d = tmp();
  put(d, 'b.txt', 'old\n');
  const snap = takeBefore({ command: 'echo b > a.txt; sed -i s/o/z/ b.txt; cat > notes.md <<EOF\nx\nEOF\nls 2>&1', cwd: d, trusted: [] });
  assert.deepEqual(Object.keys(snap.loose).map((p) => path.basename(p)).sort(), ['a.txt', 'b.txt', 'notes.md']);
  assert.equal(snap.loose[path.join(d, 'a.txt')].exists, false);
});

test('takeBefore: 믿는 레포 안 cwd에서는 맨 이름을 따로 loose로 보지 않는다', () => {
  const r = repo();
  const snap = takeBefore({ command: 'sed -i s/a/z/ a.txt', cwd: r, trusted: [r] });
  assert.deepEqual(snap.loose, {});
});
