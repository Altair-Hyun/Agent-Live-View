// 요청 기록: 요청마다 고친 파일의 전·후 내용, 번호, 세션, 커밋을 디스크에 남긴다.
// 확장(사이드바)과 찾기 명령(history.js)이 함께 쓴다. VS Code 없이 돈다.
//
// ~/.claude/agent-live-view/history/<프로젝트 ID>/
//   project.json            { root }
//   requests/<id>.json      요청 하나
//   blobs/ab/abcdef…        내용 원본. 이름 = git과 같은 지문이라 같은 내용은 한 번만, 커밋도 이 지문으로 찾는다.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');
const { defaultHome, projectId, writeJsonAtomic } = require('./marks');
const { diffLines } = require('./replay');

const DAY = 86_400_000;
const historyDir = (home = defaultHome()) => path.join(home, 'history');
const projectDir = (root, home) => path.join(historyDir(home), projectId(root));
const toRel = (root, file) => path.relative(root, file).split(path.sep).join('/');

// ── 내용 저장 ──
/** git이 내용에 붙이는 이름: sha1("blob <바이트 수>\0" + 내용) */
function gitBlobId(text) {
  const body = Buffer.from(text, 'utf8');
  return crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest('hex');
}

const blobPath = (dir, id) => path.join(dir, 'blobs', id.slice(0, 2), id);

function putBlob(dir, text) {
  const id = gitBlobId(text);
  const f = blobPath(dir, id);
  if (!fs.existsSync(f)) writeTextAtomic(f, text);
  return id;
}

function readBlob(dir, id) {
  try { return fs.readFileSync(blobPath(dir, id), 'utf8'); } catch { return null; }
}

function writeTextAtomic(f, text) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, f);
}

/** 늘어난 줄·줄어든 줄 수(재생과 같은 줄 비교) */
function countLines(before, after) {
  let added = 0, removed = 0;
  for (const [k] of diffLines(before, after).mid) { if (k === '+') added++; else if (k === '-') removed++; }
  return { added, removed };
}

function gitHead(root) {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}

// ── 요청 기록하기 ──
/**
 * 지금 열려 있는 요청(프로젝트 + 세션마다 하나)에 수정을 더한다.
 * 새 질문(close)이 오면 그 프로젝트의 요청은 닫히고, 다음 수정부터 새 요청이 된다.
 */
class Recorder {
  constructor({ home } = {}) {
    this.home = home;
    this.open = new Map(); // `${root}\0${sessionId}` → 요청
  }

  record({ root, agent, session, file, before, after, marks = [], ts = Date.now(), preview = null }) {
    const sid = (session && session.id) || '';
    const key = `${root}\0${sid}`;
    const dir = projectDir(root, this.home);
    let rec = this.open.get(key);
    if (!rec) {
      rec = {
        v: 1, id: `${ts}-${crypto.randomBytes(3).toString('hex')}`, root, agent,
        session: { id: sid || null, transcript: (session && session.transcript) || null },
        startedAt: ts, updatedAt: ts, base: gitHead(root), files: {}, commits: {}, screens: {}, preview,
      };
      this.open.set(key, rec);
      writeJsonAtomic(path.join(dir, 'project.json'), { root });
    }
    const rel = toRel(root, file);
    const f = rec.files[rel] || (rec.files[rel] = { before: putBlob(dir, before), marks: [] });
    f.after = putBlob(dir, after);
    Object.assign(f, countLines(readBlob(dir, f.before) ?? before, after));
    // 저장한 화면 위에 번호 네모를 다시 그릴 수 있게 요소 찾기 단서(selectors·texts)와 색도 남긴다
    f.marks.push(...marks.map((m) => ({
      n: m.n, line: m.line, endLine: m.endLine, label: m.label, where: m.where, agent: m.agent, color: m.color,
      selectors: m.selectors || [], texts: m.texts || [],
    })));
    if (preview && !rec.preview) rec.preview = preview;
    delete rec.commits[rel]; // 후 내용이 바뀌었으니 다시 찾는다
    rec.updatedAt = ts;
    save(rec, this.home);
    return rec;
  }

  /** 그 프로젝트에서 가장 최근에 고친 열린 요청 */
  latest(root) {
    let best = null;
    for (const rec of this.open.values()) if (rec.root === root && (!best || rec.updatedAt > best.updatedAt)) best = rec;
    return best;
  }

