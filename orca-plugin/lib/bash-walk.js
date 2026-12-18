// 믿지 않는 곳(Orca 카드가 아닌 레포·폴더)의 Bash 수정 찾기.
// git을 부르지 않는다(승인 전에 남의 레포 설정이 프로그램을 돌릴 수 있다). 파일의 크기·수정 시각을 명령 전후로 비교하고,
// 작은 글 파일은 명령 전 내용을 적어 두어 타이핑으로 재생한다. 내용을 적지 못한 파일은 결과만 보인다.
// git 레포면 .git/logs/HEAD의 크기로 pull·checkout 같은 git 명령을 알아보고 그 뿌리는 뺀다(커밋만은 괜찮다).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_WALK_FILES = 3000; // 뿌리 하나에서 적는 파일 수. 넘으면 그 뿌리는 보지 않는다(이름이 나온 파일만 본다)
const MAX_WALK_ROOTS = 2;
const WALK_TEXT_BYTES = 128 * 1024; // 명령 전 내용을 적어 두는 파일 크기 상한
const WALK_TEXT_TOTAL = 2 * 1024 * 1024; // 〃 뿌리 전체 합계(스냅숏 전체 상한 budget과 함께 본다)
// 내려가지 않는 폴더: 설치·빌드·캐시 결과물이라 수정으로 보여 줄 것이 아니고 파일이 많다
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache',
  '.tox', '.next', '.nuxt', '.turbo', '.cache', '.gradle', '.idea', 'target', 'dist', 'build', 'coverage', 'Pods', 'DerivedData',
  '.terraform']);
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|icns|bmp|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|war|class|pyc|so|dylib|dll|exe|bin|o|a|wasm|woff2?|ttf|otf|eot|mp3|mp4|mov|avi|wav|ogg|sqlite3?|db)$/i;

const statOf = (p) => { try { return fs.statSync(p); } catch { return null; } };
const lstatOf = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
/**
 * p를 실제 경로로 푼다. 디스크 뿌리부터 조각마다 lstat하고, 링크면 대상을 읽어 네트워크 경로인지 먼저 본 뒤에 따라간다
 * (중간 조각의 링크도). 네트워크를 가리키는 조각이 있거나 링크가 너무 많으면 null. 없는 조각을 만나면 나머지는 글자
 * 그대로 붙인다(만들 파일 이름 — 로컬에 없는 경로라 stat해도 어디에도 접속하지 않는다)
 */
function safeResolve(p, isNet = () => false) {
  if (typeof p !== 'string' || !path.isAbsolute(p) || isNet(p)) return null;
  const abs = path.resolve(p);
  let cur = path.parse(abs).root;
  let todo = abs.slice(cur.length).split(path.sep).filter(Boolean);
  let hops = 0;
  while (todo.length) {
    const name = todo.shift();
    if (name === '.') continue;
    if (name === '..') { cur = path.dirname(cur); continue; }
    const next = path.join(cur, name);
    // 링크로 다시 뿌리부터 이어 붙이면(예: x -> /, 뒤에 net/서버) 이어 붙인 경로가 네트워크일 수 있다: 건드리기 전에 본다
    if (isNet(next)) return null;
    const l = lstatOf(next);
    if (!l) { const rest = path.join(next, ...todo); return isNet(rest) ? null : rest; }
    if (!l.isSymbolicLink()) { cur = next; continue; }
    if (++hops > 32) return null;
    let to;
    try { to = path.resolve(cur, fs.readlinkSync(next)); } catch { return null; }
    if (isNet(to)) return null;
    cur = path.parse(to).root;
    todo = [...to.slice(cur.length).split(path.sep).filter(Boolean), ...todo];
  }
  return isNet(cur) ? null : cur;
}

const under = (a, b) => b === a || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep); // b가 a와 같거나 a 안

/** 훑지 않는 뿌리: 디스크 뿌리, 홈과 그 위, 임시 폴더 자체(다른 프로그램이 늘 쓴다) */
function badRoot(root, homedir) {
  if (path.dirname(root) === root || under(root, homedir)) return true;
  const tmps = new Set(['/tmp', '/private/tmp', os.tmpdir()]);
  try { tmps.add(fs.realpathSync(os.tmpdir())); } catch { /* 그대로 */ }
  return tmps.has(root);
}

