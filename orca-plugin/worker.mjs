// Agent Live View — Orca 플러그인 워커
// Orca 수정 훅이 남긴 이벤트(~/.claude/orca-live-view/inbox)를 읽어, 오른쪽 사이드바 패널에 재생 계획을 보내고,
// UI 파일이면 중계 서버를 띄워 Orca 브라우저를 오른쪽 열로 연다. 로직은 lib/의 순수 모듈에 있고 여기서는 잇기만 한다.
// 워크스페이스는 경로(실제 경로)로 알아본다: 이벤트의 workspaceId와 workspace.list의 id가 다를 수 있고, 패널은 workspace.list를 못 부른다.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const DIR = path.dirname(fileURLToPath(import.meta.url));
const { useOrcaHome, inboxDir } = require('./lib/home.js');
const hooks = require('./lib/orca-hooks.js');
const { findOrca, createCli } = require('./lib/orca-cli.js');
const { createBrowser } = require('./lib/browser.js');
const { createAgentCards } = require('./lib/agent-cards.js');
const { createPipeline, webMarks } = require('./lib/pipeline.js');
const { pickWorkspace, matchFocus } = require('./lib/workspaces.js');
const { createProxies } = require('./lib/proxies.js');
const { createStatics } = require('./lib/static-files.js');
const { readSettings } = require('./lib/settings.js');
const { createProxy } = require('./shared/lib/proxy.js');
const { markAlive, savePrefs, loadMarks, writeJsonAtomic } = require('./shared/lib/marks.js');
const { findNode } = require('./shared/lib/hooks-setup.js');

const PLUGIN_KEY = 'local.agent-live-view'; // 폴더에서 설치한 플러그인의 키(2026-12-16 확인)
const PANEL = 'replay';
const SCAN_MS = 1000;
const PING_FRESH_MS = 7000;   // 패널은 5초마다 ping: 이보다 최근이면 패널 페이지가 살아 있다
const HELLO_WAIT_MS = 1500;   // 패널을 새로 열 때 페이지가 준비될 때까지 기다리는 한도
const BUSY_MS = 4000;
const LIST_TTL_MS = 5000;
const HELLO_MAX_BYTES = 900 * 1024; // 요청 답은 1 MiB까지

const realp = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

/** 남은 Bash 스냅숏 정리: 10분 넘은 *.json과 남은 *.tmp 전부 (오류는 무시) */
function sweepBash(home) {
  const dir = path.join(home, 'bash');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    try {
      const f = path.join(dir, n);
      if (n.endsWith('.tmp') || (n.endsWith('.json') && Date.now() - fs.statSync(f).mtimeMs > 10 * 60 * 1000)) fs.rmSync(f, { force: true });
    } catch { /* 무시 */ }
  }
}

let state = null; // 켜져 있는 동안의 것들(deactivate가 정리)

