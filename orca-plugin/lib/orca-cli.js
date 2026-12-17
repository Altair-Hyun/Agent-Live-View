// orca 명령 찾기·실행. Orca 플러그인 API에는 내장 브라우저를 열거나 패널을 앞으로 꺼내는 기능이 없어서
// 워커가 orca CLI를 부른다(2026-12-16 확인: 워커 환경엔 ORCA_CLI_COMMAND도 PATH의 orca도 없고, macOS 기본 위치는 동작).
// 실패는 예외 대신 false / [] 로 돌려준다: 부르는 쪽은 주소 복사 안내로 넘어간다. --focus는 쓰지 않는다(초점을 빼앗지 않게).
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const DARWIN_BIN = '/Applications/Orca.app/Contents/Resources/bin/orca';

/** orca 실행 파일 위치. 없으면 null */
function findOrca({ env = process.env, platform = process.platform, exists = fs.existsSync, execPath = process.execPath } = {}) {
  if (env.ORCA_CLI_COMMAND && exists(env.ORCA_CLI_COMMAND)) return env.ORCA_CLI_COMMAND;
  if (platform === 'darwin' && exists(DARWIN_BIN)) return DARWIN_BIN;
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  // Windows는 설치해도 PATH에 orca가 없다. 워커는 Orca.exe가 돌리므로(execPath) 그 옆의 resources\bin\orca.exe를 쓴다
  if (win && execPath) {
    const bundled = P.join(P.dirname(execPath), 'resources', 'bin', 'orca.exe');
    if (exists(bundled)) return bundled;
  }
  // Windows는 orca.exe만 찾는다: Node는 셸 없이 .cmd를 실행하지 못하고, 주소를 셸 인자로 넘기면 따옴표가 깨지기 쉽다
  const names = win ? ['orca.exe'] : ['orca'];
  const dirs = String(env.PATH || env.Path || '').split(win ? ';' : ':').filter(Boolean);
  for (const d of dirs) for (const n of names) { const p = P.join(d, n); if (exists(p)) return p; }
  return null;
}

function defaultRun(bin, args) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 10_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || '') });
    });
  });
}

/** @returns {{ tabList(root): Promise<{page:string,url:string}[]>, tabCreate(url, root): Promise<boolean>, goto(page, url): Promise<boolean>, openPanel(pluginKey, panelId): Promise<boolean>, agentList(): Promise<object[]> }} */
function createCli({ bin, run = defaultRun }) {
  /** --json 결과의 result, 실패면 null */
  async function call(args) {
    let r;
    try { r = await run(bin, [...args, '--json']); } catch { return null; }
    if (!r || r.code !== 0) return null;
    try { const d = JSON.parse(r.stdout); return d && d.ok ? (d.result ?? {}) : null; } catch { return null; }
  }
  return {
    async tabList(root) {
      const res = await call(['tab', 'list', '--worktree', `path:${root}`]);
      const tabs = res && Array.isArray(res.tabs) ? res.tabs : [];
      return tabs.filter((t) => t && t.browserPageId && t.url).map((t) => ({ page: t.browserPageId, url: t.url }));
    },
    async tabCreate(url, root) {
      return !!(await call(['tab', 'create', '--url', url, '--worktree', `path:${root}`, '--split', 'right']));
    },
    async goto(page, url) {
      return !!(await call(['goto', '--page', page, '--url', url]));
    },
    async agentList() {
      const res = await call(['agent', 'list']);
      return res && Array.isArray(res.agents) ? res.agents : [];
    },
    async openPanel(pluginKey, panelId) {
      return !!(await call(['plugin', 'open', pluginKey, '--panel', panelId]));
    },
  };
}

module.exports = { DARWIN_BIN, findOrca, createCli };