/** dir에서 위로 올라가며 .git이 있는 폴더(레포 최상위). 홈·디스크 뿌리에서 멈춘다. 없으면 null */
function gitTop(dir, homedir) {
  for (let d = dir; d !== homedir && path.dirname(d) !== d; d = path.dirname(d)) {
    if (lstatOf(path.join(d, '.git'))) return d;
  }
  return null;
}

/**
 * 레포의 git-dir·common-dir(.git 파일이면 gitdir: 줄을 따른다). git은 부르지 않는다. 모르면 null.
 * .git 파일 내용은 레포가 정한다: 네트워크 경로를 가리키면 쓰지 않는다(stat만 해도 그 서버에 접속한다)
 */
function gitDirsOf(root, isNet = () => false) {
  try {
    const dot = path.join(root, '.git');
    const l = fs.lstatSync(dot);
    if (l.isSymbolicLink()) return null; // .git 자체가 링크면 쓰지 않는다
    let gitDir = dot;
    if (l.isFile()) {
      const m = /^gitdir:\s*(.+)\s*$/m.exec(fs.readFileSync(dot, 'utf8'));
      if (!m) return null;
      gitDir = safeResolve(path.resolve(root, m[1].trim()), isNet);
      if (!gitDir) return null;
    }
    let commonDir = gitDir;
    const cd = safeResolve(path.join(gitDir, 'commondir'), isNet);
    if (!cd) return null;
    let rel = null;
    try { rel = fs.readFileSync(cd, 'utf8').trim(); } catch { /* 보통 레포 */ }
    if (rel) { commonDir = safeResolve(path.resolve(gitDir, rel), isNet); if (!commonDir) return null; }
    return { gitDir, commonDir };
  } catch { return null; }
}

/** HEAD·stash 기록 크기(없으면 -1) */
function logSizesOf(dirs, isNet = () => false) {
  const size = (p) => { const r = safeResolve(p, isNet); return r ? statOf(r)?.size ?? -1 : -1; };
  return { head: size(path.join(dirs.gitDir, 'logs', 'HEAD')), stash: size(path.join(dirs.commonDir, 'logs', 'refs', 'stash')) };
}

/**
 * 뿌리 아래 파일들 { rel: { size, mtimeMs, text? } }. 링크는 따라가지 않고 SKIP_DIRS에는 내려가지 않는다.
 * 안에 따로 놓인 레포(.git이 있는 하위 폴더)는 nested에 적는다. 파일이 max개를 넘으면 null.
 * text: { budget, homedir, secretPath } — 주면 작은 글 파일의 내용을 적는다(비밀 파일·바이너리·내려받지 않은 클라우드 파일 제외)
 */
function walk(root, { max = MAX_WALK_FILES, text = null, skipNested = null, platform = process.platform } = {}) {
  // 내려받지 않은 클라우드 파일 알아보기(블록 0)는 POSIX에서만: Windows의 stat은 blocks를 늘 0으로 준다
  const dataless = (st) => platform !== 'win32' && st.blocks === 0 && st.size > 0;
  const files = Object.create(null); // 파일 이름이 __proto__여도 여느 키처럼
  const nested = [];
  let n = 0;
  let textLeft = WALK_TEXT_TOTAL;
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    let ents;
    try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        if (lstatOf(path.join(root, r, '.git'))) {
          if (skipNested && !skipNested.has(r)) continue; // 명령 동안 생긴 레포(git clone 등): git 명령의 결과라 보지 않는다
          nested.push(r);
        }
        stack.push(r);
        continue;
      }
      if (!e.isFile()) continue; // 링크·장치는 보지 않는다
      if (++n > max) return null;
      const abs = path.join(root, r);
      const st = statOf(abs);
      if (!st) continue;
      const f = { size: st.size, mtimeMs: st.mtimeMs };
      // 내려받지 않은 클라우드 파일(크기는 있는데 디스크 블록이 0)은 읽으면 내려받으므로 읽지 않는다
      if (text && st.size <= WALK_TEXT_BYTES && st.size <= textLeft && st.size <= text.budget.left && !BINARY_EXT.test(e.name)
        && !dataless(st) && !text.secretPath(abs, text.homedir)) {
        try {
          const buf = fs.readFileSync(abs);
          if (buf.length <= textLeft && buf.length <= text.budget.left && !buf.includes(0)) {
            textLeft -= buf.length;
            text.budget.left -= buf.length;
            f.text = buf.toString('utf8');
          }
        } catch { /* 크기·시각만 */ }
      }
      files[r] = f;
    }
  }
  return { files, nested };
}

