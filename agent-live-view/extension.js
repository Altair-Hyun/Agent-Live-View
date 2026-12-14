// Agent Live View
// 수정 훅(edit-hook.js, ~/.claude/agent-live-view/hooks/에 복사돼 실행)이 남긴 전달 파일을 읽어, 에이전트가 고친 내용을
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
const { describeOp, loadMarks, saveMarks, marksFile, projectRoot, savePrefs, markAlive } = require('./lib/marks');
const history = require('./lib/history');
const { createHistoryView } = require('./history-view');
const { createProxy } = require('./lib/proxy');
const hookSetup = require('./lib/hooks-setup');

const SCHEME = 'agent-live-view';
const INBOX = path.join(os.homedir(), '.claude', 'agent-live-view', 'inbox');
const STALE_MS = 60_000;
const AGENT_COLORS = { 'Claude Code': '#D97757', Codex: '#3B82F6' };
/** 에이전트별 켜기/끄기 설정. 목록에 없는 에이전트는 늘 보여 준다 */
const AGENT_SETTINGS = { 'Claude Code': 'agents.claudeCode', Codex: 'agents.codex' };
const agentOn = (agent) => !AGENT_SETTINGS[agent] || cfg().get(AGENT_SETTINGS[agent]) !== false;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

let log;
let extensionPath = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const cfg = () => vscode.workspace.getConfiguration('agentLiveView');
const norm = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

// ───────────────────────── 재생 전용 문서 ─────────────────────────
/** 가상 문서 내용. key = uri.toString() */
const contents = new Map();
/** 가상 문서 → 실제 파일 경로 */
const realFileOf = new Map();
/** 가상 문서 → 프로젝트 폴더(탭을 바꿀 때 번호를 다시 붙이고, 새 요청 때 정리할 탭을 고르는 데 쓴다) */
const rootOf = new Map();
/** 새 요청이 시작된 프로젝트: 그 프로젝트의 다음 첫 수정 때 지난 요청의 재생 탭을 닫는다 */
const staleRoots = new Set();
/** 지난 요청 다시 보기 탭: 지금 번호를 붙이지 않는다(그때의 번호와 다르므로) */
const replayDocs = new Set();
/** 파일별 마지막으로 보여 준 최종 내용(Write에 원본이 없을 때의 시작점) */
const lastShown = new Map();
const changeEmitter = new vscode.EventEmitter();

const provider = {
  onDidChange: changeEmitter.event,
  provideTextDocumentContent: (uri) => contents.get(uri.toString()) ?? '',
};

