// 처리 흐름: Orca 전달 폴더의 수정 이벤트 → 패널 재생 계획·번호·요청 기록·브라우저 칸.
// VS Code 확장(extension.js)의 화면 밖 로직(normalizeEvent, scanInbox, pump, recordMarks, recordHistory,
// onSnapshot, getScreen, checkResets, pruneHistory)을 옮겼다. 화면은 그리지 않고 패널에 보낼 메시지만 만든다:
//   'replay.play'  수정 한 건의 재생 계획(패널이 혼자 한 글자씩 재생한다. 글자마다 보내지 않는다)
//   'replay.reset' 새 요청이 시작됨(그 프로젝트의 번호가 비워짐)
//   'state'        브라우저 칸을 못 열었을 때 패널이 띄울 중계 주소
// 공유 lib에는 home을 늘 직접 넘긴다(환경 변수에 기대지 않는다).
'use strict';
const fs = require('fs');
const nodePath = require('path');
const { changesFromEvent, typingPlan } = require('../shared/lib/replay');
const { describeOp, loadMarks, saveMarks, marksFile, resetMarks, projectRoot: sharedProjectRoot } = require('../shared/lib/marks');
const { UI_FILE_RE } = require('../shared/lib/devserver');
const history = require('../shared/lib/history');
const { inboxDir } = require('./home');
const { HTML_RE } = require('./static-files');

const STALE_MS = 60_000;
const BASH_TYPING_MAX = 5; // 한 Bash가 바꾼 파일이 이보다 많으면 타이핑 없이 결과만
// 워커→패널 메시지는 256 KiB까지다. 보낼 메시지를 직렬화한 UTF-8 바이트로 잰다(재생 단계·이스케이프 포함)
const POST_MAX_BYTES = 250 * 1024;
const AGENT_COLORS = { 'Claude Code': '#D97757', Codex: '#3B82F6' };
const OTHER_COLOR = '#A855F7';
/** 에이전트별 켜기/끄기 설정. 목록에 없는 에이전트는 늘 보여 준다 */
const AGENT_SETTINGS = { 'Claude Code': 'agentsClaudeCode', Codex: 'agentsCodex' };

const norm = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

/** 웹 화면에 보낼 번호: 화면 파일(JSX·CSS·HTML·Vue 등)의 수정만. 나머지는 사이드바 패널에서만 보인다 */
const webMarks = (marks) => marks.filter((m) => UI_FILE_RE.test(m.file || ''));
const sizeOf = (x) => Buffer.byteLength(JSON.stringify(x));

/**
 * 훅이 전을 모른 Bash 수정(original이 글이 아님: 큰 파일·스냅숏 상한·LFS 포인터 등)은 결과만 보여 준다(재생 단계·번호·기록 없음).
 * 공유 changesFromEvent에 맡기면 previous ?? ''로 "통째로 새로 쓴 파일"이 되어, 기록의 전이 빈 글로 남는다
 */
function resultOnly(ev) {
  const after = ev.snapshots && ev.snapshots[ev.file];
  return typeof after === 'string' ? [{ file: ev.file, before: after, after, ops: [] }] : [];
}

function normalizeEvent(ev) {
  const out = { ...ev };
  out.snapshots = Object.fromEntries(Object.entries(ev.snapshots || {}).map(([k, v]) => [k, norm(v)]));
  if (Array.isArray(ev.edits)) out.edits = ev.edits.map((e) => ({ old: norm(e.old), new: norm(e.new) }));
  out.original = norm(ev.original);
  out.patch = norm(ev.patch);
  return out;
}

/**
 * @param {{
 *   home: string, settings: () => object, post: (event: string, payload: object) => void,
 *   focused: () => string|null, workspaceFor: (root: string) => Promise<string|null>,
 *   agentWorkspace?: (ids: { session: string|null, pane: string|null }) => Promise<string|null>,
 *   proxies: { ensure(origin: string, root: string): Promise<{origin: string, viewers: number}>, broadcast(root: string, ev: object): void },
 *   browser: { ensure(a: object): Promise<{action: string, url: string|null}>, reload?(a: object): Promise<boolean> },
 *   statics?: { urlFor(root: string, file: string): Promise<string|null>, originOf(root: string): Promise<string|null> },
 *   openPanel: () => Promise<void>, log?: (s: string) => void, now?: () => number,
 *   path?: typeof nodePath, projectRoot?: (dir: string) => string,
 * }} deps
 */
