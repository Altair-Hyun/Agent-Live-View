// Bash 명령이 바꾼 파일 잡기.
// 1부(순수): 명령 글자에서 경로 뽑기, git 기록(reflog) 가리기.
// 2부: 명령 직전(takeBefore)과 직후(changesAfter)의 관련 레포 git status·파일 내용 비교. 레포에는 아무것도 쓰지 않는다.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const MAX_REPOS = 6;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;

const SEPARATORS = new Set([' ', '\t', '\n', '\r', ';', '&', '|', '>', '<', '(', ')']);

/** 셸 따옴표를 풀며 낱말로 끊는다. 셸 해석기가 아니라 경로 후보만 찾으면 된다. win32는 \는 경로 구분자라 이스케이프가 아니다 */
function splitWords(command, win32) {
  const words = [];
  let cur = '';
  let has = false; // '' 같은 빈 따옴표도 낱말로 센다(나중에 빈 글자라 걸러진다)
  let quote = null;
  const heredocs = []; // 같은 줄에서 연 heredoc들 { delim, dash }. 줄이 끝나면 본문을 건너뛴다
  const flush = () => { if (has && cur) words.push(cur); cur = ''; has = false; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = null; else cur += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && !win32 && command[i + 1] === '\n') i++; // 줄 잇기: 둘 다 버린다
      else if (c === '\\' && !win32 && i + 1 < command.length) cur += command[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c; has = true;
    } else if (c === '\\' && !win32 && command[i + 1] === '\n') {
      flush(); i++; // 줄 잇기는 낱말 구분
    } else if (c === '\\' && !win32 && i + 1 < command.length) {
      cur += command[++i]; has = true;
    } else if (c === '<' && command[i + 1] === '<') {
      flush();
      if (command[i + 2] === '<') { i += 2; continue; } // <<< here-string은 heredoc이 아니다
      let j = i + 2;
      const dash = command[j] === '-';
      if (dash) j++;
      while (command[j] === ' ' || command[j] === '\t') j++;
      let delim = '';
      for (; j < command.length && !SEPARATORS.has(command[j]); j++) {
        if (command[j] !== "'" && command[j] !== '"' && command[j] !== '\\') delim += command[j];
      }
      if (delim) heredocs.push({ delim, dash });
      i = j - 1;
    } else if (c === '\n' && heredocs.length) {
      flush();
      let pos = i + 1;
      for (const { delim, dash } of heredocs.splice(0)) {
        while (pos < command.length) {
          let end = command.indexOf('\n', pos);
          if (end < 0) end = command.length;
          let l = command.slice(pos, end);
          if (dash) l = l.replace(/^\t+/, '');
          pos = Math.min(end + 1, command.length);
          if (l === delim) break;
        }
      }
      i = pos - 1;
    } else if (SEPARATORS.has(c)) {
      flush();
    } else {
      cur += c; has = true;
    }
  }
  flush();
  return words;
}

