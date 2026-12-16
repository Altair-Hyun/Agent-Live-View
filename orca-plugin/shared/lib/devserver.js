// 개발 서버 찾기: 이 프로젝트 폴더에서 실행된 프로세스가 열어 둔 TCP 포트 중 HTML을 돌려주는 첫 주소.
// - macOS·Linux: lsof로 "포트를 연 프로세스"와 "그 프로세스의 작업 폴더"를 본다.
// - Windows: 작업 폴더를 읽을 방법이 없어서, PowerShell로 "포트를 연 프로세스의 실행 명령"에
//   프로젝트 경로가 들어 있는지 본다(npm run dev → node C:\proj\node_modules\vite\bin\vite.js).
// 수정 훅이 화면 파일을 고칠 때 부른다. 무엇이 실패해도 null을 돌려준다.
'use strict';
const http = require('http');
const path = require('path');
const { execFile } = require('child_process');

const UI_FILE_RE = /\.(jsx|tsx|js|ts|mjs|cjs|vue|svelte|astro|css|scss|sass|less|html|htm|mdx)$/i;

function run(cmd, args, timeout = 4000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err && !out ? '' : String(out || '')));
  });
}

/** 경로 비교용: 구분자·대소문자(Windows)를 맞추고 끝에 구분자를 붙인다 */
function normDir(p, platform = process.platform) {
  let s = (platform === 'win32' ? path.win32 : path.posix).resolve(p).replace(/\\/g, '/');
  if (!s.endsWith('/')) s += '/';
  return platform === 'win32' ? s.toLowerCase() : s;
}

/** lsof -Fpn 출력 → [{ pid, host, port }] */
function parseLsofListen(out) {
  const rows = [];
  let pid = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1);
    else if (line.startsWith('n') && pid) {
      const addr = line.slice(1);
      const port = Number(addr.slice(addr.lastIndexOf(':') + 1));
      if (port) rows.push({ pid, host: addr.startsWith('127.0.0.1:') ? '127.0.0.1' : 'localhost', port });
    }
  }
  return rows;
}

/** PowerShell 출력("주소<TAB>포트<TAB>실행 명령") → [{ host, port, cmd }] */
function parseWinListen(out) {
  return out.split(/\r?\n/).map((l) => l.split('\t')).filter((c) => c.length >= 3 && Number(c[1]))
    .map(([addr, port, cmd]) => ({ host: addr === '127.0.0.1' ? '127.0.0.1' : 'localhost', port: Number(port), cmd: cmd || '' }));
}

/** 실행 명령에 프로젝트 폴더 경로가 들어 있는가(Windows) */
function commandInRoot(cmd, root) {
  const c = String(cmd).replace(/\\/g, '/').toLowerCase();
  return c.includes(normDir(root, 'win32'));
}

async function candidatesPosix(root) {
  const lsof = ['/usr/sbin/lsof', '/usr/bin/lsof'].find((p) => require('fs').existsSync(p)) || 'lsof';
  const listen = parseLsofListen(await run(lsof, ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn']));
  const want = normDir(root);
  const cwdOf = new Map();
  const out = [];
  for (const r of listen) {
    if (!cwdOf.has(r.pid)) {
      const o = await run(lsof, ['-a', '-p', r.pid, '-d', 'cwd', '-Fn']);
      const n = o.split('\n').find((l) => l.startsWith('n'));
      cwdOf.set(r.pid, n ? normDir(n.slice(1)) : '');
    }
    if (cwdOf.get(r.pid).startsWith(want)) out.push(r);
  }
  return out;
}

const WIN_PS = [
  '$p = @{}; Get-CimInstance Win32_Process | ForEach-Object { $p[[int]$_.ProcessId] = $_.CommandLine };',
  'Get-NetTCPConnection -State Listen | ForEach-Object { "$($_.LocalAddress)`t$($_.LocalPort)`t$($p[[int]$_.OwningProcess])" }',
].join(' ');

async function candidatesWindows(root) {
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_PS], 8000);
  return parseWinListen(out).filter((r) => commandInRoot(r.cmd, root));
}

/** 주소가 HTML을 돌려주는가(1초 안에) */
function servesHtml(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 1000 }, (res) => {
      resolve(/^text\/html/i.test(res.headers['content-type'] || ''));
      res.resume();
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

/** 프로젝트 폴더의 개발 서버 주소(예: http://127.0.0.1:5173/), 없으면 null */
async function findDevServer(root, platform = process.platform) {
  try {
    const list = platform === 'win32' ? await candidatesWindows(root) : await candidatesPosix(root);
    const seen = new Set();
    for (const r of list.sort((a, b) => a.port - b.port)) {
      const url = `http://${r.host}:${r.port}/`;
      if (seen.has(url)) continue;
      seen.add(url);
      if (await servesHtml(url)) return url;
    }
  } catch { /* 못 찾음 */ }
  return null;
}

module.exports = { UI_FILE_RE, findDevServer, parseLsofListen, parseWinListen, commandInRoot, normDir };
