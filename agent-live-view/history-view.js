// 요청 기록 사이드바: 활동 막대 아이콘 → 프로젝트 → 요청 → 파일 → 번호.
// 저장소는 lib/history.js, 재생·중계 서버·브라우저는 extension.js 의 것을 받아 쓴다(deps).
'use strict';
const vscode = require('vscode');
const path = require('path');
const history = require('./lib/history');
const { projectId } = require('./lib/marks');

const VIEW = 'agentLiveView.history';
const BLOB_SCHEME = 'agent-live-view-history';
const RESUME = { 'Claude Code': (id) => `claude --resume ${id}`, Codex: (id) => `codex resume ${id}` };

const shortDate = (ts) => history.fmtTime(ts).slice(5, 10); // 12-14

/** 기록 속 내용 파일을 비교 창에서 여는 주소. 이름 끝에 원래 파일 이름을 붙여 언어(색칠)를 맞춘다. */
function blobUri(rec, blobId, rel, side) {
  return vscode.Uri.from({ scheme: BLOB_SCHEME, path: `/${projectId(rec.root)}/${blobId}/${side}/${rel}` });
}

const blobProvider = {
  provideTextDocumentContent(uri) {
    const [, pid, id] = uri.path.split('/');
    return history.readBlob(path.join(history.historyDir(), pid), id) ?? '';
  },
};

/** 지금 VS Code에 열린 폴더와 겹치는 기록 프로젝트들 */
function workspaceProjects() {
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  const inside = (a, b) => a === b || a.startsWith(b + path.sep);
  return history.projects().filter((root) => folders.some((f) => inside(root, f) || inside(f, root)));
}

function requestItem(rec) {
  const t = history.totals(rec);
  const name = history.sessionName(rec);
  const item = new vscode.TreeItem(name || rec.agent, vscode.TreeItemCollapsibleState.Collapsed);
  item.id = rec.id;
  item.description = `${history.fmtTime(rec.startedAt).slice(5)} · ${t.files}개 파일 +${t.added} -${t.removed}`;
  const commits = [...new Set(Object.values(rec.commits || {}).map((c) => `${c.hash.slice(0, 7)} ${c.subject}`))];
  item.tooltip = new vscode.MarkdownString([
    `**${name || '(세션 이름 없음)'}** · ${rec.agent}`,
    history.fmtTime(rec.startedAt),
    commits.length ? `커밋: ${commits.join(', ')}` : '커밋 전',
    rec.session && rec.session.id ? `세션 \`${rec.session.id}\`` : '',
  ].filter(Boolean).join('\n\n'));
  item.iconPath = new vscode.ThemeIcon(commits.length ? 'git-commit' : 'circle-outline');
  const s = rec.screens || {};
  item.contextValue = ['request', rec.session && rec.session.id && RESUME[rec.agent] ? 'session' : '', s.before ? 'before' : '', s.after ? 'after' : ''].filter(Boolean).join(';');
  return item;
}

