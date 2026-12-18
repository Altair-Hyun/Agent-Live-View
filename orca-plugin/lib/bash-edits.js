// Bash 명령이 바꾼 파일 잡기.
// 1부(순수): 명령 글자에서 경로 뽑기, git 기록(reflog) 가리기.
// 2부: 명령 직전(takeBefore)과 직후(changesAfter)의 관련 레포 git status·파일 내용 비교. 레포에는 아무것도 쓰지 않는다.
//      git은 Orca 워크스페이스가 든 레포에서만 부른다(Pre 훅은 사용자 승인 전에 돌고, git은 레포 설정의 프로그램을 돌릴 수 있다).
'use strict';
const cp = require('child_process'); // cp.execFileSync로 부른다(테스트가 git 호출을 센다)
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_REPOS = 6;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;

const SEPARATORS = new Set([' ', '\t', '\n', '\r', ';', '&', '|', '>', '<', '(', ')']);

/** 셸 따옴표를 풀며 낱말로 끊는다. 셸 해석기가 아니라 경로 후보만 찾으면 된다. win32는 \는 경로 구분자라 이스케이프가 아니다 */
function splitWords(command, win32) {
  return scanWords(command, win32).map((x) => x.w);
}

/** splitWords와 같되 낱말마다 { w, redir }: redir은 >·>>·>|·&>·<(앞의 fd 번호 포함) 뒤에 온 대상. >&2·2>&1 같은 복제는 대상이 아니다 */
function scanWords(command, win32) {
  const words = [];
  let pending = false; // 방금 리다이렉트 연산자를 봤다: 다음 낱말이 그 대상
  let cur = '';
  let has = false; // '' 같은 빈 따옴표도 낱말로 센다(나중에 빈 글자라 걸러진다)
  let quote = null;
  const heredocs = []; // 같은 줄에서 연 heredoc들 { delim, dash }. 줄이 끝나면 본문을 건너뛴다
  const flush = () => { if (has && cur) { words.push({ w: cur, redir: pending }); pending = false; } cur = ''; has = false; };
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
    } else if (c === '>' || c === '<') {
      if (/^\d+$/.test(cur) && cur) { cur = ''; has = false; } // 2> 의 2: fd 번호는 낱말이 아니다
      flush();
      let j = i + 1;
      if (c === '>' && (command[j] === '>' || command[j] === '|')) j++;
      const dup = command[j] === '&' && /[\d-]/.test(command[j + 1] || ''); // >&2, 2>&1, >&-
      if (dup) {
        j++;
        while (/[\d-]/.test(command[j] || '')) j++;
        pending = false;
      } else {
        let k = j;
        while (command[k] === ' ' || command[k] === '\t') k++;
        pending = command[k] !== '(' && k < command.length; // <(…)·>(…)는 프로세스 치환
      }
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
      if (c !== ' ' && c !== '\t') pending = false;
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
  for (const { w: word, redir } of scanWords(String(command || ''), win32)) {
    let w = word;
    if (redir && !/[$`*?[]/.test(w) && !w.startsWith('-')) { // 리다이렉트 대상은 /가 없어도 경로
      const abs = P.resolve(cwd, w);
      if (!out.includes(abs)) out.push(abs);
      continue;
    }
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

/**
 * /가 없는 맨 낱말(옵션·대입·글롭·셸 기호가 든 것과 리다이렉트 대상은 뺀다)을 cwd 기준 절대 경로로.
 * 믿는 레포 밖에서 `sed -i s/a/z/ b.txt`의 b.txt 같은 파일을 찾는 후보(실제 파일인지는 부르는 쪽이 본다)
 */
function bareWordsInCommand(command, cwd, { platform = process.platform } = {}) {
  const win32 = platform === 'win32';
  const P = win32 ? path.win32 : path.posix;
  const out = [];
  for (const { w, redir } of scanWords(String(command || ''), win32)) {
    if (redir || w.startsWith('-') || w === '.' || w === '..') continue;
    if (/[\\/=:$`*?[\]{}!~#<>|&;()"'\s]/.test(w)) continue;
    const abs = P.resolve(cwd, w);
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
// 커밋 이름(sha1·sha256)만 쓴다. 스냅숏 파일을 고쳐 git에 옵션(--output=… 등)을 끼우지 못하게
const HEAD_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

// 사용자 환경에 있으면 :(literal) 범위 pathspec이 깨진다(Windows는 이름 대소문자를 가리지 않아 대문자로 비교)
const PATHSPEC_ENV = new Set(['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS']);

/** git 한 번: 셸 없음, --no-optional-locks(index도 안 건드림), 부분 클론의 내려받기 없음. stdin은 input이 있을 때만. 실패면 던진다 */
function git(root, args, { input, encoding = 'utf8' } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !PATHSPEC_ENV.has(k.toUpperCase())));
  return cp.execFileSync('git', ['--no-optional-locks', '-C', root, ...args], {
    input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], windowsHide: true, encoding,
    maxBuffer: 64 * 1024 * 1024, env: { ...env, GIT_NO_LAZY_FETCH: '1' },
  });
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
// 경로 비교: 믿음 판단(within)은 조각마다 글자 그대로(다르면 디스크에서 같은 폴더인지 본다), git 출력과 맞출 때만
// (insideNfc·범위) NFC로 맞춘다. macOS는 Finder가 만든 한글 이름을 NFD로 두지만 git은 NFC로 준다. 읽고 내는 경로는 그대로 둔다
const nfc = (s) => s.normalize('NFC');
const relIn = (rel) => rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
const inside = (root, p) => relIn(path.relative(root, p));
const insideNfc = (root, p) => relIn(path.relative(nfc(root), nfc(p)));
/** [뿌리, …조각]. win32는 \·/ 모두 구분자이고 드라이브 글자(C:·c:)만 대문자로 맞춘다. 그 밖은 글자 그대로 */
function pieces(p, P = path) {
  const r = P.resolve(p);
  const root = P.parse(r).root;
  const win = P === path.win32;
  const rest = r.slice(root.length).split(win ? /[\\/]/ : '/').filter(Boolean);
  return [win ? root.replace(/^[a-z]:/, (d) => d.toUpperCase()) : root, ...rest];
}
function sameDir(a, b) { // 디스크에서 같은 폴더인가(dev·ino). 못 보면 아니다
  try { const [x, y] = [a, b].map((p) => fs.statSync(p, { bigint: true })); return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino; }
  catch { return false; }
}
/**
 * 믿음 판단용 root ⊇ p. 뿌리와 root의 조각이 p의 앞 조각과 하나하나 글자 그대로 같으면 안이다(path.relative는 win32에서
 * toLowerCase로 접어 K와 KELVIN SIGN, Proj와 proj를 같게 본다. 그런 이름을 딴 폴더로 두는 FS도 있어 쓰지 않는다).
 * 대소문자·NFC/NFD 등 글자가 하나라도 다르면 p의 앞부분(root와 같은 조각 수)이 디스크에서 root와 같은 폴더일 때만
 */
function within(root, p, platform = process.platform) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const [a, b] = [pieces(root, P), pieces(p, P)];
  if (b.length < a.length) return false;
  return a.every((s, i) => s === b[i]) || sameDir(P.join(...b.slice(0, a.length)), root);
}
const trustsRoot = (spaces, root) => spaces.some((w) => within(root, w)); // 최상위 R을 믿는가: 어떤 W가 R과 같거나 R 안
const spacesOf = (trusted) => (Array.isArray(trusted) ? trusted : []).filter((w) => typeof w === 'string' && path.isAbsolute(w))
  .map((w) => path.resolve(w));
/** root 안의 p에서 root 쪽으로 올라가며 .git이 또 있으면(안에 따로 놓인 레포) true */
function nestedGit(root, p) {
  let d = p;
  for (let n = pieces(p).length - pieces(root).length; n > 0; n--, d = path.dirname(d)) {
    if (statOf(path.join(d, '.git'))) return true;
  }
  return false;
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

/**
 * 범위가 있으면 git에 줄 pathspec. :(literal)이라 폴더 이름의 * [ ? 를 글롭으로 읽지 않는다. 범위는 NFC로 적어 두므로
 * NFD 꼴도 함께 준다(macOS 밖의 git은 디스크의 바이트 그대로 맞춘다. 없는 쪽은 아무것도 안 걸린다)
 */
const pathspecs = (scope) => (scope
  ? ['--', ...[...new Set(scope.flatMap((s) => [s, s.normalize('NFD')]))].map((s) => `:(literal)${s}`)] : []);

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
 * 명령 직전 스냅숏(JSON으로 다른 프로세스에 넘긴다). trusted: Orca 워크스페이스 실제 경로들.
 * 관련 레포: cwd의 레포가 먼저, 그다음 명령 글자의 경로 순으로 믿는 레포 6개까지. git은 믿는 워크스페이스 안의 폴더에서만
 * 부르고, 찾은 최상위는 어떤 워크스페이스가 그와 같거나 그 안일 때만 믿는다. 워크스페이스가 모두 레포의 하위 폴더면 그
 * 폴더들(scope)만 git으로 본다(큰 레포 전체를 훑지 않게). 레포를 못 찾았거나, 믿지 않거나, 범위 밖인 경로는 폴더가 아닌 것만
 * loose로 직접 본다.
 */
function takeBefore({ command, cwd, at = Date.now(), homedir, platform, trusted = [] } = {}) {
  const snap = { v: 1, at, cwd, repos: [], loose: {} };
  try {
    const spaces = spacesOf(trusted);
    const found = []; // 믿는 레포
    const known = []; // 찾은 최상위 { root, ok, scope }. 믿지 않는 레포도 적어 두어 그 안에서 git을 다시 부르지 않는다
    const notRepo = new Set();
    const loose = [];
    // 범위(NFC, git이 주는 꼴) 안인가: 무엇을 잡을지 정할 뿐 믿음 판단은 아니라 NFC로 맞춘다
    const covers = (k, real) => k.ok && (k.scope === null || k.scope.some((s) => insideNfc(path.join(k.root, s), real)));
    const inTrustedRepo = (dir) => { // 믿는 레포의 범위 안이면 true
      const real = realDir(dir);
      const hit = known.find((k) => within(k.root, real) && !nestedGit(k.root, real));
      if (hit) return covers(hit, real);
      // 6개를 넘는 레포의 파일도 loose로 직접 본다
      if (notRepo.has(real) || found.length >= MAX_REPOS || !spaces.some((w) => within(w, real))) return false;
      const repo = findRepo(real);
      if (!repo) { notRepo.add(real); return false; }
      let k = known.find((x) => x.root === repo.root);
      if (!k) {
        const rels = spaces.filter((w) => within(repo.root, w)) // 범위: R 깊이 뒤의 조각들, git 출력과 맞추려고 NFC로
          .map((w) => pieces(w).slice(pieces(repo.root).length).map(nfc).join('/'));
        k = { root: repo.root, ok: rels.length > 0, scope: rels.includes('') ? null : [...new Set(rels)].sort() };
        known.push(k);
        if (k.ok) found.push({ ...repo, scope: k.scope });
      }
      return covers(k, real);
    };
    const cwdCovered = typeof cwd === 'string' && isDir(cwd) ? inTrustedRepo(cwd) : false;
    let paths = [];
    try { paths = pathsInCommand(command, cwd, { homedir, platform }); } catch { /* cwd가 이상하면 경로 없이 */ }
    for (const p of paths) {
      const dir = isDir(p) ? p : isDir(path.dirname(p)) ? path.dirname(p) : null; // 둘 다 없으면 sed 식 같은 헛것
      if (dir && !inTrustedRepo(dir) && dir !== p) loose.push(p);
    }
    // 믿는 레포 밖 cwd의 맨 파일 이름(b.txt): 지금 있는 파일이면 loose로. 레포 안이면 git이 이미 본다
    if (!cwdCovered && typeof cwd === 'string' && isDir(cwd)) {
      let bare = [];
      try { bare = bareWordsInCommand(command, cwd, { platform }).slice(0, 64); } catch { /* 없는 셈 */ }
      for (const p of bare) if (!loose.includes(p) && statOf(p)?.isFile()) loose.push(p);
    }
    const budget = { left: MAX_TOTAL_BYTES };
    for (const repo of found) {
      const logs = logSizes(repo);
      const out = tryGit(repo.root, [...STATUS, ...pathspecs(repo.scope)]);
      if (out === null) continue;
      const files = Object.create(null); // 파일 이름이 __proto__여도 여느 키처럼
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

/**
 * 명령 전 HEAD의 내용들(그때 깨끗했던 파일의 전)을 git 한 번(cat-file --batch)으로.
 * 그때 없던 파일·HEAD 없음은 '', 파일당 상한을 넘었거나 못 읽었으면 null(전 모름).
 */
function blobsAt(root, head, rels) {
  const out = new Map(rels.map((rel) => [rel, head ? null : '']));
  // 입력이 줄 단위이고 줄 끝 \r도 떼므로 \n·\r가 든 이름은 못 묻는다(전 모름)
  const asked = head ? rels.filter((rel) => !/[\r\n]/.test(rel)) : [];
  if (!asked.length) return out;
  let buf;
  try {
    const input = Buffer.from(asked.map((rel) => `${head}:${rel}\n`).join('')); // 글자 input은 encoding으로 바뀌어 Buffer로 준다
    buf = git(root, ['cat-file', '--batch'], { input, encoding: 'buffer' });
  } catch {
    return out;
  }
  let pos = 0;
  for (const rel of asked) { // 물은 순서대로 '<sha> <종류> <크기>\n<내용>\n' 또는 '<이름> missing\n'
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const m = /^[0-9a-f]+ (\S+) (\d+)$/.exec(buf.toString('utf8', pos, nl));
    if (!m) { out.set(rel, ''); pos = nl + 1; continue; }
    const size = Number(m[2]);
    out.set(rel, m[1] !== 'blob' ? '' : size > MAX_FILE_BYTES ? null : buf.toString('utf8', nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1;
  }
  return out;
}

/** 스냅숏·git이 준 상대 경로가 root 안을 가리킬 때만 쓴다 */
function safeRel(root, rel) {
  return rel !== '' && !path.isAbsolute(rel) && !rel.split(/[\\/]/).includes('..') && inside(root, path.join(root, rel));
}
/** 스냅숏의 범위: null(레포 전체)이거나, 최상위 안 폴더를 가리키는 '/' 경로들(빈·.·.. 조각 없음). 아니면 undefined */
function scopeIn(root, scope) {
  if (scope === null) return null;
  const ok = Array.isArray(scope) && scope.length > 0 && scope.every((s) => typeof s === 'string' && safeRel(root, s)
    && s.split('/').every((seg) => seg !== '' && seg !== '.'));
  return ok ? scope : undefined;
}

/** 지금 보통 파일이고 합계 상한 이하이며 크기·수정 시각이 전과 다르면 true(지워졌거나 폴더면 false) */
function touched(abs, pre) {
  const st = statOf(abs);
  if (!st || !st.isFile() || st.size > MAX_TOTAL_BYTES) return false;
  return !(pre?.exists && pre.size === st.size && pre.mtimeMs === st.mtimeMs);
}

const snapText = (pre) => (pre.exists ? (typeof pre.text === 'string' ? pre.text : null) : ''); // 그때 없던 파일은 ''
const lf = (s) => s.replace(/\r\n/g, '\n');

/** { file, before, after }. 전·후에 NUL이 있거나(바이너리) 줄 끝(CRLF·LF)만 다르면 null. 싣는 내용은 읽은 그대로 */
function pair(abs, before) {
  let after;
  try { after = fs.readFileSync(abs, 'utf8'); } catch { return null; }
  if (after.includes('\0') || before?.includes('\0')) return null;
  if (before !== null && lf(before) === lf(after)) return null;
  return { file: abs, before, after };
}

/** 레포 하나의 바뀐 파일(상대 경로 순). git 명령(커밋만 빼고)이 돌았으면 통째로 []. spaces가 있으면 믿는 최상위만 */
function repoChanges(repo, spaces) {
  const { root, gitDir, commonDir, files, logs: pre } = repo;
  if (![root, gitDir, commonDir].every((p) => typeof p === 'string' && path.isAbsolute(p))) return [];
  if (spaces && !trustsRoot(spaces, root)) return []; // 고친 스냅숏이 남의 레포를 가리켜도 git을 부르지 않는다
  const head = HEAD_RE.test(repo.head) ? repo.head : null; // 아니면 HEAD 없음으로 본다
  const scope = scopeIn(root, repo.scope);
  if (scope === undefined) return []; // 고친 범위
  const scopeN = scope && scope.map(nfc); // git이 주는 rel과 NFC로 맞춰 비교
  const inScope = (rel) => scopeN === null || scopeN.some((s) => nfc(rel) === s || nfc(rel).startsWith(`${s}/`));
  const now = logSizes(repo);
  if (now.stash !== pre.stash || now.head < pre.head) return []; // stash·stash pop, 또는 무엇이 붙었는지 모름
  const cands = new Set(Object.keys(files));
  if (now.head > pre.head) {
    const added = readRange(path.join(gitDir, 'logs', 'HEAD'), Math.max(pre.head, 0), now.head);
    const kind = added === null ? 'other' : classifyReflog(added);
    if (kind === 'other') return [];
    if (kind === 'commit' && head) { // 커밋된 파일은 status에 안 나온다
      const names = tryGit(root, ['diff', '--name-only', '--no-renames', '-z', head, 'HEAD', ...pathspecs(scope)]);
      for (const rel of (names || '').split('\0')) cands.add(rel);
    }
  }
  const out = tryGit(root, [...STATUS, ...pathspecs(scope)]);
  if (out === null) return [];
  for (const rel of statusPaths(out)) cands.add(rel);
  const looks = [];
  for (const rel of [...cands].sort()) {
    if (!safeRel(root, rel) || !inScope(rel)) continue;
    const abs = path.join(root, rel);
    const p = Object.hasOwn(files, rel) ? files[rel] : null;
    if (touched(abs, p)) looks.push({ rel, abs, p });
  }
  const blobs = blobsAt(root, head, looks.filter((l) => !l.p).map((l) => l.rel)); // 그때 깨끗했던 파일만
  const changes = [];
  for (const { rel, abs, p } of looks) {
    const c = pair(abs, p ? snapText(p) : blobs.get(rel) ?? null);
    if (c) changes.push(c);
  }
  return changes;
}

/**
 * 명령 직후: 바뀐 파일마다 { file, before, after }. 레포 순서대로(레포 안은 상대 경로 순), 그다음 loose.
 * trusted를 주면 takeBefore와 같은 규칙으로 믿는 레포에서만 git을 부른다(목록이 아니면 아무 레포도). 안 주면 검사 없이
 */
function changesAfter(snap, { trusted } = {}) {
  const out = [];
  if (!snap || snap.v !== 1) return out;
  const spaces = trusted === undefined ? null : spacesOf(trusted);
  for (const repo of Array.isArray(snap.repos) ? snap.repos : []) {
    try { out.push(...repoChanges(repo, spaces)); } catch { /* 이 레포만 건너뛴다 */ }
  }
  for (const [abs, pre] of Object.entries(snap.loose || {})) {
    if (!pre || typeof pre !== 'object' || !path.isAbsolute(abs)) continue; // 절대 경로만
    try {
      const c = touched(abs, pre) ? pair(abs, snapText(pre)) : null;
      if (c) out.push(c);
    } catch { /* 이 파일만 건너뛴다 */ }
  }
  return out;
}

module.exports = { pathsInCommand, bareWordsInCommand, classifyReflog, takeBefore, changesAfter, MAX_REPOS, MAX_FILE_BYTES, MAX_TOTAL_BYTES,
  _within: within }; // _within은 테스트용(win32 경로를 다른 OS에서도 본다)