/** 명령 글자에 나온 경로를 절대 경로로. 중복 없이 나온 순서. 상대 경로는 cd를 따르지 않고 cwd 기준 */
function pathsInCommand(command, cwd, { homedir = os.homedir(), platform = process.platform } = {}) {
  const win32 = platform === 'win32';
  const P = win32 ? path.win32 : path.posix;
  const out = [];
  for (let w of splitWords(String(command || ''), win32)) {
    if (w.startsWith('-')) {
      const eq = w.indexOf('=');
      if (eq < 0) continue;
      w = w.slice(eq + 1);
    }
    if (!w || w.includes('://')) continue;
    // 홈: ~, ~/…, $HOME, $HOME/…, ${HOME}, ${HOME}/… (맨몸 ~·$HOME도 홈 폴더로 푼다)
    const home = /^(?:~|\$HOME|\$\{HOME\})(?:[\\/](.*))?$/.exec(w);
    let abs;
    if (home && (home[1] !== undefined || !w.includes('/'))) {
      abs = P.resolve(homedir, home[1] || '.');
    } else {
      let x = w;
      if (win32) {
        const g = /^\/([A-Za-z])(?:\/(.*))?$/.exec(x); // /c/w/b.txt → C:\w\b.txt
        if (g) x = `${g[1].toUpperCase()}:/${g[2] || ''}`;
      }
      const looksLikePath = x.includes('/') || (win32 && (x.includes('\\') || /^[A-Za-z]:/.test(x)));
      if (!looksLikePath) continue;
      abs = P.resolve(cwd, x);
    }
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}

/** 명령 동안 .git/logs/HEAD에 새로 붙은 줄: 'none'(없음) | 'commit'(커밋만) | 'other'(pull·reset·checkout 등 하나라도) */
function classifyReflog(text) {
  const lines = String(text || '').split('\n').filter((l) => l.trim());
  if (!lines.length) return 'none';
  for (const l of lines) {
    const tab = l.indexOf('\t');
    const msg = tab < 0 ? '' : l.slice(tab + 1);
    if (!msg.startsWith('commit') || msg.startsWith('commit (merge)')) return 'other';
  }
  return 'commit';
}

// ── 2부: 명령 전후 비교 ──

// 하위 모듈 속은 다른 레포라 보지 않는다(항목이 폴더라 어차피 빠진다). 끄면 git이 하위 모듈마다 status를 돌려 느리다
const STATUS = ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all'];

/** git 한 번(셸 없음, --no-optional-locks로 index도 안 건드림). 실패면 던진다 */
function git(root, args, maxBuffer = 64 * 1024 * 1024) {
  return execFileSync('git', ['--no-optional-locks', '-C', root, ...args],
    { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, encoding: 'utf8', maxBuffer });
}
function tryGit(root, args) {
  try { return git(root, args); } catch { return null; }
}

function statOf(p) {
  try { return fs.statSync(p, { throwIfNoEntry: false }) || null; } catch { return null; }
}
const isDir = (p) => Boolean(statOf(p)?.isDirectory());
function realDir(dir) {
  try { return fs.realpathSync.native(dir); } catch { return dir; }
}
function inside(root, p) {
  const rel = path.relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** dir가 든 레포 { root, gitDir, commonDir, head }. git이 아니거나 git이 없으면 null */
function findRepo(dir) {
  let out;
  try {
    out = git(dir, ['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir', '--verify', '-q', 'HEAD']);
  } catch (e) {
    out = typeof e.stdout === 'string' ? e.stdout : ''; // 첫 커밋 전이면 HEAD만 빠지고 종료 코드 1(앞 세 줄은 나온다)
  }
  const [top, gitDir, commonDir, head] = out.split(/\r?\n/);
  if (!top || !gitDir || !commonDir) return null;
  // 최상위는 git이 준 실제 경로 그대로(Windows는 / → \). 나머지 둘은 git을 돌린 폴더 기준 상대 경로일 수 있다
  return { root: path.resolve(top), gitDir: path.resolve(dir, gitDir), commonDir: path.resolve(dir, commonDir), head: head || null };
}

/** HEAD 기록(이 worktree의 git-dir)과 stash 기록(공용 common-dir)의 크기. 없으면 -1 */
function logSizes(repo) {
  const size = (p) => statOf(p)?.size ?? -1;
  return { head: size(path.join(repo.gitDir, 'logs', 'HEAD')), stash: size(path.join(repo.commonDir, 'logs', 'refs', 'stash')) };
}

/** status --porcelain=v1 -z: 'XY 경로\0'. X나 Y가 R·C면 다음 칸은 옛 이름이라 건너뛴다 */
function statusPaths(out) {
  const parts = out.split('\0');
  const rels = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].length < 4) continue;
    rels.push(parts[i].slice(3));
    if (/[RC]/.test(parts[i].slice(0, 2))) i++;
  }
  return rels;
}

/** 명령 전 파일 하나. 내용은 파일당·스냅숏 합계 상한 안에서만(넘으면 text: null). 보통 파일이 아니면(폴더·장치) null */
function fileSnap(abs, budget) {
  const st = statOf(abs);
  if (!st) return { exists: false, text: null };
  if (!st.isFile()) return null;
  let text = null;
  if (st.size <= MAX_FILE_BYTES && st.size <= budget.left) {
    try {
      const buf = fs.readFileSync(abs);
      if (buf.length <= MAX_FILE_BYTES && buf.length <= budget.left) {
        budget.left -= buf.length;
        text = buf.toString('utf8');
      }
    } catch { /* 못 읽으면 크기·시각만 */ }
  }
  return { exists: true, size: st.size, mtimeMs: st.mtimeMs, text };
}

/**
 * 명령 직전 스냅숏(JSON으로 다른 프로세스에 넘긴다). 관련 레포: cwd의 레포가 먼저, 그다음 명령 글자의 경로 순으로 6개까지.
 * 레포 밖 경로는 폴더가 아닌 것만 loose로 직접 본다.
 */