function createPipeline(deps) {
  const P = deps.path || nodePath;
  const projectRoot = deps.projectRoot || sharedProjectRoot;
  // 파일 경로를 실제 경로로: 링크(macOS /var → /private/var)나 Windows 8.3 짧은 이름(RUNNER~1)으로 와도
  // git이 돌려주는 프로젝트 경로와 같은 모양이 되게. 없는 파일이면 그대로
  const realpath = deps.realpath || ((p) => { try { return fs.realpathSync.native(p); } catch { return p; } });
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  const { home } = deps;
  const inbox = inboxDir(home);
  const recorder = new history.Recorder({ home });

  const lastShown = new Map();   // 파일 → 마지막으로 보여 준 내용(Write에 원본이 없을 때의 시작점)
  const knownRoots = new Set();  // 번호가 있는 프로젝트(번호 파일이 사라지면 새 요청)
  const staleRoots = new Set();  // 새 요청이 시작된 프로젝트: 다음 첫 재생이 newRequest
  const panelShown = new Set();  // 이번 요청에서 패널을 이미 꺼낸 프로젝트
  const current = new Map();     // `${root}\0${file}` → 이번 요청의 그 파일 마지막 재생
  const rootByOrigin = new Map(); // 개발 서버 origin → 프로젝트(화면을 기록에 붙일 때)
  const nextBefore = new Map();  // 프로젝트 → 다음 요청의 "전" 화면 후보
  const rootsBySession = new Map(); // 세션 → 그 세션이 이번 요청에서 고친 프로젝트들(세션 폴더 밖 프로젝트도 함께 새 요청으로)
  const queue = [];
  let pumping = null;
  let seq = 0;
  let fallback = null;

  const agentOn = (agent) => { const k = AGENT_SETTINGS[agent]; return !k || deps.settings()[k] !== false; };
  const relOf = (root, file) => (P.relative(root, file) || P.basename(file)).split(P.sep).join('/');
  const limits = () => { const s = deps.settings(); return { maxRequests: s.historyMaxRequests, days: s.historyDays, home }; };

  /** 전달 폴더를 읽어 줄에 세우고, 줄이 빌 때까지 처리한다 */
  async function scan() {
    let names = [];
    try { names = fs.readdirSync(inbox); } catch { /* 아직 없음 */ }
    const t = now();
    for (const name of names.sort()) {
      const full = nodePath.join(inbox, name);
      const old = () => { try { return t - fs.statSync(full).mtimeMs > STALE_MS; } catch { return false; } };
      if (name.startsWith('.') || !name.endsWith('.json')) { if (old()) { try { fs.unlinkSync(full); } catch { /* */ } } continue; }
      let ev;
      try { ev = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { if (old()) { try { fs.unlinkSync(full); } catch { /* */ } } continue; }
      try { fs.unlinkSync(full); } catch { continue; } // 가져가기(이미 다른 쪽이 가져갔으면 건너뜀)
      if (t - (ev.ts || 0) > STALE_MS) { log(`오래된 이벤트 버림: ${name}`); continue; }
      if (!deps.settings().enabled) { log('꺼져 있어 이벤트 버림'); continue; }
      const n = normalizeEvent(ev);
      if (!agentOn(n.agent)) { log(`${n.agent} 끔: 이벤트 버림`); continue; }
      queue.push(n);
    }
    return pump();
  }

  function pump() {
    if (pumping) return pumping;
    if (!queue.length) return Promise.resolve();
    pumping = (async () => {
      // 한 번 양보한다: 기다릴 일 없이 끝나면 finally(pumping = null)가 위 대입보다 먼저 돌아 pumping이 영영 남는다
      await null;
      try {
        while (queue.length) {
          const ev = queue.shift();
          let changes = [];
          try {
            changes = ev.bash && typeof ev.original !== 'string' ? resultOnly(ev) : changesFromEvent(ev, { previous: (f) => lastShown.get(f) });
          } catch (e) { log(`변경 읽기 오류: ${e.message}`); }
          log(`${ev.agent}${ev.subagent ? `·${ev.subagent}` : ''} ${ev.tool}: ${changes.map((c) => P.basename(c.file)).join(', ') || '(바뀐 파일 없음)'}`);
          for (const c of changes) {
            try { await playChange(ev, c); } catch (e) { log(`처리 오류: ${e && e.stack}`); }
          }
        }
      } finally { pumping = null; }
    })();
    return pumping;
  }

  async function playChange(ev, raw) {
    // 동시에 도는 Bash 명령이 같은 파일을 같은 내용으로 바꾼 중복은 번호·기록·재생 없이 건너뛴다
    if (ev.bash && lastShown.get(raw.file) === raw.after) { log(`Bash 중복 건너뜀: ${P.basename(raw.file)}`); return; }
    const s = deps.settings();
    const change = { ...raw, file: realpath(raw.file) };
    const agent = ev.agent || 'Agent';
    const label = ev.subagent ? `${agent} · ${ev.subagent}` : agent;
    const color = AGENT_COLORS[agent] || OTHER_COLOR;
    const root = projectRoot(P.dirname(change.file));
    const rel = relOf(root, change.file);
    // 워크스페이스: 에이전트가 도는 곳(세션 폴더)을 담는 Orca 워크스페이스. 사용자는 그 채팅을 보고 있으므로
    // 다른 워크스페이스의 파일을 고쳐도 거기서 재생한다. 세션 폴더가 워크스페이스가 아니면 이 파일을 담는 워크스페이스(없으면 null)
    // 가장 먼저 Orca가 알려 주는 카드(에이전트의 세션·칸 → 카드): 세션 폴더나 파일이 다른 카드에 있어도 맞는다
    let workspaceId = null;
    if (deps.agentWorkspace && ev.orca && typeof ev.orca === 'object') {
      try { workspaceId = (await deps.agentWorkspace(ev.orca)) ?? null; } catch (e) { log(`카드 찾기 실패: ${e && e.message}`); }
    }
    workspaceId = workspaceId ?? (ev.cwd ? await deps.workspaceFor(ev.cwd) : null) ?? await deps.workspaceFor(change.file);
    log(`카드 ${workspaceId ?? '(없음)'} ← ${P.basename(change.file)}`);
    const sid = ev.session && ev.session.id;
    if (sid) { if (!rootsBySession.has(sid)) rootsBySession.set(sid, new Set()); rootsBySession.get(sid).add(root); }
    const { ops } = change;

    const canOpen = workspaceId !== null && s.openBrowser; // Orca 워크스페이스가 아니면 열 곳이 없다
    let previewUrl = ev.preview_url || null;
    let fromFiles = false; // 개발 서버 없이 파일 서버로 연 화면: HMR이 없으니 고칠 때마다 다시 읽는다
    if (!previewUrl && canOpen && deps.statics) {
      try {
        if (HTML_RE.test(change.file)) fromFiles = !!(previewUrl = await deps.statics.urlFor(root, change.file));
        else if (UI_FILE_RE.test(change.file)) await reloadWeb(root, workspaceId, await deps.statics.originOf(root));
      } catch (e) { log(`파일 서버 오류: ${e.message}`); }
    }
    let preview = null;
    try { preview = previewUrl ? new URL(previewUrl).origin : null; } catch { /* 주소 아님 */ }
    // 브라우저 칸을 먼저: 번호가 그 화면으로 가게(VS Code와 같은 순서)
    if (preview && canOpen) await openWeb(root, workspaceId, previewUrl, preview, fromFiles);
    const { fresh, all } = recordMarks(root, change, ops, label, color, rel);
    if (ops.length) recordHistory(ev, change, root, fresh, preview);
    lastShown.set(raw.file, change.after); // 다음 이벤트의 changesFromEvent는 이벤트에 적힌 경로로 찾는다

    // 한 Bash가 바꾼 파일이 많으면(6개 이상) 타이핑 없이 결과만 보여 준다. total: 훅이 찾은 수(상한에 걸려 count보다 클 수 있다)
    const batch = ev.bash && ev.bash.count > BASH_TYPING_MAX ? {
      id: ev.bash.id, index: ev.bash.index, count: ev.bash.count,
      total: Number.isFinite(ev.bash.total) && ev.bash.total > ev.bash.count ? ev.bash.total : ev.bash.count,
    } : null;
    const budget = Math.min(3500, Math.max(400, 6000 / Math.max(1, ops.length)));
    const play = {
      id: `${ev.ts || now()}-${++seq}`, root, workspaceId, file: change.file, rel, agent, label, color,
      newRequest: staleRoots.delete(root), typing: s.typingReplay !== false && !batch, highlightSeconds: Number(s.highlightSeconds) || 0,
      before: change.before, after: change.after,
      ops: ops.map((op) => ({ at: op.at, del: op.del, ins: op.ins, steps: typingPlan(op.ins, { cps: s.typingSpeed, maxMs: budget }) })),
      marks: s.numberBadges ? all.filter((m) => m.file === change.file).map((m) => ({ n: m.n, line: m.line, color: m.color })) : [],
      large: false, batch,
    };
    // 한도를 넘으면 재생 없이 결과만, 결과만으로도 넘으면 내용 없이(패널은 "커서 보여 주지 않음")
    if (sizeOf(play) > POST_MAX_BYTES) Object.assign(play, { large: true, before: null, ops: null });
    if (sizeOf(play) > POST_MAX_BYTES) play.after = null;
    // 보고 있는 워크스페이스의 이번 요청 첫 수정이면 패널을 앞으로(재생을 놓치지 않게). 보내기 전에 열어 둔다
    if (workspaceId !== null && workspaceId === deps.focused() && !panelShown.has(root)) {
      panelShown.add(root);
      try { await deps.openPanel(); } catch (e) { log(`패널 열기 오류: ${e.message}`); }
    }
    deps.post('replay.play', play);
    // 보낸 뒤에 기억한다: 패널이 열리며 받는 current()에 이 재생이 결과로 먼저 들어가 깜빡이지 않게
    current.set(`${root}\0${change.file}`, play);
  }

  /** 중계 서버는 프로젝트(번호) 단위, 브라우저 칸은 그 파일의 워크스페이스에 연다 */
  async function openWeb(root, workspace, devUrl, origin, reload) {
    try {
      const proxy = await deps.proxies.ensure(origin, root);
      rootByOrigin.set(origin, root);
      const r = await deps.browser.ensure(reload ? { root: workspace, devUrl, proxy, reload } : { root: workspace, devUrl, proxy });
      if (r.action === 'fallback') { fallback = r.url; deps.post('state', { fallbackUrl: r.url }); }
    } catch (e) { log(`브라우저 칸 오류: ${e.message}`); }
  }

  /** 파일 서버로 연 화면을 지금 주소 그대로 다시 읽는다(같은 프로젝트의 CSS·JS가 바뀌었을 때) */
  async function reloadWeb(root, workspace, origin) {
    if (!origin || !deps.browser.reload) return;
    try {
      const proxy = await deps.proxies.ensure(origin, root);
      await deps.browser.reload({ root: workspace, proxy });
    } catch (e) { log(`브라우저 칸 오류: ${e.message}`); }
  }

  /** 이번 수정의 작업마다 번호를 매겨 저장하고 브라우저로 보낸다(번호 네모를 꺼도 번호는 기록한다) */
  function recordMarks(root, change, ops, label, color, rel) {
    const marks = loadMarks(root, home);
    if (!ops.length) return { fresh: [], all: marks };
    const fresh = ops.map((op, i) => {
      const d = describeOp(change.file, change.after, op);
      return { n: marks.length + i + 1, agent: label, color, file: change.file, where: `${rel}:${d.line}`, ...d };
    });
    const all = marks.concat(fresh);
    saveMarks(root, all, home);
    knownRoots.add(root);
    // 웹 화면에는 화면 파일의 번호만 보낸다. 이번 수정이 화면 파일이 아니면 웹 화면은 그대로 둔다
    const web = webMarks(fresh);
    if (deps.settings().numberBadges && web.length) deps.proxies.broadcast(root, { type: 'marks', marks: webMarks(all), flash: web.map((m) => m.n) });
    return { fresh, all };
  }

  function recordHistory(ev, change, root, fresh, preview) {
    try {
      const rec = recorder.record({ root, agent: ev.agent || 'Agent', session: ev.session, file: change.file, before: change.before, after: change.after, marks: fresh, ts: ev.ts || now(), preview });
      if (!rec.screens.before && nextBefore.has(root)) { recorder.setScreen(rec, 'before', nextBefore.get(root)); nextBefore.delete(root); }
    } catch (e) { log(`기록 오류: ${e.message}`); }
  }

  /** 페이지가 떠 보낸 화면: "전"은 다음 요청 몫으로 두고, "후"는 지금 요청에 붙인다 */
  function onSnapshot(origin, snap) {
    const root = rootByOrigin.get(origin);
    if (!root || !snap || typeof snap.html !== 'string') return;
    try {
      const { kind, ...data } = snap;
      const id = history.putBlob(history.projectDir(root, home), JSON.stringify(data));
      if (kind === 'before') { nextBefore.set(root, id); return; }
      const rec = recorder.latest(root);
      if (!rec) return;
      if (rec.screens.after !== id) recorder.setScreen(rec, 'after', id);
      nextBefore.set(root, id); // 새 질문 때 화면을 못 뜨면 이 "후"가 다음 요청의 "전"
    } catch (e) { log(`화면 저장 오류: ${e.message}`); }
  }

  /** 중계 주소 screen/<요청 ID>/<before|after> → 저장한 화면과, "후"면 그 요청의 번호 */
  function getScreen(key) {
    const [id, kind] = String(key).split('/');
    const rec = history.find(id, home);
    const blob = rec && rec.screens && rec.screens[kind];
    if (!blob) return null;
    const text = history.readBlob(history.projectDir(rec.root, home), blob);
    if (!text) return null;
    const marks = kind === 'after' ? Object.values(rec.files).flatMap((f) => f.marks) : [];
    return { snap: JSON.parse(text), marks };
  }

  /** 보관 기준(개수·기간)을 넘은 기록을 지운다. root가 없으면 모든 프로젝트 */
  function pruneHistory(root) {
    try { return root ? history.prune(root, limits()) : history.pruneAll(limits()); } catch (e) { log(`기록 정리 오류: ${e.message}`); return 0; }
  }

  /** 질문 훅이 번호를 비웠으면(새 요청) 화면의 번호도 비우고 새 요청으로 표시한다 */
  function checkResets() {
    const resets = [...knownRoots].filter((root) => !fs.existsSync(marksFile(root, home)));
    // 질문 훅은 세션 폴더(cwd)의 번호만 비운다. 그 세션이 세션 폴더 밖에서 고친 프로젝트도 함께 새 요청으로
    for (const [sid, roots] of [...rootsBySession]) {
      if (!resets.some((r) => roots.has(r))) continue;
      for (const r of roots) if (!resets.includes(r) && knownRoots.has(r)) { resetMarks(r, home); resets.push(r); }
      rootsBySession.delete(sid);
    }
    for (const root of resets) {
      knownRoots.delete(root);
      staleRoots.add(root);
      panelShown.delete(root);
      for (const k of [...current.keys()]) if (k.startsWith(`${root}\0`)) current.delete(k);
      recorder.close(root);
      pruneHistory(root);
      deps.proxies.broadcast(root, { type: 'capture', kind: 'before' }); // 아직 고치기 전 = 다음 요청의 "전" 화면
      deps.proxies.broadcast(root, { type: 'reset' });
      deps.post('replay.reset', { root });
    }
  }

  /** 다시 열린 패널이 탭을 되살릴 수 있게: 이번 요청의 파일마다 마지막 결과(재생 없이) */
  const currentPlays = () => [...current.values()].map((p) => ({ ...p, typing: false, before: null, ops: null }));

  return {
    scan, checkResets, onSnapshot, getScreen, pruneHistory,
    current: currentPlays,
    fallbackUrl: () => fallback,
    knownRoots: () => [...knownRoots],
  };
}

module.exports = { createPipeline, normalizeEvent, webMarks, STALE_MS, POST_MAX_BYTES, AGENT_COLORS };