/** 명령에서 cd·pushd로 옮겨 가는 폴더(cwd 기준 절대 경로, platform의 경로 규칙으로). 셸 변수·글롭은 뺀다 */
function cdTargets(command, cwd, { homedir = os.homedir(), platform = process.platform } = {}) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const out = [];
  const re = /(?:^|[;&|(\n]\s*)(?:cd|pushd)\s+(?:--\s+)?("[^"]+"|'[^']+'|[^\s;&|)]+)/g;
  let m;
  while ((m = re.exec(String(command || ''))) !== null) {
    let w = m[1].replace(/^(["'])(.*)\1$/, '$2');
    if (/[$`*?[]/.test(w) || w === '-') continue;
    if (w === '~' || w.startsWith('~/')) w = P.join(homedir, w.slice(1));
    out.push(P.resolve(cwd, w));
  }
  return out;
}


/**
 * 명령 전: 훑을 뿌리들을 찾아 적는다. dirs: 후보 폴더(cwd·cd 대상은 git이 아니어도, 그 밖은 git 레포일 때만 — plain: false).
 * covered(abs): 이미 믿는 레포가 git으로 보는 곳이면 true(훑지 않는다). 돌려주는 값은 스냅숏의 walks
 */
function walksBefore(cands, { homedir, budget, secretPath, covered = () => false, networkPath = () => false, platform = process.platform }) {
  const walks = [];
  const seen = new Set();
  for (const { dir, plain } of cands) {
    if (walks.length >= MAX_WALK_ROOTS) break;
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || networkPath(dir)) continue;
    const real = safeResolve(dir, networkPath);
    if (!real || !statOf(real)?.isDirectory()) continue;
    const top = gitTop(real, homedir);
    const root = top || (plain ? real : null);
    if (!root || seen.has(root) || badRoot(root, homedir) || covered(root)) continue;
    seen.add(root);
    const dirs = top ? gitDirsOf(top, networkPath) : null;
    const w = walk(root, { text: { budget, homedir, secretPath }, platform });
    if (!w) continue; // 너무 크다: 이름이 나온 파일만 본다
    walks.push({ root, files: w.files, nested: w.nested, git: dirs, logs: dirs ? logSizesOf(dirs, networkPath) : null });
  }
  return walks;
}

/**
 * 명령 뒤: 뿌리마다 바뀐 듯한 파일 [{ abs, size, before }]. before: 명령 전 내용(없던 파일은 '', 적지 못했으면 null).
 * git 명령(커밋만 빼고)이 돈 뿌리는 뺀다. skip(abs)가 true인 파일(이름이 나와 따로 보는 것)도 뺀다
 */
function walksAfter(walks, { classifyReflog, readRange, skip = () => false, networkPath = () => false }) {
  const looks = [];
  for (const w of Array.isArray(walks) ? walks : []) {
    if (!w || typeof w.root !== 'string' || !path.isAbsolute(w.root) || !w.files || typeof w.files !== 'object') continue;
    if (w.git && w.logs) {
      const now = logSizesOf(w.git, networkPath);
      if (now.stash !== w.logs.stash || now.head < w.logs.head) continue;
      if (now.head > w.logs.head) {
        const log = safeResolve(path.join(w.git.gitDir, 'logs', 'HEAD'), networkPath);
        const added = log ? readRange(log, Math.max(w.logs.head, 0), now.head) : null;
        if (added === null || classifyReflog(added) === 'other') continue;
      }
    }
    const after = walk(w.root, { max: MAX_WALK_FILES + 1000, skipNested: new Set(Array.isArray(w.nested) ? w.nested : []) });
    if (!after) continue;
    for (const rel of Object.keys(after.files).sort()) {
      const abs = path.join(w.root, rel);
      if (skip(abs)) continue;
      const pre = Object.hasOwn(w.files, rel) ? w.files[rel] : null;
      const cur = after.files[rel];
      if (pre && pre.size === cur.size && pre.mtimeMs === cur.mtimeMs) continue;
      looks.push({ abs, size: cur.size, before: pre ? (typeof pre.text === 'string' ? pre.text : null) : '' });
    }
  }
  return looks;
}

module.exports = { walksBefore, walksAfter, cdTargets, walk, safeResolve, MAX_WALK_FILES, MAX_WALK_ROOTS, SKIP_DIRS };
