// Agent Live View
// 훅(~/.claude/hooks/agent-live-view-edit.sh)이 남긴 전달 파일을 읽어, 에이전트가 고친 내용을
// "재생 전용 보기 창"에서 사람이 타이핑하듯 보여 준다.
//   - 이름 붙은 커서(Claude Code 주황 / Codex 파랑), 지울 부분은 잠깐 빨갛게 선택 후 삭제
//   - 재생이 끝나면 바뀐 줄을 초록색으로 강조하고 서서히 옅어진다
//   - 화면 파일이면 개발 서버를 VS Code 내장 브라우저로 에이전트 칸 아래에 띄운다
// 실제 파일은 절대 건드리지 않는다. 키보드 초점도 사용자가 쓰던 칸에 둔다.
'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { changesFromEvent, diffOps, insertedRanges, typingPlan } = require('./lib/replay');
const { describeOp, loadMarks, saveMarks, marksFile, projectRoot } = require('./lib/marks');
const { createProxy } = require('./lib/proxy');

const SCHEME = 'agent-live-view';
const INBOX = path.join(os.homedir(), '.claude', 'agent-live-view', 'inbox');
const STALE_MS = 60_000;
const AGENT_COLORS = { 'Claude Code': '#D97757', Codex: '#3B82F6' };
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

let log;
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const cfg = () => vscode.workspace.getConfiguration('agentLiveView');
const norm = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

// ───────────────────────── 재생 전용 문서 ─────────────────────────
/** 가상 문서 내용. key = uri.toString() */
const contents = new Map();
/** 가상 문서 → 실제 파일 경로 */
const realFileOf = new Map();
/** 파일별 마지막으로 보여 준 최종 내용(Write에 원본이 없을 때의 시작점) */
const lastShown = new Map();
const changeEmitter = new vscode.EventEmitter();

const provider = {
  onDidChange: changeEmitter.event,
  provideTextDocumentContent: (uri) => contents.get(uri.toString()) ?? '',
};

function virtualUri(file, agent) {
  return vscode.Uri.from({ scheme: SCHEME, path: `${file} · ${agent}` });
}

/** 가상 문서 내용을 바꾸고, 편집기에 실제로 반영될 때까지(최대 400ms) 기다린다. */
async function setContent(uri, text) {
  const key = uri.toString();
  contents.set(key, text);
  const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
  changeEmitter.fire(uri);
  if (!doc) return;
  if (doc.getText() === text) return;
  await new Promise((resolve) => {
    const timer = setTimeout(done, 400);
    const sub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === key && e.document.getText() === text) done();
    });
    function done() { clearTimeout(timer); sub.dispose(); resolve(); }
  });
}

function posAt(text, offset) {
  let line = 0, last = -1;
  for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) { line++; last = i; }
  return new vscode.Position(line, offset - last - 1);
}

function editorFor(uri) {
  const key = uri.toString();
  return vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === key);
}

// ───────────────────────── 꾸밈(커서·이름표·강조) ─────────────────────────
const decoCache = new Map();
function decoTypes(agent) {
  if (decoCache.has(agent)) return decoCache.get(agent);
  const color = AGENT_COLORS[agent] || '#A855F7';
  const types = {
    caret: vscode.window.createTextEditorDecorationType({
      before: {
        contentText: '​',
        textDecoration: `none; position: absolute; display: inline-block; width: 2px; height: 1.3em;`
          + ` background: ${color}; margin-left: -1px; z-index: 20; pointer-events: none;`,
      },
    }),
    selection: vscode.window.createTextEditorDecorationType({
      backgroundColor: 'rgba(244, 63, 94, 0.32)',
      border: '1px solid rgba(244, 63, 94, 0.65)',
      borderRadius: '2px',
    }),
    activeLine: vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: hexA(color, 0.07),
    }),
  };
  decoCache.set(agent, types);
  return types;
}