export default function activate(orca) {
  const log = (s) => orca.log(s);
  const home = useOrcaHome();
  const inbox = inboxDir(home);
  fs.mkdirSync(inbox, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(home, 0o700); fs.chmodSync(inbox, 0o700); } catch { /* Windows */ }

  const st = {
    settings: readSettings({}), focused: null, lastPing: 0, helloWaiters: new Set(),
    busyTimer: null, interval: null, watcher: null, listCache: null, stopAlive: markAlive(home),
  };
  state = st;
  try {
    const n = hooks.installHookFiles(DIR, hooks.hooksDir(home)); // 플러그인이 바뀌면 훅 파일도 새것으로
    if (n) log(`훅 파일 ${n}개 갱신: ${hooks.hooksDir(home)}`);
  } catch (e) { log(`훅 파일 복사 실패: ${e.message}`); }

  // ── 상태 표시줄 ──
  const statusBar = (fields) => { Promise.resolve(orca.host.call('statusBar.update', { id: 'alv', ...fields })).catch(() => {}); };
  const idle = () => statusBar(st.settings.enabled
    ? { text: 'Agent Live View', icon: 'activity', tone: 'neutral', tooltip: '에이전트 수정 재생: 켜짐 (눌러서 끄기)' }
    : { text: 'Agent Live View (꺼짐)', icon: 'activity', tone: 'neutral', tooltip: '에이전트 수정 재생: 꺼짐 (눌러서 켜기)' });
  const busy = (label) => {
    statusBar({ text: `● ${label} 수정 중`, tone: 'accent' });
    clearTimeout(st.busyTimer);
    st.busyTimer = setTimeout(idle, BUSY_MS);
  };

  // ── 워크스페이스(경로로 알아보기) ──
  async function workspaces() {
    const now = Date.now();
    if (st.listCache && now - st.listCache.at < LIST_TTL_MS) return st.listCache.rows;
    let rows = [];
    let ok = true;
    try { rows = (await orca.host.call('workspace.list', {})).workspaces || []; } catch (e) { ok = false; log(`workspace.list 실패: ${e.message}`); }
    rows = rows.filter((w) => w && w.path && (w.hostId === 'local' || w.hostId == null)).map((w) => ({ ...w, real: realp(w.path) }));
    st.listCache = { at: now, rows };
    // Bash 훅이 어느 레포를 믿을지 알도록 실제 경로 목록을 남긴다(훅은 Orca에 물을 수 없다)
    if (ok) try { writeJsonAtomic(path.join(home, 'workspaces.json'), { v: 1, paths: [...new Set(rows.map((w) => w.real))] }); } catch (e) { log(`workspaces.json 쓰기 실패: ${e.message}`); }
    return rows;
  }
  /** 파일을 담는 워크스페이스(가장 긴 경로). git 하위 폴더·git이 아닌 폴더 워크스페이스도 된다 */
  const workspaceFor = async (file) => pickWorkspace(await workspaces(), realp(file));

  async function updateFocus(ctx) {
    const focused = ctx ? matchFocus(await workspaces(), ctx) : null;
    if (focused === st.focused) return;
    st.focused = focused;
    orca.panels.post('focus', { workspaceId: focused });
  }

  // ── 브라우저 칸·패널 꺼내기(orca 명령) ──
  const bin = findOrca();
  const cli = bin ? createCli({ bin }) : null;
  if (!cli) log('orca 명령을 찾지 못함: 브라우저 칸은 주소 복사 안내로 대신하고, 패널은 자동으로 꺼내지 않음');
  // 에이전트의 Orca 세션·칸 → 그 에이전트가 도는 카드의 워크스페이스
  const cards = createAgentCards({ list: () => (cli ? cli.agentList() : Promise.resolve([])) });
  const agentWorkspace = async (ids) => { const p = await cards.cardPath(ids); return p ? workspaceFor(p) : null; };
  const proxies = createProxies({ createProxy, overlaySource: () => fs.readFileSync(path.join(DIR, 'shared', 'media', 'overlay.js'), 'utf8'), log });
  st.proxies = proxies;
  const statics = createStatics({ log }); // 개발 서버 없는 HTML을 내보내는 파일 서버
  st.statics = statics;
  const browser = createBrowser({ cli, storage: { get: (k) => orca.storage.get(k), set: (k, v) => orca.storage.set(k, v) }, log });

  async function openPanel() {
    if (!cli) return;
    const alive = Date.now() - st.lastPing < PING_FRESH_MS;
    const ready = alive ? null : new Promise((resolve) => {
      const done = () => { clearTimeout(timer); st.helloWaiters.delete(done); resolve(); };
      const timer = setTimeout(done, HELLO_WAIT_MS);
      st.helloWaiters.add(done);
    });
    await cli.openPanel(PLUGIN_KEY, PANEL);
    if (ready) await ready;
  }

  // ── 처리 흐름 ──
  const pipeline = createPipeline({
    home,
    settings: () => st.settings,
    post: (event, payload) => {
      try { orca.panels.post(event, payload); } catch (e) { log(`패널로 보내기 실패(${event}): ${e.message}`); }
      if (event === 'replay.play') busy(payload.label);
    },
    focused: () => st.focused,
    workspaceFor,
    agentWorkspace,
    proxies,
    statics,
    browser,
    openPanel,
    log,
  });
  st.pipeline = pipeline;

  // ── 훅 등록 ──
  const hookStates = () => {
    try { return hooks.status({ homedir: os.homedir(), env: process.env }).map(({ agent, state: s }) => ({ agent, state: s })); } catch { return []; }
  };
  function registerHooks() {
    const node = findNode(process.env, process.platform);
    if (!node) return { ok: false, message: 'Node.js를 찾을 수 없습니다. Node.js를 설치한 뒤 다시 등록해 주세요.', results: [] };
    try { hooks.installHookFiles(DIR, hooks.hooksDir(home)); } catch (e) { log(`훅 파일 복사 실패: ${e.message}`); }
    const results = hooks.register({ node, homedir: os.homedir(), env: process.env, platform: process.platform, home });
    for (const r of results) log(`훅 등록 ${r.agent}: ${r.ok ? '완료' : `실패(${r.error})`} — ${r.file}`);
    orca.panels.post('state', { hooks: hookStates() });
    const ok = results.filter((r) => r.ok).map((r) => r.agent);
    const message = !results.length
      ? 'Claude Code·Codex 설정 폴더(~/.claude, ~/.codex)를 찾지 못했습니다. 에이전트를 한 번 실행한 뒤 다시 등록해 주세요.'
      : ok.length
        ? `훅을 등록했습니다(${ok.join(', ')}). 새로 시작한 에이전트 세션부터 적용됩니다.${ok.includes('Codex') ? ' Codex는 처음 한 번 /hooks에서 신뢰해 주세요.' : ''}`
        : '설정 파일을 읽을 수 없어 건드리지 않았습니다. 플러그인 로그를 확인해 주세요.';
    return { ok: ok.length > 0, message, results: results.map(({ agent, ok: done, error }) => ({ agent, ok: done, error: error || null })) };
  }

  /** 다시 열린 패널이 받을 이번 요청의 결과: 새것부터 담고, 답 크기 한도를 넘는 옛것은 내용 없이 */
  function capPlays(plays) {
    let total = 0;
    return plays.slice().reverse().map((p) => {
      const size = Buffer.byteLength(JSON.stringify(p));
      total += size;
      return total > HELLO_MAX_BYTES ? { ...p, after: null } : p;
    }).reverse();
  }

  // ── 패널 요청 ──
  orca.panels.handle('panel.hello', async () => {
    st.lastPing = Date.now();
    for (const done of [...st.helloWaiters]) done();
    return { plays: capPlays(pipeline.current()), hooks: hookStates(), fallbackUrl: pipeline.fallbackUrl(), focused: st.focused };
  });
  orca.panels.handle('panel.ping', async () => { st.lastPing = Date.now(); return {}; });
  orca.panels.handle('hooks.register', async () => registerHooks());

  // ── 명령 ──
  orca.commands.register('toggle', async () => {
    const next = !st.settings.enabled;
    await orca.settings.set('enabled', next);
    st.settings = { ...st.settings, enabled: next };
    idle();
    return `Agent Live View: ${next ? '켜짐' : '꺼짐'}`;
  });
  orca.commands.register('hooks.register', async () => `Agent Live View: ${registerHooks().message}`);
  orca.commands.register('hooks.unregister', async () => {
    const r = hooks.unregister({ homedir: os.homedir(), env: process.env });
    const n = r.reduce((a, x) => a + x.removed, 0);
    orca.panels.post('state', { hooks: hookStates() });
    return n ? `Agent Live View: 훅을 해제했습니다(${n}개).` : 'Agent Live View: 등록된 훅이 없습니다.';
  });
  orca.commands.register('panel.open', async () => {
    if (!cli || !(await cli.openPanel(PLUGIN_KEY, PANEL))) return 'Agent Live View: 오른쪽 사이드바에서 Agent Live View 아이콘을 눌러 열어 주세요.';
    return 'Agent Live View: 패널을 열었습니다.';
  });

  // ── 설정 ──
  async function loadSettings() {
    const prev = st.settings;
    try { st.settings = readSettings(await orca.settings.get()); } catch (e) { log(`설정 읽기 실패: ${e.message}`); }
    const next = st.settings;
    try { savePrefs({ numberReferences: next.numberReferences }, home); } catch (e) { log(`설정 저장 실패: ${e.message}`); }
    idle();
    if (prev.numberBadges !== next.numberBadges) {
      for (const root of pipeline.knownRoots()) {
        proxies.broadcast(root, next.numberBadges ? { type: 'marks', marks: webMarks(loadMarks(root, home)), flash: [] } : { type: 'reset' });
      }
    }
    if (prev.historyMaxRequests !== next.historyMaxRequests || prev.historyDays !== next.historyDays) pipeline.pruneHistory(null);
  }
  orca.settings.onDidChange(() => { loadSettings(); });
  orca.events.on('workspace.changed', (p) => updateFocus(p && p.context));

  // ── 전달 폴더 감시 ──
  const tick = () => {
    pipeline.scan().catch((e) => log(`처리 오류: ${e && e.stack}`));
    try { pipeline.checkResets(); } catch (e) { log(`새 요청 확인 오류: ${e.message}`); }
  };
  try { st.watcher = fs.watch(inbox, () => tick()); } catch { /* 폴링만 사용 */ }
  // 1초마다 워크스페이스 목록도 새로 본다(5초 캐시라 workspace.list는 5초에 한 번). 오케스트레이션이 뒤에서 만든 카드도
  // 첫 이벤트를 기다리지 않고 workspaces.json에 들어가, 그 카드에서 이름 없이 바뀐 Bash 수정도 처음부터 git으로 본다
  let listing = null;
  const refreshWorkspaces = () => { if (!listing) listing = workspaces().catch(() => {}).finally(() => { listing = null; }); };
  st.interval = setInterval(() => { tick(); refreshWorkspaces(); }, SCAN_MS);

  idle();
  sweepBash(home);
  workspaces().catch(() => {}); // 켜질 때 한 번 읽어 workspaces.json을 남긴다
  log(`시작: ${inbox} 감시`);
  return loadSettings().then(() => { pipeline.pruneHistory(null); tick(); });
}

export async function deactivate() {
  const st = state;
  state = null;
  if (!st) return;
  clearInterval(st.interval);
  clearTimeout(st.busyTimer);
  if (st.watcher) st.watcher.close();
  for (const done of [...st.helloWaiters]) done();
  if (st.proxies) st.proxies.closeAll();
  if (st.statics) st.statics.closeAll();
  st.stopAlive();
}