  /** 요청에 전·후 화면(저장한 내용의 지문)을 붙인다 */
  setScreen(rec, kind, id) {
    rec.screens = rec.screens || {};
    rec.screens[kind] = id;
    save(rec, this.home);
  }

  /** 그 프로젝트의 열린 요청을 닫는다(새 질문). 닫은 요청 목록을 돌려준다. */
  close(root) {
    const closed = [];
    for (const [k, rec] of this.open) if (rec.root === root) { closed.push(rec); this.open.delete(k); }
    return closed;
  }
}

function save(rec, home) {
  writeJsonAtomic(path.join(projectDir(rec.root, home), 'requests', `${rec.id}.json`), rec);
}

// ── 읽기 ──
function readJson(f) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}

/** 한 프로젝트의 요청들, 최근 것부터 */
function list(root, home) {
  const dir = path.join(projectDir(root, home), 'requests');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => readJson(path.join(dir, n))).filter(Boolean).sort((a, b) => b.startedAt - a.startedAt);
}

/** 기록이 있는 프로젝트 폴더들 */
function projects(home) {
  let names = [];
  try { names = fs.readdirSync(historyDir(home)); } catch { return []; }
  return names.map((id) => readJson(path.join(historyDir(home), id, 'project.json'))).filter((p) => p && p.root).map((p) => p.root);
}

function find(id, home) {
  for (const root of projects(home)) {
    const rec = list(root, home).find((r) => r.id === id);
    if (rec) return rec;
  }
  return null;
}

// ── 정리 ──
/** 최근 maxRequests개, days일 안의 것만 남기고, 어느 요청도 가리키지 않는 내용 파일을 지운다. 지운 요청 수를 돌려준다. */
function prune(root, { maxRequests = 100, days = 15, now = Date.now(), home } = {}) {
  const dir = projectDir(root, home);
  const all = list(root, home);
  let removed = 0;
  const keep = [];
  all.forEach((rec, i) => {
    if (i >= maxRequests || (rec.updatedAt || rec.startedAt) < now - days * DAY) {
      try { fs.unlinkSync(path.join(dir, 'requests', `${rec.id}.json`)); removed++; } catch { /* 이미 없음 */ }
    } else keep.push(rec);
  });
  if (!keep.length) { fs.rmSync(dir, { recursive: true, force: true }); return removed; }
  const used = new Set();
  for (const rec of keep) {
    for (const f of Object.values(rec.files || {})) { used.add(f.before); used.add(f.after); }
    for (const id of Object.values(rec.screens || {})) used.add(id);
  }
  const blobs = path.join(dir, 'blobs');
  let subs = [];
  try { subs = fs.readdirSync(blobs); } catch { /* 없음 */ }
  for (const s of subs) {
    for (const id of fs.readdirSync(path.join(blobs, s))) if (!used.has(id)) fs.rmSync(path.join(blobs, s, id), { force: true });
  }
  return removed;
}

function pruneAll(opts = {}) {
  return projects(opts.home).reduce((n, root) => n + prune(root, opts), 0);
}

/** 기록 지우기: 프로젝트 하나, 또는 root가 없으면 전부 */
function clear(root, home) {
  fs.rmSync(root ? projectDir(root, home) : historyDir(home), { recursive: true, force: true });
}

/** 기록 개수와 디스크 크기 */
function stats(home) {
  let bytes = 0, requests = 0;
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { bytes += fs.statSync(p).size; if (path.basename(d) === 'requests') requests++; }
    }
  };
  walk(historyDir(home));
  return { requests, bytes };
}

// ── 커밋 찾기 ──
function gitAsync(root, args) {
  return new Promise((resolve) => execFile('git', ['-C', root, ...args], { encoding: 'utf8' }, (err, out) => resolve(err ? '' : out)));
}

/**
 * 이 내용이 처음 들어간 커밋 → { hash, subject } | null.
 * 요청 시작 때 커밋(base) 이후의 커밋만 본다: 요청이 옛 내용으로 되돌린 경우 옛 커밋에 잘못 엮이지 않게.
 */
async function findCommit(root, rel, blobId, base) {
  const range = base ? [`${base}..HEAD`] : [];
  const out = await gitAsync(root, ['log', '--reverse', '--format=%H%x09%s', `--find-object=${blobId}`, ...range, '--', rel]);
  const line = out.split('\n').find(Boolean);
  if (!line) return null;
  const [hash, ...subject] = line.split('\t');
  return { hash, subject: subject.join('\t') };
}