/** 이름표는 글자마다 내용이 달라서 에이전트+이름 조합별로 만든다. */
const tagCache = new Map();
function tagType(agent, label) {
  const k = `${agent}\u0000${label}`;
  if (tagCache.has(k)) return tagCache.get(k);
  const color = AGENT_COLORS[agent] || '#A855F7';
  const t = vscode.window.createTextEditorDecorationType({
    after: {
      contentText: label,
      color: '#ffffff',
      backgroundColor: color,
      fontWeight: '600',
      textDecoration: 'none; position: absolute; transform: translate(-1px, -100%); z-index: 21;'
        + ' font-size: 10.5px; line-height: 1.45; padding: 0 6px; border-radius: 4px 4px 4px 0;'
        + ' white-space: nowrap; pointer-events: none; font-family: -apple-system, system-ui, sans-serif;'
        + ' box-shadow: 0 1px 3px rgba(0,0,0,0.25); letter-spacing: 0.1px;',
    },
  });
  tagCache.set(k, t);
  return t;
}

const FADE_STEPS = [0.30, 0.24, 0.18, 0.13, 0.08, 0.04];
const highlightTypes = FADE_STEPS.map((a, i) => vscode.window.createTextEditorDecorationType({
  isWholeLine: true,
  backgroundColor: `rgba(46, 204, 113, ${a})`,
  ...(i === 0 ? {
    overviewRulerColor: 'rgba(46, 204, 113, 0.9)',
    overviewRulerLane: vscode.OverviewRulerLane.Full,
    borderWidth: '0 0 0 3px', borderStyle: 'solid', borderColor: 'rgba(46, 204, 113, 0.9)',
  } : {}),
}));

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function showCaret(uri, agent, label, offset) {
  const ed = editorFor(uri);
  if (!ed) return null;
  const p = posAt(contents.get(uri.toString()), offset);
  const r = new vscode.Range(p, p);
  const d = decoTypes(agent);
  ed.setDecorations(d.caret, [r]);
  ed.setDecorations(tagType(agent, label), [r]);
  ed.setDecorations(d.activeLine, [r]);
  return ed;
}

function clearCaret(uri, agent, label) {
  const ed = editorFor(uri);
  if (!ed) return;
  const d = decoTypes(agent);
  for (const t of [d.caret, d.selection, d.activeLine, tagType(agent, label)]) ed.setDecorations(t, []);
}