function virtualUri(file, agent) {
  // Windows 경로(C:\a\b)는 /C:/a/b 로 바꿔야 탭 이름이 파일 이름만 나온다
  const p = process.platform === 'win32' ? `/${file.replace(/\\/g, '/')}` : file;
  return vscode.Uri.from({ scheme: SCHEME, path: `${p} · ${agent}` });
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
const agentUriOf = (t) => (t.input instanceof vscode.TabInputText && t.input.uri.scheme === SCHEME ? t.input.uri : null);

/**
 * 에이전트 칸 = 재생 문서가 열려 있는 칸. 칸 번호(viewColumn)는 아래에 칸이 생기는 등
 * 배치가 바뀌면 다른 칸을 가리키게 되므로 기억하지 않고 매번 문서로 찾는다.
 */
function agentGroup() {
  const groups = vscode.window.tabGroups.all.filter((g) => g.tabs.some(agentUriOf));
  return groups.find((g) => g.isActive) || groups[0] || null;
}

/**
 * 에이전트 칸이 없을 때 열 자리. 새 칸을 만들면 다른 칸이 밀려나므로 있는 칸을 먼저 쓴다:
 * 빈 칸 → 문서 탭이 있는 칸 중 맨 오른쪽(브라우저·설정만 있는 칸은 제외) → 칸이 하나뿐이면 오른쪽에 새로.
 */
function homeColumn() {
  const groups = vscode.window.tabGroups.all;
  const empty = groups.find((x) => x.tabs.length === 0);
  if (empty) return empty.viewColumn;
  const docGroups = groups.filter((x) => x.tabs.some((t) => t.input !== undefined));
  if (groups.length > 1 && docGroups.length) return Math.max(...docGroups.map((x) => x.viewColumn));
  return vscode.ViewColumn.Beside;
}

async function showAgentDoc(uri, languageId, root, { replay = false } = {}) {
  const doc = await vscode.workspace.openTextDocument(uri);
  if (languageId && doc.languageId !== languageId) {
    try { await vscode.languages.setTextDocumentLanguage(doc, languageId); } catch { /* 없는 언어면 그대로 */ }
  }
  const g = agentGroup();
  const viewColumn = g ? g.viewColumn : homeColumn();
  // 고정 탭으로 연다: 한 요청에서 고친 파일이 에이전트 칸에 탭으로 쌓인다.
  const ed = await vscode.window.showTextDocument(doc, { viewColumn, preserveFocus: true, preview: false });
  // 지난 요청 다시 보기는 "새 요청" 표시를 쓰지 않는다: 다음 실제 수정 때 지난 탭과 함께 닫히게
  const newRequest = !replay && staleRoots.delete(root);
  await closeOtherAgentTabs(uri, ed.viewColumn, (u) => {
    const r = rootOf.get(u.toString());
    return !r || (newRequest && r === root); // 프로젝트를 모르는 탭(창을 다시 불러온 뒤 빈 탭)이나 지난 요청 탭
  });
  return ed;
}

/**
 * 에이전트 칸 밖에 열린 재생 탭(배치가 바뀌어 다른 칸에 또 열린 것)과, isStale이 고른 지난 탭을 닫는다.
 * 지금 재생할 문서는 에이전트 칸에서 닫지 않는다.
 */
async function closeOtherAgentTabs(keep, keepColumn, isStale) {
  const keepKey = keep.toString();
  const stale = [];
  for (const g of vscode.window.tabGroups.all) {
    for (const t of g.tabs) {
      const u = agentUriOf(t);
      if (!u) continue;
      const here = g.viewColumn === keepColumn;
      if (!here || (u.toString() !== keepKey && isStale(u))) stale.push(t);
    }
  }
  if (!stale.length) return;
  try { await vscode.window.tabGroups.close(stale, true); } catch { /* 이미 닫힘 */ }
}

/** 재생 탭이 모두 닫힌 문서는 기억해 둔 내용도 버린다 */
function forgetClosedDocs(e) {
  const open = new Set();
  for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) { const u = agentUriOf(t); if (u) open.add(u.toString()); }
  for (const t of e.closed) {
    const u = agentUriOf(t);
    if (!u || open.has(u.toString())) continue;
    contents.delete(u.toString()); realFileOf.delete(u.toString()); rootOf.delete(u.toString()); replayDocs.delete(u.toString());
  }
}

/** 재생 탭을 다시 보이게 하면(탭을 바꾸면) 편집기가 새로 만들어져 번호가 사라지므로 다시 붙인다 */
function reapplyBadges(editors) {
  if (!cfg().get('numberBadges')) return;
  for (const ed of editors) {
    const key = ed.document.uri.toString();
    if (ed.document.uri.scheme === SCHEME && rootOf.has(key) && !replayDocs.has(key)) applyCodeBadges(ed.document.uri, realFileOf.get(key), rootOf.get(key));
  }
}

const FOCUS_GROUP = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth']
  .map((n) => `workbench.action.focus${n}EditorGroup`);

async function restoreFocus(col) {
  const cmd = FOCUS_GROUP[(col || 1) - 1];
  if (cmd) await vscode.commands.executeCommand(cmd);
}