function takeBefore({ command, cwd, at = Date.now(), homedir, platform } = {}) {
  const snap = { v: 1, at, cwd, repos: [], loose: {} };
  try {
    const found = [];
    const notRepo = new Set();
    const loose = [];
    const inRepo = (dir) => { // 이미 찾은 레포 안이면 git을 다시 부르지 않는다
      const real = realDir(dir);
      if (found.some((r) => inside(r.root, real))) return true;
      if (notRepo.has(real) || found.length >= MAX_REPOS) return false; // 6개를 넘는 레포의 파일은 loose로 직접 본다
      const repo = findRepo(dir);
      if (!repo) { notRepo.add(real); return false; }
      if (!found.some((r) => r.root === repo.root)) found.push(repo);
      return true;
    };
    if (typeof cwd === 'string' && isDir(cwd)) inRepo(cwd);
    let paths = [];
    try { paths = pathsInCommand(command, cwd, { homedir, platform }); } catch { /* cwd가 이상하면 경로 없이 */ }
    for (const p of paths) {
      const dir = isDir(p) ? p : isDir(path.dirname(p)) ? path.dirname(p) : null; // 둘 다 없으면 sed 식 같은 헛것
      if (dir && !inRepo(dir) && dir !== p) loose.push(p);
    }
    const budget = { left: MAX_TOTAL_BYTES };
    for (const repo of found) {
      const logs = logSizes(repo);
      const out = tryGit(repo.root, STATUS);
      if (out === null) continue;
      const files = {};
      for (const rel of statusPaths(out)) {
        const s = fileSnap(path.join(repo.root, rel), budget);
        if (s) files[rel] = s;
      }
      snap.repos.push({ ...repo, files, logs });
    }
    for (const p of loose) {
      const s = fileSnap(p, budget);
      if (s) snap.loose[p] = s;
    }
  } catch { /* 찾은 데까지 */ }
  return snap;
}

/** 파일의 start~end 바이트(늘어난 기록). 못 읽으면 null */
function readRange(file, start, end) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(end - start);
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, start));
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** 명령 전 HEAD의 내용(그때 깨끗했던 파일의 전). HEAD가 없거나 그때 없던 파일이면 '', 파일당 상한을 넘으면 null */
function blobAt(root, head, rel) {
  if (!head) return '';
  try { return git(root, ['show', `${head}:${rel}`], MAX_FILE_BYTES); } catch (e) { return e.code === 'ENOBUFS' ? null : ''; }
}

/** 후보 하나. 지워졌거나(보통 파일 아님), 크기·수정 시각이 전과 같거나, 전·후에 NUL이 있거나, 전 = 후면 null */
function compare(abs, pre, beforeOf) {
  const st = statOf(abs);
  if (!st || !st.isFile()) return null;
  if (pre?.exists && pre.size === st.size && pre.mtimeMs === st.mtimeMs) return null;
  let after;
  try { after = fs.readFileSync(abs, 'utf8'); } catch { return null; }
  const before = pre ? (pre.exists ? pre.text ?? null : '') : beforeOf();
  if (after.includes('\0') || before?.includes('\0') || before === after) return null;
  return { file: abs, before, after };
}

/** 레포 하나의 바뀐 파일(상대 경로 순). git 명령(커밋만 빼고)이 돌았으면 통째로 [] */
function repoChanges(repo) {
  const { root, head, files, logs: pre } = repo;
  const now = logSizes(repo);
  if (now.stash !== pre.stash || now.head < pre.head) return []; // stash·stash pop, 또는 무엇이 붙었는지 모름
  const cands = new Set(Object.keys(files));
  if (now.head > pre.head) {
    const added = readRange(path.join(repo.gitDir, 'logs', 'HEAD'), Math.max(pre.head, 0), now.head);
    const kind = added === null ? 'other' : classifyReflog(added);
    if (kind === 'other') return [];
    if (kind === 'commit' && head) { // 커밋된 파일은 status에 안 나온다
      for (const rel of (tryGit(root, ['diff', '--name-only', '-z', head, 'HEAD']) || '').split('\0')) if (rel) cands.add(rel);
    }
  }
  const out = tryGit(root, STATUS);
  if (out === null) return [];
  for (const rel of statusPaths(out)) cands.add(rel);
  const changes = [];
  for (const rel of [...cands].sort()) {
    const c = compare(path.join(root, rel), Object.hasOwn(files, rel) ? files[rel] : undefined, () => blobAt(root, head, rel));
    if (c) changes.push(c);
  }
  return changes;
}

/** 명령 직후: 바뀐 파일마다 { file, before, after }. 레포 순서대로(레포 안은 상대 경로 순), 그다음 loose */
function changesAfter(snap) {
  const out = [];
  if (!snap || snap.v !== 1) return out;
  for (const repo of Array.isArray(snap.repos) ? snap.repos : []) {
    try { out.push(...repoChanges(repo)); } catch { /* 이 레포만 건너뛴다 */ }
  }
  for (const [abs, pre] of Object.entries(snap.loose || {})) {
    if (!pre || !path.isAbsolute(abs)) continue;
    try {
      const c = compare(abs, pre, () => '');
      if (c) out.push(c);
    } catch { /* 이 파일만 건너뛴다 */ }
  }
  return out;
}

module.exports = { pathsInCommand, classifyReflog, takeBefore, changesAfter, MAX_REPOS, MAX_FILE_BYTES, MAX_TOTAL_BYTES };