/** 화면 밖이면 부드럽게 가운데로. 이미 보이면 움직이지 않는다(덜 어지럽게). */
function follow(ed, offset, text) {
  const p = posAt(text, offset);
  ed.revealRange(new vscode.Range(p, p), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

async function highlight(uri, ranges, text, seconds) {
  if (!seconds || !ranges.length) return;
  const lines = new Map();
  for (const [s, e] of ranges) {
    const a = posAt(text, s).line;
    const b = posAt(text, Math.max(s, e - (text[e - 1] === '\n' ? 1 : 0))).line;
    for (let l = a; l <= b; l++) lines.set(l, new vscode.Range(l, 0, l, 0));
  }
  const rs = [...lines.values()];
  const hold = Math.max(0, seconds * 1000 - 1500);
  const set = (i) => {
    const ed = editorFor(uri);
    if (!ed) return;
    highlightTypes.forEach((t, j) => ed.setDecorations(t, j === i ? rs : []));
  };
  set(0);
  await sleep(hold);
  for (let i = 1; i < highlightTypes.length; i++) { set(i); await sleep(1500 / highlightTypes.length); }
  set(-1);
}

// ───────────────────────── 칸 배치 ─────────────────────────
let agentColumn = null;

function groupExists(col) {
  return col && vscode.window.tabGroups.all.some((g) => g.viewColumn === col);
}

async function showAgentDoc(uri, languageId) {
  const doc = await vscode.workspace.openTextDocument(uri);
  if (languageId && doc.languageId !== languageId) {
    try { await vscode.languages.setTextDocumentLanguage(doc, languageId); } catch { /* 없는 언어면 그대로 */ }
  }
  const viewColumn = groupExists(agentColumn) ? agentColumn : vscode.ViewColumn.Beside;
  // 미리 보기 탭으로 열어 다음 파일이 같은 자리를 차지하게 한다(에이전트 칸은 탭 하나).
  const ed = await vscode.window.showTextDocument(doc, { viewColumn, preserveFocus: true, preview: true });
  agentColumn = ed.viewColumn;
  await closeOtherAgentTabs(uri);
  return ed;
}

/** 지금 재생 중인 문서 말고 남은 재생 탭을 닫는다(미리 보기가 꺼져 있거나 탭이 고정된 경우 대비). */
async function closeOtherAgentTabs(keep) {
  const keepKey = keep.toString();
  const stale = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => {
    const u = t.input instanceof vscode.TabInputText ? t.input.uri : null;
    return u && u.scheme === SCHEME && u.toString() !== keepKey;
  });
  if (!stale.length) return;
  for (const t of stale) contents.delete(t.input.uri.toString());
  try { await vscode.window.tabGroups.close(stale, true); } catch { /* 이미 닫힘 */ }
}

const FOCUS_GROUP = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth']
  .map((n) => `workbench.action.focus${n}EditorGroup`);

async function restoreFocus(col) {
  const cmd = FOCUS_GROUP[(col || 1) - 1];
  if (cmd) await vscode.commands.executeCommand(cmd);
}

// ───────────────────────── 내장 브라우저 ─────────────────────────
let browserTab = null; // 우리가 연 브라우저 탭

function tabAlive(tab) {
  return tab && vscode.window.tabGroups.all.some((g) => g.tabs.includes(tab));
}

function waitForNewTab(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { sub.dispose(); resolve(null); }, ms);
    const sub = vscode.window.tabGroups.onDidChangeTabs((e) => {
      if (!e.opened.length) return;
      clearTimeout(timer); sub.dispose(); resolve(e.opened[0]);
    });
  });
}

/** Relay address per dev server: origin → { proxy, root } */
const proxies = new Map();
const overlaySource = () => fs.readFileSync(path.join(__dirname, 'media', 'overlay.js'), 'utf8');

async function ensureProxy(origin, root) {
  let p = proxies.get(origin);
  if (!p) {
    p = { proxy: await createProxy(origin, overlaySource), root };
    proxies.set(origin, p);
    log.appendLine(`Relay address: ${origin} → ${p.proxy.origin}`);
  }
  p.root = root;
  return p.proxy;
}

function broadcast(root, ev) {
  for (const p of proxies.values()) if (p.root === root) p.proxy.broadcast(ev);
}

async function ensureBrowser(devUrl, agentUri, root) {
  if (!cfg().get('openBrowser')) return;
  let d;
  try { d = new URL(devUrl); } catch { return; }
  if (!/^https?:$/.test(d.protocol) || !LOCAL_HOSTS.has(d.hostname)) return;
  let proxy;
  try { proxy = await ensureProxy(d.origin, root); } catch (e) { log.appendLine(`Relay address failed: ${e && e.message}`); return; }
  const u = new URL(d.pathname + d.search, proxy.origin);
  const url = u.href;

  if (tabAlive(browserTab)) {
    const g = vscode.window.tabGroups.all.find((x) => x.tabs.includes(browserTab));
    if (browserTab.isActive && g) return; // 이미 보이는 중: 개발 서버(HMR)가 알아서 갱신
  }
  const userCol = vscode.window.tabGroups.activeTabGroup.viewColumn;
  const existed = tabAlive(browserTab);
  try {
    if (!existed) {
      // 에이전트 칸을 잠깐 활성화해서 그 칸에 열고, 아래 칸으로 옮긴다.
      await vscode.window.showTextDocument(agentUri, { viewColumn: agentColumn, preserveFocus: false, preview: true });
      const opened = waitForNewTab(5000);
      await vscode.commands.executeCommand('workbench.action.browser.open', { url, reuseUrlFilter: u.origin });
      browserTab = await opened;
      await vscode.commands.executeCommand('workbench.action.moveEditorToBelowGroup');
      browserTab = vscode.window.tabGroups.activeTabGroup.activeTab || browserTab;
      log.appendLine(`브라우저 열림: ${u.origin} (탭 ${browserTab ? browserTab.label : '?'})`);
    } else {
      await vscode.commands.executeCommand('workbench.action.browser.open', { url, reuseUrlFilter: u.origin });
      log.appendLine(`브라우저 다시 보이기: ${u.origin}`);
    }
  } catch (e) {
    log.appendLine(`브라우저 열기 실패: ${e && e.message}`);
  } finally {
    await restoreFocus(userCol);
  }
}