function fileItem(rec, rel) {
  const f = rec.files[rel];
  const c = rec.commits && rec.commits[rel];
  const item = new vscode.TreeItem(path.posix.basename(rel), f.marks.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
  item.id = `${rec.id}/${rel}`;
  item.description = `+${f.added} -${f.removed} · ${c ? c.hash.slice(0, 7) : '커밋 전'}`;
  item.tooltip = `${rel}\n${c ? `커밋 ${c.hash.slice(0, 7)} ${c.subject}` : '커밋 전'}\n눌러서 전·후 비교`;
  item.resourceUri = vscode.Uri.file(path.join(rec.root, rel));
  item.iconPath = vscode.ThemeIcon.File; // 펼칠 수 있는 줄은 기본이 폴더 아이콘이라, 파일 종류 아이콘을 쓰라고 알린다
  item.command = { command: 'agentLiveView.history.diff', title: '전·후 비교', arguments: [{ rec, rel }] };
  return item;
}

function markItem(rec, rel, m) {
  const item = new vscode.TreeItem(`#${m.n} ${m.label}`, vscode.TreeItemCollapsibleState.None);
  item.id = `${rec.id}/${rel}#${m.n}`;
  item.description = `${m.line}줄`;
  item.tooltip = m.where || m.label;
  item.iconPath = new vscode.ThemeIcon('symbol-number');
  item.command = { command: 'agentLiveView.history.diff', title: '전·후 비교', arguments: [{ rec, rel, line: m.line }] };
  return item;
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {{ log: vscode.OutputChannel, replay: (rec: object) => void, screenUrl: (rec: object, kind: string) => Promise<string|null>,
 *           limits: () => { maxRequests: number, days: number } }} deps
 */
function createHistoryView(context, deps) {
  const emitter = new vscode.EventEmitter();
  const resolving = new Set(); // 커밋을 찾는 중인 요청(같은 요청을 겹쳐 찾지 않게)

  /** 커밋 전인 파일의 커밋을 뒤에서 찾고, 찾으면 목록을 새로 그린다 */
  function resolveLater(recs) {
    for (const rec of recs) {
      if (resolving.has(rec.id) || Object.keys(rec.files).every((rel) => rec.commits[rel])) continue;
      resolving.add(rec.id);
      history.resolveCommits(rec).then((n) => { if (n) refresh(); }).catch(() => {}).finally(() => resolving.delete(rec.id));
    }
  }

  const tree = {
    onDidChangeTreeData: emitter.event,
    getTreeItem: (n) => n.item,
    getChildren(n) {
      if (!n) {
        const roots = workspaceProjects();
        if (roots.length === 1) return this.getChildren({ root: roots[0] });
        return roots.map((root) => {
          const item = new vscode.TreeItem(path.basename(root), vscode.TreeItemCollapsibleState.Expanded);
          item.id = root; item.tooltip = root; item.iconPath = new vscode.ThemeIcon('folder'); item.contextValue = 'project';
          return { root, item };
        });
      }
      if (n.root && !n.rec) {
        const recs = history.list(n.root);
        resolveLater(recs);
        return recs.map((rec) => ({ rec, item: requestItem(rec) }));
      }
      if (n.rec && !n.rel) return Object.keys(n.rec.files).map((rel) => ({ rec: n.rec, rel, item: fileItem(n.rec, rel) }));
      return n.rec.files[n.rel].marks.map((m) => ({ item: markItem(n.rec, n.rel, m) }));
    },
  };

  const view = vscode.window.createTreeView(VIEW, { treeDataProvider: tree, showCollapseAll: true });

  function updateMessage() {
    const { requests, bytes } = history.stats();
    const { maxRequests, days } = deps.limits();
    view.message = requests
      ? `기록 ${requests}개 · ${(bytes / 1024 / 1024).toFixed(1)}MB · 프로젝트마다 최근 ${maxRequests}개, ${days}일 보관`
      : '아직 기록이 없습니다. 에이전트가 파일을 고치면 요청마다 여기에 쌓입니다.';
  }

  let timer = null;
  function refresh() {
    clearTimeout(timer);
    timer = setTimeout(() => { updateMessage(); emitter.fire(); }, 300); // 연달아 바뀌어도 한 번만 그린다
  }

  async function openScreen(node, kind) {
    const rec = node && node.rec;
    if (!rec) return;
    const url = await deps.screenUrl(rec, kind);
    if (!url) { vscode.window.showWarningMessage('저장한 화면을 열 수 없습니다(개발 서버 주소를 모름).'); return; }
    await vscode.commands.executeCommand('workbench.action.browser.open', { url });
  }

  async function clear(root) {
    const n = root ? history.list(root).length : history.stats().requests;
    const what = root ? `${path.basename(root)} 프로젝트의 기록 ${n}개` : `모든 프로젝트의 기록 ${n}개`;
    const ok = await vscode.window.showWarningMessage(`${what}를 지울까요? 되돌릴 수 없습니다.`, { modal: true }, '지우기');
    if (ok !== '지우기') return;
    history.clear(root || null);
    deps.log.appendLine(`기록 지움: ${root ? path.basename(root) : '전부'}`);
    refresh();
  }

  context.subscriptions.push(
    view, emitter,
    vscode.workspace.registerTextDocumentContentProvider(BLOB_SCHEME, blobProvider),
    vscode.commands.registerCommand('agentLiveView.history.refresh', refresh),
    // 설정창을 기록 보관 설정 두 개만 보이게 연다(글자 검색은 비슷한 다른 설정도 보여서 설정 ID로 거른다)
    vscode.commands.registerCommand('agentLiveView.history.settings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', '@id:agentLiveView.historyMaxRequests @id:agentLiveView.historyDays')),
    vscode.commands.registerCommand('agentLiveView.history.diff', async ({ rec, rel, line }) => {
      const f = rec.files[rel];
      const opts = line ? { selection: new vscode.Range(line - 1, 0, line - 1, 0) } : {};
      await vscode.commands.executeCommand('vscode.diff', blobUri(rec, f.before, rel, 'before'), blobUri(rec, f.after, rel, 'after'),
        `${path.posix.basename(rel)} (전 ↔ 후) · ${shortDate(rec.startedAt)}`, opts);
    }),
    vscode.commands.registerCommand('agentLiveView.history.replay', (node) => node && node.rec && deps.replay(node.rec)),
    vscode.commands.registerCommand('agentLiveView.history.resume', (node) => {
      const rec = node && node.rec;
      if (!rec || !rec.session.id || !RESUME[rec.agent]) return;
      const term = vscode.window.createTerminal({ name: `${rec.agent} · ${history.sessionName(rec) || shortDate(rec.startedAt)}`, cwd: rec.root });
      term.show();
      term.sendText(RESUME[rec.agent](rec.session.id));
    }),
    vscode.commands.registerCommand('agentLiveView.history.screenBefore', (node) => openScreen(node, 'before')),
    vscode.commands.registerCommand('agentLiveView.history.screenAfter', (node) => openScreen(node, 'after')),
    vscode.commands.registerCommand('agentLiveView.history.clearProject', async (node) => {
      const roots = workspaceProjects();
      const root = (node && node.root) || (roots.length === 1 ? roots[0]
        : (await vscode.window.showQuickPick(roots.map((r) => ({ label: path.basename(r), description: r, root: r })), { placeHolder: '기록을 지울 프로젝트' }) || {}).root);
      if (root) await clear(root);
    }),
    vscode.commands.registerCommand('agentLiveView.history.clearAll', () => clear(null)),
    view.onDidChangeVisibility((e) => { if (e.visible) refresh(); }),
  );
  updateMessage();
  return { refresh };
}

module.exports = { createHistoryView };
