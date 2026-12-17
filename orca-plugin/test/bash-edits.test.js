'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pathsInCommand, classifyReflog } = require('../lib/bash-edits');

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