// ───────────────────────── Numbers (marks) ─────────────────────────
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
const knownRoots = new Set();
const badgeCache = new Map();

function badgeType(color, n) {
  const k = `${color}\u0000${n}`;
  if (badgeCache.has(k)) return badgeCache.get(k);
  const t = vscode.window.createTextEditorDecorationType({
    after: {
      contentText: n <= CIRCLED.length ? CIRCLED[n - 1] : String(n),
      color: '#ffffff',
      backgroundColor: color,
      fontWeight: '600',
      margin: '0 0 0 14px',
      textDecoration: 'none; border-radius: 9px; padding: 0 5px; font-size: 11px;',
    },
  });
  badgeCache.set(k, t);
  return t;
}

/** Puts the number badges for this file on the replay tab (clears any other badges first) */
function applyCodeBadges(uri, file, root) {
  const ed = editorFor(uri);
  if (!ed) return;
  for (const t of badgeCache.values()) ed.setDecorations(t, []);
  const byType = new Map();
  for (const m of loadMarks(root).filter((x) => x.file === file)) {
    const l = Math.min(m.line - 1, ed.document.lineCount - 1);
    const t = badgeType(m.color, m.n);
    if (!byType.has(t)) byType.set(t, []);
    byType.get(t).push(new vscode.Range(ed.document.lineAt(l).range.end, ed.document.lineAt(l).range.end));
  }
  for (const [t, rs] of byType) ed.setDecorations(t, rs);
}

function clearCodeBadges() {
  for (const ed of vscode.window.visibleTextEditors) {
    if (ed.document.uri.scheme !== SCHEME) continue;
    for (const t of badgeCache.values()) ed.setDecorations(t, []);
  }
}

/** Give this change's replay ops numbers, save them, and send them to the browser */
function recordMarks(root, change, ops, agentLabel, color) {
  if (!ops.length) return;
  const marks = loadMarks(root);
  const rel = path.relative(root, change.file) || path.basename(change.file);
  const fresh = ops.map((op, i) => {
    const d = describeOp(change.file, change.after, op);
    return { n: marks.length + i + 1, agent: agentLabel, color, file: change.file, where: `${rel}:${d.line}`, ...d };
  });
  const all = marks.concat(fresh);
  saveMarks(root, all);
  knownRoots.add(root);
  broadcast(root, { type: 'marks', marks: all, flash: fresh.map((m) => m.n) });
  log.appendLine(`Numbers ${fresh.map((m) => m.n).join(',')}: ${fresh.map((m) => m.label).join(' | ')}`);
}

/** When the prompt hook clears the numbers (new request), clear what's on screen too */
function checkResets() {
  for (const root of [...knownRoots]) {
    if (fs.existsSync(marksFile(root))) continue;
    knownRoots.delete(root);
    clearCodeBadges();
    broadcast(root, { type: 'reset' });
    log.appendLine('New request: numbers cleared');
  }
}

// ───────────────────────── 재생 ─────────────────────────
const status = { item: null, set(text, tip) { this.item.text = text; this.item.tooltip = tip; } };

function idleStatus() {
  const on = cfg().get('enabled');
  status.set(on ? '$(eye) Agent Live View' : '$(eye-closed) Agent Live View',
    on ? '에이전트 수정 재생: 켜짐 (눌러서 끄기)' : '에이전트 수정 재생: 꺼짐 (눌러서 켜기)');
}

