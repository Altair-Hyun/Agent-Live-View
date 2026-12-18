// Bash 명령이 바꾼 파일 잡기.
// 1부(순수): git 기록(reflog) 가리기. 명령 글자에서 경로 뽑기는 bash-words.js.
// 2부: 명령 직전(takeBefore)과 직후(findChanges)의 관련 레포 git status·파일 내용 비교. 레포에는 아무것도 쓰지 않는다.
//      git은 Orca 워크스페이스가 든 레포에서만 부른다(Pre 훅은 사용자 승인 전에 돌고, git은 레포 설정의 프로그램을 돌릴 수 있다).
//      한 명령에 드는 일은 레포 상태와 상관없이 상한이 있다(아래 값들). 넘으면 찾은 데까지만 낸다.
'use strict';
const cp = require('child_process'); // cp.execFileSync로 부른다(테스트가 git 호출을 센다)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathsInCommand, bareWordsInCommand, networkPath } = require('./bash-words');
const { walksBefore, walksAfter, cdTargets, safeResolve } = require('./bash-walk');

const MAX_REPOS = 6;
const MAX_FILE_BYTES = 256 * 1024; // Pre가 적어 두는 내용: 파일당
const MAX_TOTAL_BYTES = 4 * 1024 * 1024; // 〃 스냅숏 합계. Post는 이보다 큰 파일을 읽지 않는다
const MAX_STATUS_ENTRIES = 2000; // Pre가 레포 하나에서 적어 두는 status 항목. 넘으면 그 레포는 tooBig(Post가 status로 비교하지 않음)
const MAX_EVENTS = 200; // Post가 한 명령에서 내는 파일 수
const MAX_READ_BYTES = 8 * 1024 * 1024; // Post가 읽는 후 내용 합계
const BUDGET_MS = 3000; // Pre·Post 각각의 시간 상한. git 한 번의 시간 제한도 남은 시간을 넘지 않는다
const GIT_TIMEOUT_MS = 3000; // git 한 번(넘으면 SIGKILL)
const CAT_FILE_TIMEOUT_MS = 5000; // cat-file --batch 한 번(내용을 많이 낸다)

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

// git에 넘기지 않는 사용자 환경 변수(Windows는 이름 대소문자를 가리지 않아 대문자로 비교)
const DROP_ENV = new Set([
  // 있으면 :(literal) 범위 pathspec이 깨진다
  'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS',
  // git 훅 안에서 시작한 에이전트 등에 남아 있으면 -C로 준 폴더가 아닌 레포·index·객체를 본다
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
]);

/** 시간 상한. left(): 남은 ms(0 이하면 끝) */
function clockOf(budgetMs, now) {
  const end = now() + budgetMs;
  return { left: () => end - now(), over: () => now() >= end };
}
/** git 한 번에 줄 시간 제한: 그 명령의 상한과 남은 시간 중 짧은 쪽(0 이하면 부르지 않는다) */
const timeoutFor = (clock, limit) => Math.min(limit, Math.floor(clock.left()));

/**
 * git 한 번: 셸 없음, --no-optional-locks(index도 안 건드림), 부분 클론의 내려받기 없음, 시간 제한(넘으면 SIGKILL).
 * stdin은 input이 있을 때만. 실패·시간 초과면 던진다
 */