// ───────────────────────── 내장 브라우저 ─────────────────────────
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
    p = { proxy: await createProxy(origin, overlaySource, { onSnapshot: (snap) => onSnapshot(origin, snap), getScreen }), root };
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
  // 이미 떠 있는 화면이 있으면 브라우저를 건드리지 않는다: 화면은 개발 서버의 자동 반영(HMR)으로,
  // 번호는 그 화면의 연결로 간다. 다시 열면 VS Code가 탭을 새로 만들거나 페이지를 새로 불러온다.
  if (proxy.viewers > 0) { log.appendLine(`브라우저 그대로 사용: ${proxy.origin}`); return; }
  const u = new URL(d.pathname + d.search, proxy.origin);
  const url = u.href;

  // 여기까지 왔으면 연결된 화면이 없다(처음이거나 사용자가 닫음). 아직 못 읽은 탭이 남아 있을 수 있어
  // "같은 중계 주소의 브라우저가 있으면 그걸 쓰라"(reuseUrlFilter)로 열고,
  // 정말 새 탭이 생겼을 때만 에이전트 칸 아래로 옮긴다.
  const userCol = vscode.window.tabGroups.activeTabGroup.viewColumn;
  const g = agentGroup();
  try {
    // 새로 열릴 때 에이전트 칸에 생기도록 그 칸을 잠깐 활성화한다(초점은 끝에 되돌림).
    if (g) await vscode.window.showTextDocument(agentUri, { viewColumn: g.viewColumn, preserveFocus: false, preview: true });
    const opened = waitForNewTab(3000);
    await vscode.commands.executeCommand('workbench.action.browser.open', { url, reuseUrlFilter: u.origin });
    // 새 탭 알림은 명령이 끝난 직후 도착한다. 잠깐만 기다리고, 안 오면 기존 탭을 다시 쓴 것.
    const fresh = await Promise.race([opened, sleep(400).then(() => null)]);
    if (fresh) {
      await vscode.commands.executeCommand('workbench.action.moveEditorToBelowGroup');
      log.appendLine(`브라우저 열림: ${u.origin}`);
    } else {
      log.appendLine(`브라우저 그대로 사용: ${u.origin}`);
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
  if (!ops.length) return [];
  const marks = loadMarks(root);
  const rel = path.relative(root, change.file) || path.basename(change.file);
  const fresh = ops.map((op, i) => {
    const d = describeOp(change.file, change.after, op);
    return { n: marks.length + i + 1, agent: agentLabel, color, file: change.file, where: `${rel}:${d.line}`, ...d };
  });
  const all = marks.concat(fresh);
  saveMarks(root, all);
  knownRoots.add(root);
  // 번호 네모를 꺼도 번호는 기록한다("번호로 말하기"만 따로 켜 둘 수 있게)
  if (cfg().get('numberBadges')) broadcast(root, { type: 'marks', marks: all, flash: fresh.map((m) => m.n) });
  log.appendLine(`Numbers ${fresh.map((m) => m.n).join(',')}: ${fresh.map((m) => m.label).join(' | ')}`);
  return fresh;
}

// ───────────────────────── 요청 기록 ─────────────────────────
const recorder = new history.Recorder();
/** 요청 기록 사이드바(켜질 때 만든다) */
let historyView = null;
/** 설정값을 package.json에 적힌 범위(최소·최대) 안으로. settings.json에 직접 넣은 값도 막는다. */
const SETTINGS = require('./package.json').contributes.configuration.properties;
function setting(name) {
  const def = SETTINGS[`agentLiveView.${name}`];
  const n = Math.floor(Number(cfg().get(name)));
  return Number.isFinite(n) ? Math.min(def.maximum, Math.max(def.minimum, n)) : def.default;
}
const historyLimits = () => ({ maxRequests: setting('historyMaxRequests'), days: setting('historyDays') });

/** 프로젝트마다 다음 요청의 "전" 화면 후보: 새 질문 때 뜬 화면, 없으면 지난 요청의 "후" 화면 */
const nextBefore = new Map();

/** 재생한 수정 하나를 그 요청의 기록에 더한다. 기록이 실패해도 재생은 계속한다. */
function recordHistory(ev, change, root, marks) {
  try {
    let preview = null;
    try { preview = ev.preview_url ? new URL(ev.preview_url).origin : null; } catch { /* 주소 아님 */ }
    const rec = recorder.record({ root, agent: ev.agent || 'Agent', session: ev.session, file: change.file, before: change.before, after: change.after, marks, ts: ev.ts || Date.now(), preview });
    if (!rec.screens.before && nextBefore.has(root)) { recorder.setScreen(rec, 'before', nextBefore.get(root)); nextBefore.delete(root); }
    if (historyView) historyView.refresh();
  } catch (e) { log.appendLine(`기록 오류: ${e.message}`); }
}

/** 페이지가 떠 보낸 화면을 기록에 넣는다. "전"은 다음 요청을 위해 두고, "후"는 지금 요청에 붙인다. */
function onSnapshot(origin, snap) {
  const p = proxies.get(origin);
  if (!p || !p.root || !snap || typeof snap.html !== 'string') return;
  const root = p.root;
  try {
    const { kind, ...data } = snap;
    const id = history.putBlob(history.projectDir(root), JSON.stringify(data));
    if (kind === 'before') { nextBefore.set(root, id); return; }
    const rec = recorder.latest(root);
    if (!rec) return;
    if (rec.screens.after !== id) {
      recorder.setScreen(rec, 'after', id);
      log.appendLine(`화면 저장: ${Math.round(data.html.length / 1024)}KB`);
      if (historyView) historyView.refresh();
    }
    nextBefore.set(root, id); // 새 질문 때 화면을 못 뜨면 이 "후"가 다음 요청의 "전"
  } catch (e) { log.appendLine(`화면 저장 오류: ${e.message}`); }
}

/** 중계 주소 screen/<요청 ID>/<before|after> → 저장한 화면과, "후"면 그 요청의 번호 */
function getScreen(key) {
  const [id, kind] = key.split('/');
  const rec = history.find(id);
  const blob = rec && rec.screens && rec.screens[kind];
  if (!blob) return null;
  const text = history.readBlob(history.projectDir(rec.root), blob);
  if (!text) return null;
  const marks = kind === 'after' ? Object.values(rec.files).flatMap((f) => f.marks) : [];
  return { snap: JSON.parse(text), marks };
}

/** 사이드바에서 연 저장 화면의 주소(그 요청의 개발 서버 중계 주소 아래) */
async function screenUrl(rec, kind) {
  if (!rec.preview) return null;
  try { return `${(await ensureProxy(rec.preview, rec.root)).origin}/__agent_live_view__/screen/${encodeURIComponent(rec.id)}/${kind}`; } catch { return null; }
}

/** 지난 요청을 새 탭에서 다시 재생한다(실시간 재생과 같은 줄에 선다). 번호·브라우저·기록은 건드리지 않는다. */
function replayRequest(rec) {
  const dir = history.projectDir(rec.root);
  const changes = Object.entries(rec.files).map(([rel, f]) => ({
    file: path.join(rec.root, ...rel.split('/')),
    before: history.readBlob(dir, f.before) ?? '', after: history.readBlob(dir, f.after) ?? '',
  }));
  queue.push({ replay: true, agent: rec.agent, label: `${history.fmtTime(rec.startedAt).slice(5, 10)} 다시 보기`, changes, tool: '다시 보기' });
  pump();
}

/** 보관 기준(개수·기간)을 넘은 기록을 지운다 */
function pruneHistory(root) {
  try {
    const n = root ? history.prune(root, historyLimits()) : history.pruneAll(historyLimits());
    if (n) { log.appendLine(`기록 정리: ${n}개 지움`); if (historyView) historyView.refresh(); }
  } catch (e) { log.appendLine(`기록 정리 오류: ${e.message}`); }
}

/** When the prompt hook clears the numbers (new request), clear what's on screen too */
function checkResets() {
  for (const root of [...knownRoots]) {
    if (fs.existsSync(marksFile(root))) continue;
    knownRoots.delete(root);
    staleRoots.add(root);
    recorder.close(root);
    pruneHistory(root);
    broadcast(root, { type: 'capture', kind: 'before' }); // 아직 아무것도 고치기 전 = 다음 요청의 "전" 화면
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
  const replay = !!ev.replay;
  const uri = virtualUri(change.file, replay ? ev.label : agent);
  const key = uri.toString();
  realFileOf.set(key, change.file);
  if (replay) replayDocs.add(key);
  const root = projectRoot(path.dirname(change.file));
  rootOf.set(key, root);

  const before = change.before, after = change.after;
  const ops = diffOps(before, after);
  if (contents.get(key) !== before) await setContent(uri, before);

  let languageId;
  try { languageId = (await vscode.workspace.openTextDocument(vscode.Uri.file(change.file))).languageId; } catch { /* 없으면 일반 글 */ }
  await showAgentDoc(uri, languageId, root, { replay });
  if (!replay) {
    if (ev.preview_url) await ensureBrowser(ev.preview_url, uri, root);
    // The browser updates right away through the dev server (HMR), so numbers go out before the replay
    const fresh = recordMarks(root, change, ops, label, AGENT_COLORS[agent] || '#A855F7');
    if (ops.length) recordHistory(ev, change, root, fresh);
  }

  status.set(`$(loading~spin) ${label} 입력 중…`, `${path.basename(change.file)} 재생 중`);
  const speed = 1 + backlog;                       // 밀려 있으면 빨리 따라잡는다
  const cps = cfg().get('typingSpeed') * speed;
  const budget = Math.min(3500, Math.max(400, 6000 / Math.max(1, ops.length))) / speed;
  const d = decoTypes(agent);
  let text = before;

  // 타이핑 재생을 끄면 아래를 건너뛰고 바로 최종 내용을 보여 준다
  if (cfg().get('typingReplay')) try {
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
  if (!cfg().get('typingReplay') && ops.length) { // 재생을 건너뛰었어도 바뀐 곳으로 화면은 옮긴다
    const ed = editorFor(uri);
    if (ed) follow(ed, ops[0].at, after);
  }
  if (!replay) lastShown.set(change.file, after);
  const ranges = insertedRanges(ops);
  if (!ranges.length && ops.length) ranges.push([ops[0].at, ops[0].at]); // 지우기만 했으면 그 자리 줄
  setTimeout(() => clearCaret(uri, agent, label), 900);
  if (!replay && cfg().get('numberBadges')) applyCodeBadges(uri, change.file, root);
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
    const n = normalizeEvent(ev);
    if (!agentOn(n.agent)) continue;
    queue.push(n);
  }
  pump();
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const ev = queue.shift();
      const changes = ev.replay ? ev.changes : changesFromEvent(ev, { previous: (f) => lastShown.get(f) })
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

// ───────────────────────── 훅 등록 ─────────────────────────
const NODE_URL = 'https://nodejs.org/';

/** 훅 파일을 ~/.claude/agent-live-view/hooks 로 복사(확장이 업데이트되면 훅도 같이 새것이 된다) */
function syncHookFiles() {
  try {
    const n = hookSetup.installHookFiles(extensionPath);
    if (n) log.appendLine(`훅 파일 ${n}개 갱신: ${hookSetup.hooksHome()}`);
  } catch (e) { log.appendLine(`훅 파일 복사 실패: ${e.message}`); }
}

async function registerHooks() {
  const node = hookSetup.findNode();
  if (!node) {
    const pick = await vscode.window.showErrorMessage('Agent Live View: Node.js를 찾을 수 없습니다. Node.js를 설치한 뒤 다시 등록해 주세요.', 'Node.js 받기');
    if (pick) vscode.env.openExternal(vscode.Uri.parse(NODE_URL));
    return;
  }
  syncHookFiles();
  const r = hookSetup.register({ node });
  for (const x of r) log.appendLine(`훅 등록 ${x.agent}: ${x.ok ? '완료' : `실패(${x.error})`} — ${x.file}`);
  if (!r.length) {
    vscode.window.showWarningMessage('Agent Live View: Claude Code·Codex 설정 폴더(~/.claude, ~/.codex)를 찾지 못했습니다. 에이전트를 한 번 실행한 뒤 다시 등록해 주세요.');
    return;
  }
  const ok = r.filter((x) => x.ok).map((x) => x.agent);
  const bad = r.filter((x) => !x.ok);
  if (ok.length) {
    const codex = ok.includes('Codex') ? ' Codex는 처음 한 번 /hooks에서 신뢰해 주세요.' : '';
    vscode.window.showInformationMessage(`Agent Live View: 훅을 등록했습니다(${ok.join(', ')}). 새로 시작한 에이전트 세션부터 적용됩니다.${codex}`);
  }
  if (bad.length) {
    vscode.window.showErrorMessage(`Agent Live View: ${bad.map((x) => x.agent).join(', ')} 설정 파일을 읽을 수 없어 건드리지 않았습니다. 출력 창의 Agent Live View를 확인해 주세요.`);
  }
}

async function unregisterHooks() {
  const r = hookSetup.unregister();
  for (const x of r) log.appendLine(`훅 해제 ${x.agent}: ${x.error ? `실패(${x.error})` : `${x.removed}개 지움`} — ${x.file}`);
  const n = r.reduce((a, x) => a + x.removed, 0);
  vscode.window.showInformationMessage(n ? `Agent Live View: 훅을 해제했습니다(${n}개).` : 'Agent Live View: 등록된 훅이 없습니다.');
}

/** 켜질 때: 등록 상태를 보고, 처음이면 등록을 묻고, 고장 났으면 다시 등록을 권한다 */
async function checkHooks(context) {
  let st;
  try { st = hookSetup.status(); } catch (e) { log.appendLine(`훅 상태 확인 실패: ${e.message}`); return; }
  for (const t of st) log.appendLine(`훅 상태 ${t.agent}: ${t.state}`);
  if (!st.length) return;
  // 훅이 등록된 에이전트의 기록 찾기 스킬을 지금 판으로 맞춘다(확장을 업데이트하면 스킬 내용도 따라온다)
  const current = st.filter((t) => t.state === 'current').map((t) => t.agent);
  const node = current.length && hookSetup.findNode();
  if (node) {
    try {
      const n = hookSetup.installSkills({ agents: current, node });
      if (n) log.appendLine(`기록 찾기 스킬 ${n}개 갱신`);
    } catch (e) { log.appendLine(`기록 찾기 스킬 설치 실패: ${e.message}`); }
  }
  if (st.some((t) => t.state === 'broken')) {
    const pick = await vscode.window.showWarningMessage('Agent Live View: 훅이 가리키는 Node.js를 찾을 수 없습니다. 다시 등록할까요?', '다시 등록');
    if (pick) await registerHooks();
    return;
  }
  if (st.every((t) => t.state === 'none') && !context.globalState.get('hooksAsked')) {
    await context.globalState.update('hooksAsked', true);
    const agents = st.map((t) => t.agent).join('·');
    const pick = await vscode.window.showInformationMessage(
      `Agent Live View: ${agents}가 파일을 고칠 때 알려 주는 훅을 등록할까요? 설정 파일에 항목만 더하고, 원본은 .bak으로 남깁니다.`, '등록', '나중에');
    if (pick === '등록') await registerHooks();
  }
}

// ───────────────────────── 설정 ─────────────────────────
/** VS Code 밖에서 도는 질문 훅이 읽도록 켜기/끄기 값을 파일로 적어 둔다 */
function syncPrefs() {
  try { savePrefs({ numberReferences: cfg().get('numberReferences') !== false }); } catch (e) { log.appendLine(`설정 저장 실패: ${e.message}`); }
}

function onConfigChange(e) {
  if (!e.affectsConfiguration('agentLiveView')) return;
  idleStatus();
  syncPrefs();
  if (e.affectsConfiguration('agentLiveView.numberBadges')) {
    const on = cfg().get('numberBadges');
    if (!on) clearCodeBadges();
    for (const root of knownRoots) {
      broadcast(root, on ? { type: 'marks', marks: loadMarks(root), flash: [] } : { type: 'reset' });
    }
  }  // 보관 기준을 바꾸면 바로 정리하고 사이드바 안내문도 새로
  if (e.affectsConfiguration('agentLiveView.historyMaxRequests') || e.affectsConfiguration('agentLiveView.historyDays')) {
    pruneHistory(null);
    if (historyView) historyView.refresh();
  }
}

// ───────────────────────── 시작 ─────────────────────────
function activate(context) {
  log = vscode.window.createOutputChannel('Agent Live View');
  extensionPath = context.extensionPath;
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
    vscode.commands.registerCommand('agentLiveView.registerHooks', registerHooks),
    vscode.commands.registerCommand('agentLiveView.unregisterHooks', unregisterHooks),
    vscode.workspace.onDidChangeConfiguration(onConfigChange),
    vscode.window.tabGroups.onDidChangeTabs(forgetClosedDocs),
    vscode.window.onDidChangeVisibleTextEditors(reapplyBadges),
    { dispose: () => { clearInterval(poll); if (watcher) watcher.close(); } },
    ...highlightTypes,
    { dispose: () => { for (const t of decoCache.values()) Object.values(t).forEach((x) => x.dispose()); } },
    { dispose: () => { for (const t of tagCache.values()) t.dispose(); } },
    { dispose: () => { for (const t of badgeCache.values()) t.dispose(); } },
    { dispose: () => { for (const p of proxies.values()) p.proxy.close(); } },
  );
  context.subscriptions.push({ dispose: markAlive() }); // 꺼질 때(끄기·제거·창 닫기) 표시를 지운다
  historyView = createHistoryView(context, { log, replay: replayRequest, screenUrl, limits: historyLimits });
  syncPrefs();
  syncHookFiles();
  checkHooks(context);
  setTimeout(() => pruneHistory(null), 0); // 켜질 때 오래된 기록 정리(시작을 늦추지 않게)
  log.appendLine(`시작: ${INBOX} 감시`);
  scanInbox();
}

function deactivate() {}

module.exports = { activate, deactivate };