async function playChange(ev, change, backlog) {
  const agent = ev.agent || 'Agent';
  const label = ev.subagent ? `${agent} · ${ev.subagent}` : agent;
  const uri = virtualUri(change.file, agent);
  const key = uri.toString();
  realFileOf.set(key, change.file);

  const before = change.before, after = change.after;
  const ops = diffOps(before, after);
  if (contents.get(key) !== before) await setContent(uri, before);

  let languageId;
  try { languageId = (await vscode.workspace.openTextDocument(vscode.Uri.file(change.file))).languageId; } catch { /* 없으면 일반 글 */ }
  await showAgentDoc(uri, languageId);
  const root = projectRoot(path.dirname(change.file));
  if (ev.preview_url) await ensureBrowser(ev.preview_url, uri, root);
  // The browser updates right away through the dev server (HMR), so numbers go out before the replay
  recordMarks(root, change, ops, label, AGENT_COLORS[agent] || '#A855F7');

  status.set(`$(loading~spin) ${label} 입력 중…`, `${path.basename(change.file)} 재생 중`);
  const speed = 1 + backlog;                       // 밀려 있으면 빨리 따라잡는다
  const cps = cfg().get('typingSpeed') * speed;
  const budget = Math.min(3500, Math.max(400, 6000 / Math.max(1, ops.length))) / speed;
  const d = decoTypes(agent);
  let text = before;

  try {
    let ed = showCaret(uri, agent, label, ops.length ? ops[0].at : 0);
    if (!ed) throw new Error('closed');
    await sleep(350 / speed);

    for (const op of ops) {
      ed = showCaret(uri, agent, label, op.at + op.del.length);
      if (!ed) throw new Error('closed');
      follow(ed, op.at, text);
      await sleep(140 / speed);

      if (op.del) {
        const r = new vscode.Range(posAt(text, op.at), posAt(text, op.at + op.del.length));
        ed.setDecorations(d.selection, [r]);
        await sleep(320 / speed);
        ed.setDecorations(d.selection, []);
        text = text.slice(0, op.at) + text.slice(op.at + op.del.length);
        await setContent(uri, text);
        if (!showCaret(uri, agent, label, op.at)) throw new Error('closed');
        await sleep(120 / speed);
      }

      let at = op.at;
      for (const step of typingPlan(op.ins, { cps, maxMs: budget })) {
        const t0 = Date.now();
        text = text.slice(0, at) + step.text + text.slice(at);
        at += step.text.length;
        await setContent(uri, text);
        ed = showCaret(uri, agent, label, at);
        if (!ed) throw new Error('closed');
        follow(ed, at, text);
        await sleep(step.delay - (Date.now() - t0));
      }
    }
  } catch (e) {
    if (e.message !== 'closed') log.appendLine(`재생 오류: ${e.message}`);
  }

  if (text !== after) await setContent(uri, after); // 어떤 경우에도 최종 내용은 실제 파일과 같게
  lastShown.set(change.file, after);
  const ranges = insertedRanges(ops);
  if (!ranges.length && ops.length) ranges.push([ops[0].at, ops[0].at]); // 지우기만 했으면 그 자리 줄
  setTimeout(() => clearCaret(uri, agent, label), 900);
  applyCodeBadges(uri, change.file, root);
  highlight(uri, ranges, after, cfg().get('highlightSeconds')); // 기다리지 않음: 다음 재생과 겹쳐도 됨
  idleStatus();
}

// ───────────────────────── 전달 폴더 ─────────────────────────
const queue = [];
let running = false;

function ownsFile(file) {
  return !!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file));
}

function normalizeEvent(ev) {
  const out = { ...ev };
  out.snapshots = Object.fromEntries(Object.entries(ev.snapshots || {}).map(([k, v]) => [k, norm(v)]));
  if (Array.isArray(ev.edits)) out.edits = ev.edits.map((e) => ({ old: norm(e.old), new: norm(e.new) }));
  out.original = norm(ev.original);
  out.patch = norm(ev.patch);
  return out;
}