function git(root, args, { input, encoding = 'utf8', timeout = GIT_TIMEOUT_MS } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP_ENV.has(k.toUpperCase())));
  return cp.execFileSync('git', ['--no-optional-locks', '-C', root, ...args], {
    input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], windowsHide: true, encoding,
    maxBuffer: 64 * 1024 * 1024, env: { ...env, GIT_NO_LAZY_FETCH: '1' }, timeout, killSignal: 'SIGKILL',
  });
}
/** 남은 시간 안에서 git 한 번. 시간이 없거나 실패·시간 초과면 null */
function tryGit(root, args, clock) {
  const timeout = timeoutFor(clock, GIT_TIMEOUT_MS);
  if (timeout <= 0) return null;
  try { return git(root, args, { timeout }); } catch { return null; }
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

/** dir가 든 레포 { root, gitDir, commonDir, head }. git이 아니거나 git이 없거나 시간 안에 못 알아내면 null */
function findRepo(dir, clock) {
  const timeout = timeoutFor(clock, GIT_TIMEOUT_MS);
  if (timeout <= 0) return null;
  let out;
  try {
    out = git(dir, ['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir', '--verify', '-q', 'HEAD'], { timeout });
  } catch (e) {
    // 첫 커밋 전이면 HEAD만 빠지고 종료 코드 1(앞 세 줄은 나온다). 시간 초과(SIGKILL) 등에 반쯤 나온 글은 쓰지 않는다
    out = e && e.status === 1 && typeof e.stdout === 'string' ? e.stdout : '';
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

// 비밀 파일: 홈의 열쇠·자격 증명 폴더 아래이거나 이름이 이런 꼴. 승인 전에 내용을 베껴 두지 않고(Pre는 크기·시각만),
// Post도 HEAD에서 꺼내지 않는다(전 모름 → 워커가 결과만 보여 주고 기록에 남기지 않는다)
const SECRET_DIRS = ['.ssh', '.aws', '.gnupg', path.join('.config', 'gcloud')];
const SECRET_NAME = /^(\.env(\..*)?|id_rsa.*|id_ed25519.*|.*\.(pem|key|p12|pfx))$/i;
// 홈 폴더나 비밀 폴더 자체가 링크일 수 있다: 링크를 풀어 얻은 실제 경로도 알아보게, 홈의 실제 경로 아래 폴더와 각 비밀 폴더의
// 실제 경로(네트워크를 가리키면 따라가지 않는다)도 함께 비교한다. 소문자로 적어 둔다
const secretDirsSeen = new Map();
function secretDirsOf(homedir) {
  if (!secretDirsSeen.has(homedir)) {
    const homes = [homedir];
    try { homes.push(fs.realpathSync.native(homedir)); } catch { /* 홈만 */ }
    const dirs = new Set();
    for (const h of homes) {
      for (const d of SECRET_DIRS) {
        const p = path.join(h, d);
        dirs.add(p);
        const real = safeResolve(p, (q) => networkPath(q));
        if (real) dirs.add(real);
      }
    }
    secretDirsSeen.set(homedir, [...dirs].map((x) => x.toLowerCase()));
  }
  return secretDirsSeen.get(homedir);
}
function secretPath(abs, homedir) {
  if (SECRET_NAME.test(path.basename(abs))) return true;
  const low = abs.toLowerCase(); // macOS·Windows는 이름 대소문자를 가리지 않는다(가리는 곳에서는 더 많이 뺄 뿐)
  return secretDirsOf(homedir).some((dir) => low === dir || low.startsWith(dir + path.sep));
}

/**
 * 명령 전 파일 하나. 내용은 파일당·스냅숏 합계 상한 안에서만, 비밀 파일이 아닐 때만(아니면 text: null).
 * 보통 파일이 아니면(폴더·장치) null
 */
function fileSnap(abs, budget, homedir, resolve = (p) => safeResolve(p, (q) => networkPath(q))) {
  // 링크(중간 조각 포함)는 대상을 먼저 보고 따라간다: 네트워크 경로면 건드리지 않고, 실제 파일이 비밀 파일이면 내용을 적지 않는다
  const real = resolve(abs);
  if (!real) return null;
  const st = statOf(real);
  if (!st) return { exists: false, text: null };
  if (!st.isFile()) return null;
  let text = null;
  if (st.size <= MAX_FILE_BYTES && st.size <= budget.left && !secretPath(abs, homedir) && !secretPath(real, homedir)) {
    try {
      const buf = fs.readFileSync(real);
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
 * 폴더들(scope)만 git으로 본다(큰 레포 전체를 훑지 않게). 명령에 이름이 나온 파일(폴더가 아닌 것) 가운데 믿는 레포가 찍지
 * 못한 것(레포 밖·믿지 않음·범위 밖·시간 초과·tooBig)은 loose로 직접 본다. 전체 시간은 budgetMs까지.
 * 명령 글자의 네트워크 경로(UNC·/net 등)는 stat도 하지 않는다. 비밀 파일은 내용 없이 크기·시각만 적는다.
 */
function takeBefore({
  command, cwd, at = Date.now(), homedir = os.homedir(), platform = process.platform, trusted = [], budgetMs = BUDGET_MS, now = Date.now,
} = {}) {
  const snap = { v: 1, at, cwd, repos: [], loose: {} };
  const isNet = (p) => networkPath(p, platform);
  // 파일 경로를 안전하게 푼다(safeResolve). 폴더는 한 번만 풀어 두고, 파일 자체가 링크일 때만 끝까지 다시 푼다
  const dirsSeen = new Map();
  const resolve = (abs) => {
    const dir = path.dirname(abs);
    if (!dirsSeen.has(dir)) dirsSeen.set(dir, safeResolve(dir, isNet));
    const rd = dirsSeen.get(dir);
    if (rd === null) return null;
    const p = path.join(rd, path.basename(abs));
    let l = null;
    try { l = fs.lstatSync(p); } catch { /* 없음 */ }
    return l && l.isSymbolicLink() ? safeResolve(p, isNet) : p;
  };
  try {
    const clock = clockOf(budgetMs, now);
    const spaces = spacesOf(trusted);
    const found = []; // 믿는 레포(known 항목)
    const known = []; // 찾은 최상위 { root, ok, scope, repo, state }. 믿지 않는 레포도 적어 두어 그 안에서 git을 다시 부르지 않는다
    const notRepo = new Set();
    // 범위(NFC, git이 주는 꼴) 안인가: 무엇을 잡을지 정할 뿐 믿음 판단은 아니라 NFC로 맞춘다
    const covers = (k, real) => k.ok && (k.scope === null || k.scope.some((s) => insideNfc(path.join(k.root, s), real)));
    const repoOf = (dir) => { // dir를 범위 안에 두는 믿는 레포(known 항목). 없으면 null
      const real = realDir(dir);
      const hit = known.find((k) => within(k.root, real) && !nestedGit(k.root, real));
      if (hit) return covers(hit, real) ? hit : null;
      // 6개를 넘는 레포의 파일도 loose로 직접 본다
      if (notRepo.has(real) || found.length >= MAX_REPOS || !spaces.some((w) => within(w, real))) return null;
      const repo = findRepo(real, clock);
      if (!repo) { notRepo.add(real); return null; }
      let k = known.find((x) => x.root === repo.root);
      if (!k) {
        const rels = spaces.filter((w) => within(repo.root, w)) // 범위: R 깊이 뒤의 조각들, git 출력과 맞추려고 NFC로
          .map((w) => pieces(w).slice(pieces(repo.root).length).map(nfc).join('/'));
        const scope = rels.includes('') ? null : [...new Set(rels)].sort();
        k = { root: repo.root, ok: rels.length > 0, scope, repo: { ...repo, scope }, state: null };
        known.push(k);
        if (k.ok) found.push(k);
      }
      return covers(k, real) ? k : null;
    };
    const cwdDir = typeof cwd === 'string' && isDir(cwd);
    const cwdRepo = cwdDir ? repoOf(cwd) : null;
    let paths = [];
    // 승인 전이다: 명령 글자가 가리키는 네트워크 경로는 건드리지 않는다(stat만으로 그 서버에 접속한다)
    // 중간 조각의 링크가 네트워크를 가리키는 경로도 뺀다(조각마다 lstat, 따라가기 전에 대상을 본다)
    try { paths = pathsInCommand(command, cwd, { homedir, platform }).filter((p) => !networkPath(p, platform) && resolve(p) !== null); } catch { /* cwd가 이상하면 경로 없이 */ }
    const named = []; // 명령에 이름이 나온 파일 { p, k }: k는 그 파일을 덮는 믿는 레포(없으면 null)
    for (const p of paths) {
      const dir = isDir(p) ? p : isDir(path.dirname(p)) ? path.dirname(p) : null; // 둘 다 없으면 sed 식 같은 헛것
      if (!dir) continue;
      const k = repoOf(dir); // 폴더여도 부른다: cd /다른/레포 && … 의 레포를 찾는다
      if (dir !== p) named.push({ p, k });
    }
    const budget = { left: MAX_TOTAL_BYTES };
    for (const k of found) {
      const logs = logSizes(k.repo);
      const out = tryGit(k.root, [...STATUS, ...pathspecs(k.scope)], clock);
      if (out === null) continue; // 시간 초과·오류: 이 레포는 찍지 않는다(이름이 나온 파일은 아래에서 loose로)
      const rels = statusPaths(out);
      if (rels.length > MAX_STATUS_ENTRIES) { // 다 적으면 스냅숏이 커지고, 일부만 적으면 나머지가 Post에서 새 파일로 보인다
        k.state = 'tooBig';
        snap.repos.push({ ...k.repo, tooBig: true, files: {}, logs });
        continue;
      }
      const files = Object.create(null); // 파일 이름이 __proto__여도 여느 키처럼
      for (const rel of rels) {
        const s = fileSnap(path.join(k.root, rel), budget, homedir, resolve);
        if (s) files[rel] = s;
      }
      k.state = 'snapped';
      snap.repos.push({ ...k.repo, files, logs });
    }
    const loose = new Set(named.filter(({ k }) => !k || k.state !== 'snapped').map(({ p }) => p));
    // 믿는 레포가 찍지 못한 cwd의 맨 파일 이름(b.txt): 지금 있는 파일이면 loose로. 찍었으면 git이 이미 본다
    if (cwdDir && !(cwdRepo && cwdRepo.state === 'snapped')) {
      let bare = [];
      try { bare = bareWordsInCommand(command, cwd, { platform }).filter((p) => !networkPath(p, platform)).slice(0, 64); } catch { /* 없는 셈 */ }
      // 지금 있는 파일, 또는 아직 없는 점 든 이름(cp a.py b.py·mv의 b.py처럼 명령이 만들 수 있는 파일. sed·ls 같은 명령 이름은 빼려고)
      for (const p of bare) {
        let st = null;
        try { st = fs.lstatSync(p); } catch { /* 없음 */ } // 링크는 따라가지 않는다
        if (st ? st.isFile() : path.basename(p).includes('.') && isDir(path.dirname(p))) loose.add(p);
      }
    }
    for (const p of loose) {
      const s = fileSnap(p, budget, homedir, resolve);
      if (s) snap.loose[p] = s;
    }
    // 믿는 레포가 git으로 보지 못하는 곳(카드가 아닌 레포·폴더): git 없이 파일 크기·시각을 훑어 이름 없이 고친 파일도 찾는다.
    // 뿌리 후보: cwd와 cd 대상은 git이 아니어도, 명령에 이름이 나온 경로는 그 레포(git)일 때만
    if (!clock.over()) {
      const cands = [];
      if (cwdDir) cands.push({ dir: cwd, plain: true });
      try { for (const d of cdTargets(command, cwd, { homedir, platform })) cands.push({ dir: d, plain: true }); } catch { /* 없음 */ }
      for (const p of paths) cands.push({ dir: isDir(p) ? p : path.dirname(p), plain: false });
      // 믿는 레포가 찍은 범위 안(그 안에 따로 놓인 레포는 git이 보지 않으니 훑는다)
      const covered = (root) => found.some((k) => k.state === 'snapped' && within(k.root, root) && !nestedGit(k.root, root) && covers(k, root));
      snap.walks = walksBefore(cands, { homedir, budget, secretPath, covered, platform, networkPath: (p) => networkPath(p, platform) });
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
 * 그때 없던 파일·HEAD 없음은 '', 파일당 상한을 넘었거나 못 읽었거나 시간 안에 못 받았으면 null(전 모름).
 */
function blobsAt(root, head, rels, clock) {
  const out = new Map(rels.map((rel) => [rel, head ? null : '']));
  // 입력이 줄 단위이고 줄 끝 \r도 떼므로 \n·\r가 든 이름은 못 묻는다(전 모름)
  const asked = head ? rels.filter((rel) => !/[\r\n]/.test(rel)) : [];
  const timeout = timeoutFor(clock, CAT_FILE_TIMEOUT_MS);
  if (!asked.length || timeout <= 0) return out;
  let buf;
  try {
    const input = Buffer.from(asked.map((rel) => `${head}:${rel}\n`).join('')); // 글자 input은 encoding으로 바뀌어 Buffer로 준다
    buf = git(root, ['cat-file', '--batch'], { input, encoding: 'buffer', timeout });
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

/** 지금 보통 파일이고 합계 상한 이하이며 크기·수정 시각이 전과 다르면 그 stat(지워졌거나 폴더면 null) */
function touched(abs, pre) {
  const st = statOf(abs);
  if (!st || !st.isFile() || st.size > MAX_TOTAL_BYTES) return null;
  return pre?.exists && pre.size === st.size && pre.mtimeMs === st.mtimeMs ? null : st;
}

const snapText = (pre) => (pre.exists ? (typeof pre.text === 'string' ? pre.text : null) : ''); // 그때 없던 파일은 ''
const lf = (s) => s.replace(/\r\n/g, '\n');
// Git LFS 포인터 글: HEAD의 blob이 이것이면 작업 폴더의 실제 내용과 비교해도 의미가 없다
const LFS_POINTER = 'version https://git-lfs.github.com/spec/v1';

/**
 * { file, before, after }. 전·후에 NUL이 있거나(바이너리) 줄 끝(CRLF·LF)만 다르면 null. 싣는 내용은 읽은 그대로.
 * 전이 LFS 포인터면 전을 모름(null)으로 낸다(워커가 결과만 보여 준다)
 */
function pair(abs, before) {
  let after;
  try { after = fs.readFileSync(abs, 'utf8'); } catch { return null; }
  if (after.includes('\0') || before?.includes('\0')) return null;
  if (before !== null && lf(before) === lf(after)) return null;
  return { file: abs, before: before?.startsWith(LFS_POINTER) ? null : before, after };
}

/**
 * 바뀐 듯한 파일들(items: { abs, size, before })을 차례로 읽어 run.out에 더한다. 낼 개수가 찼거나, 읽을 바이트가 모자라거나,
 * 시간이 다 되면 그 자리에서 읽기를 멈춘다(run.reading = false). 읽고 보니 같거나 바이너리면 run.total에서 뺀다. 본 개수를 돌려준다.
 * 비밀 파일은 전을 모름(null)으로 낸다
 */
function take(run, items) {
  let i = 0;
  for (; i < items.length; i++) {
    const { abs, size, before } = items[i];
    if (!run.reading || run.out.length >= run.max || size > run.readLeft || run.clock.over()) { run.reading = false; break; }
    run.readLeft -= size;
    const c = pair(abs, secretPath(abs, run.homedir) ? null : before);
    if (c) run.out.push(c); else run.total--;
  }
  return i;
}

/**
 * 레포 하나의 바뀐 파일을 run에 더한다(상대 경로 순). git 명령(커밋만 빼고)이 돌았으면 아무것도 더하지 않고 그 최상위를
 * run.gitRoots에 적는다(그 안의 loose도 뺀다). Pre가 status를 다 적지 못했으면(tooBig) git 기록만 본다.
 * spaces가 있으면 믿는 최상위만. 읽기를 멈춘 뒤에도 시간이 남으면 바뀐 듯한 파일 수는 센다
 */
function repoChanges(repo, spaces, run) {
  const { root, gitDir, commonDir, files, logs: pre } = repo;
  if (![root, gitDir, commonDir].every((p) => typeof p === 'string' && path.isAbsolute(p))) return;
  if (spaces && !trustsRoot(spaces, root)) return; // 고친 스냅숏이 남의 레포를 가리켜도 git을 부르지 않는다
  const head = HEAD_RE.test(repo.head) ? repo.head : null; // 아니면 HEAD 없음으로 본다
  const scope = scopeIn(root, repo.scope);
  if (scope === undefined) return; // 고친 범위
  const scopeN = scope && scope.map(nfc); // git이 주는 rel과 NFC로 맞춰 비교
  const inScope = (rel) => scopeN === null || scopeN.some((s) => nfc(rel) === s || nfc(rel).startsWith(`${s}/`));
  const now = logSizes(repo);
  const gitRan = () => { run.gitRoots.push(root); };
  if (now.stash !== pre.stash || now.head < pre.head) return gitRan(); // stash·stash pop, 또는 무엇이 붙었는지 모름
  const cands = new Set(Object.keys(files));
  if (now.head > pre.head) {
    const added = readRange(path.join(gitDir, 'logs', 'HEAD'), Math.max(pre.head, 0), now.head);
    const kind = added === null ? 'other' : classifyReflog(added);
    if (kind === 'other') return gitRan();
    if (repo.tooBig) return; // 커밋만 했다: 이름이 나온 파일은 loose로 본다
    if (kind === 'commit' && head) { // 커밋된 파일은 status에 안 나온다
      const names = tryGit(root, ['diff', '--name-only', '--no-renames', '-z', head, 'HEAD', ...pathspecs(scope)], run.clock);
      for (const rel of (names || '').split('\0')) cands.add(rel);
    }
  }
  if (repo.tooBig) return; // status로 비교하지 않는다(이름이 나온 파일은 loose에 있다)
  const out = tryGit(root, [...STATUS, ...pathspecs(scope)], run.clock);
  if (out === null) return; // 시간 초과·오류: 이 레포만 건너뛴다
  for (const rel of statusPaths(out)) cands.add(rel);
  const looks = [];
  for (const rel of [...cands].sort()) {
    if (run.clock.over()) break; // 시간이 다 되면 센 데까지
    if (!safeRel(root, rel) || !inScope(rel)) continue;
    const abs = path.join(root, rel);
    const p = Object.hasOwn(files, rel) ? files[rel] : null;
    const st = touched(abs, p);
    if (st) looks.push({ rel, abs, p, size: st.size });
  }
  run.total += looks.length;
  // 앞에서부터 남은 자리만큼씩 읽는다. 그때 깨끗했던 파일의 전은 그 묶음만 cat-file 한 번으로(보통 한 묶음). 비밀 파일은 묻지 않는다
  for (let i = 0; i < looks.length && run.reading;) {
    const chunk = looks.slice(i, i + Math.max(1, run.max - run.out.length));
    const blobs = blobsAt(root, head, chunk.filter((l) => !l.p && !secretPath(l.abs, run.homedir)).map((l) => l.rel), run.clock);
    const n = take(run, chunk.map((l) => ({ abs: l.abs, size: l.size, before: l.p ? snapText(l.p) : blobs.get(l.rel) ?? null })));
    i += n;
    if (n < chunk.length) break;
  }
}

/**
 * 명령 직후: { changes, total }. changes는 바뀐 파일마다 { file, before, after }, 레포 순서대로(레포 안은 상대 경로 순),
 * 그다음 loose. 많아야 max개이고, 읽는 후 내용 합계(MAX_READ_BYTES)나 시간(budgetMs)을 넘으면 그때까지 읽은 것만.
 * total은 찾은 바뀐 파일 수(크기·시각이 바뀌었지만 상한 때문에 읽지 못한 것 포함, changes.length 이상).
 * trusted를 주면 takeBefore와 같은 규칙으로 믿는 레포에서만 git을 부른다(목록이 아니면 아무 레포도). 안 주면 검사 없이
 */
function findChanges(snap, { trusted, max = MAX_EVENTS, budgetMs = BUDGET_MS, now = Date.now, homedir = os.homedir() } = {}) {
  const run = { out: [], total: 0, max, readLeft: MAX_READ_BYTES, reading: max > 0, clock: clockOf(budgetMs, now), homedir, gitRoots: [] };
  if (!snap || snap.v !== 1) return { changes: [], total: 0 };
  const spaces = trusted === undefined ? null : spacesOf(trusted);
  for (const repo of Array.isArray(snap.repos) ? snap.repos : []) {
    if (run.clock.over()) break;
    try { repoChanges(repo, spaces, run); } catch { /* 이 레포만 건너뛴다 */ }
  }
  const looks = [];
  for (const [abs, pre] of Object.entries(snap.loose || {})) {
    if (run.clock.over()) break;
    if (!pre || typeof pre !== 'object' || !path.isAbsolute(abs)) continue; // 절대 경로만
    if (run.gitRoots.some((r) => inside(r, abs))) continue; // git 명령이 돈 레포(tooBig) 안
    try {
      const st = touched(abs, pre);
      if (st) looks.push({ abs, size: st.size, before: snapText(pre) });
    } catch { /* 이 파일만 건너뛴다 */ }
  }
  // 그다음 훑은 뿌리(카드가 아닌 곳): 이름이 나와 loose로 본 파일, git으로 본 레포 안의 파일(따로 놓인 레포 속은 빼고)은 빼고
  if (!run.clock.over()) {
    const looseSet = new Set(Object.keys(snap.loose || {}));
    const gitSeen = (Array.isArray(snap.repos) ? snap.repos : []).filter((r) => r && typeof r.root === 'string' && path.isAbsolute(r.root)).map((r) => r.root);
    const seen = (abs) => looseSet.has(abs) || gitSeen.some((r) => inside(r, abs) && !nestedGit(r, path.dirname(abs)));
    try { looks.push(...walksAfter(snap.walks, { classifyReflog, readRange, skip: seen, networkPath: (p) => networkPath(p) })); } catch { /* 훑기만 건너뛴다 */ }
  }
  run.total += looks.length;
  take(run, looks);
  return { changes: run.out, total: Math.max(run.total, run.out.length) };
}

/** findChanges의 changes만 */
const changesAfter = (snap, opts) => findChanges(snap, opts).changes;

module.exports = {
  pathsInCommand, bareWordsInCommand, classifyReflog, takeBefore, findChanges, changesAfter,
  MAX_REPOS, MAX_FILE_BYTES, MAX_TOTAL_BYTES, MAX_STATUS_ENTRIES, MAX_EVENTS, MAX_READ_BYTES, BUDGET_MS,
  _within: within, // 테스트용(win32 경로를 다른 OS에서도 본다)
};