/** 아직 커밋을 못 찾은 파일만 찾아 기록에 적는다. 새로 찾은 개수를 돌려준다. */
async function resolveCommits(rec, home) {
  let found = 0;
  for (const [rel, f] of Object.entries(rec.files || {})) {
    if (rec.commits[rel]) continue;
    const c = await findCommit(rec.root, rel, f.after, rec.base);
    if (c) { rec.commits[rel] = c; found++; }
  }
  if (found) save(rec, home);
  return found;
}

// ── 세션 이름 ──
/** 파일을 끝에서부터 줄 단위로 읽어, pick이 값을 돌려주는 첫 줄의 값을 찾는다(큰 대화 파일용) */
function lastMatch(file, pick) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const CHUNK = 64 * 1024;
    let pos = fs.fstatSync(fd).size, rest = Buffer.alloc(0);
    while (pos > 0) {
      const n = Math.min(CHUNK, pos);
      pos -= n;
      const buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, pos);
      const all = Buffer.concat([buf, rest]);
      const cut = pos > 0 ? all.indexOf(10) : -1; // 맨 앞 조각은 줄 중간일 수 있어 다음 번으로 넘긴다
      const lines = all.subarray(cut + 1).toString('utf8').split('\n');
      rest = all.subarray(0, cut + 1);
      for (let i = lines.length - 1; i >= 0; i--) { const v = lines[i] && pick(lines[i]); if (v) return v; }
    }
    return null;
  } finally { fs.closeSync(fd); }
}

const nameCache = new Map(); // 파일 → { size, name }

/** 기록의 세션 이름(없으면 null). 매번 읽어서, 세션 이름을 바꾸면 바뀐 이름이 보인다. */
function sessionName(rec, env = process.env) {
  const s = rec && rec.session;
  if (!s || !s.id) return null;
  if (rec.agent === 'Codex') {
    const f = path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'session_index.jsonl');
    return lastMatch(f, (l) => { const o = parse(l); return o && o.id === s.id && o.thread_name; });
  }
  if (!s.transcript) return null;
  let size;
  try { size = fs.statSync(s.transcript).size; } catch { return null; }
  const hit = nameCache.get(s.transcript);
  if (hit && hit.size === size) return hit.name;
  const name = lastMatch(s.transcript, (l) => {
    if (!l.includes('"custom-title"') && !l.includes('"summary"')) return null;
    const o = parse(l);
    return o && ((o.type === 'custom-title' && o.customTitle) || (o.type === 'summary' && o.summary));
  });
  nameCache.set(s.transcript, { size, name });
  return name;
}

function parse(l) { try { return JSON.parse(l); } catch { return null; } }

// ── 보여 주기(찾기 명령·사이드바 공용) ──
/** 2026-12-14 20:31 (현지 시각) */
function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 요청 전체의 파일 수와 늘어난·줄어든 줄 수 */
function totals(rec) {
  const fs_ = Object.values(rec.files || {});
  return { files: fs_.length, added: fs_.reduce((n, f) => n + (f.added || 0), 0), removed: fs_.reduce((n, f) => n + (f.removed || 0), 0) };
}

// ── 찾기 ──
/** 낱말이 모두 들어간 요청(세션 이름·에이전트·파일·번호 설명·커밋 메시지에서) */
function search(words, { root, home, env } = {}) {
  const ws = words.map((w) => w.toLowerCase()).filter(Boolean);
  const out = [];
  for (const r of root ? [root] : projects(home)) {
    for (const rec of list(r, home)) {
      const hay = [sessionName(rec, env), rec.agent, ...Object.keys(rec.files),
        ...Object.values(rec.files).flatMap((f) => f.marks.map((m) => m.label)),
        ...Object.values(rec.commits || {}).map((c) => c && c.subject)].filter(Boolean).join('\n').toLowerCase();
      if (ws.every((w) => hay.includes(w))) out.push(rec);
    }
  }
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

module.exports = {
  historyDir, projectDir, gitBlobId, putBlob, readBlob, countLines, Recorder, save, list, projects, find,
  prune, pruneAll, clear, stats, findCommit, resolveCommits, sessionName, search, fmtTime, totals,
};