function scanInbox() {
  let names;
  try { names = fs.readdirSync(INBOX); } catch { return; }
  const now = Date.now();
  for (const name of names.sort()) {
    const full = path.join(INBOX, name);
    if (name.startsWith('.') || !name.endsWith('.json')) {
      try { if (now - fs.statSync(full).mtimeMs > STALE_MS) fs.unlinkSync(full); } catch { /* 다른 창이 정리함 */ }
      continue;
    }
    let ev;
    try { ev = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { continue; }
    if (now - (ev.ts || 0) > STALE_MS) { try { fs.unlinkSync(full); } catch { /* */ } continue; }
    const files = Object.keys(ev.snapshots || {});
    if (!files.some(ownsFile)) continue; // 다른 창의 프로젝트
    // 가져가기: 이름 바꾸기는 한 창만 성공한다.
    const claimed = path.join(INBOX, `.claimed-${process.pid}-${name}`);
    try { fs.renameSync(full, claimed); } catch { continue; }
    try { fs.unlinkSync(claimed); } catch { /* */ }
    if (!cfg().get('enabled')) continue;
    queue.push(normalizeEvent(ev));
  }
  pump();
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const ev = queue.shift();
      const changes = changesFromEvent(ev, { previous: (f) => lastShown.get(f) })
        .filter((c) => ownsFile(c.file));
      log.appendLine(`${ev.agent}${ev.subagent ? `·${ev.subagent}` : ''} ${ev.tool}: ${changes.map((c) => path.basename(c.file)).join(', ')}`);
      for (const c of changes) await playChange(ev, c, queue.length);
    }
  } catch (e) {
    log.appendLine(`처리 오류: ${e && e.stack}`);
  } finally {
    running = false;
    idleStatus();
  }
}

// ───────────────────────── 시작 ─────────────────────────
function activate(context) {
  log = vscode.window.createOutputChannel('Agent Live View');
  fs.mkdirSync(INBOX, { recursive: true, mode: 0o700 });

  status.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.item.command = 'agentLiveView.toggle';
  idleStatus();
  status.item.show();

  let watcher = null;
  try { watcher = fs.watch(INBOX, () => scanInbox()); } catch { /* 폴링만 사용 */ }
  const poll = setInterval(() => { scanInbox(); checkResets(); }, 1000);

  context.subscriptions.push(
    log, status.item, changeEmitter,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, provider),
    vscode.commands.registerCommand('agentLiveView.toggle', async () => {
      await cfg().update('enabled', !cfg().get('enabled'), vscode.ConfigurationTarget.Global);
      idleStatus();
    }),
    vscode.commands.registerCommand('agentLiveView.openRealFile', async () => {
      const ed = vscode.window.activeTextEditor;
      const file = ed && realFileOf.get(ed.document.uri.toString());
      if (!file) return;
      const line = ed.selection.active.line;
      const real = await vscode.window.showTextDocument(vscode.Uri.file(file), { viewColumn: ed.viewColumn });
      const p = new vscode.Position(Math.min(line, real.document.lineCount - 1), 0);
      real.selection = new vscode.Selection(p, p);
      real.revealRange(new vscode.Range(p, p), vscode.TextEditorRevealType.InCenter);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('agentLiveView')) idleStatus(); }),
    { dispose: () => { clearInterval(poll); if (watcher) watcher.close(); } },
    ...highlightTypes,
    { dispose: () => { for (const t of decoCache.values()) Object.values(t).forEach((x) => x.dispose()); } },
    { dispose: () => { for (const t of tagCache.values()) t.dispose(); } },
    { dispose: () => { for (const t of badgeCache.values()) t.dispose(); } },
    { dispose: () => { for (const p of proxies.values()) p.proxy.close(); } },
  );
  log.appendLine(`시작: ${INBOX} 감시`);
  scanInbox();
}

function deactivate() {}

module.exports = { activate, deactivate };
