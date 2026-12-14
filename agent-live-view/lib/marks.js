// 번호 표시(marks): 바뀐 곳마다 번호를 붙이고, 화면 요소와 연결할 단서를 만든다.
// - describeOp:    재생 작업(op) 하나 → { line, endLine, selectors, texts, label }
// - extractNumbers: 사용자 메시지 속 "2번", "#2", "②" → [2]
// - formatContext:  번호 → 에이전트가 읽을 위치 설명
// - saveMarks/loadMarks/resetMarks: 프로젝트별 번호 저장(질문 훅과 확장이 함께 씀)
// - savePrefs/loadPrefs: 켜기/끄기 설정을 훅에 전달
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const CSS_RE = /\.(css|scss|sass|less)$/i;
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

function lineOf(text, offset) {
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

function cssEscape(s) {
  return s.replace(/([^\w-])/g, '\\$1');
}

function cleanSelector(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').trim();
}

/** CSS에서 offset이 들어 있는 가장 안쪽 규칙의 선택자 목록. @media 등은 건너뛴다. */
function cssSelectorsAt(text, offset) {
  let depth = 0;
  for (let i = offset - 1; i >= 0; i--) {
    const c = text[i];
    if (c === '}') depth++;
    else if (c === '{') {
      if (depth > 0) { depth--; continue; }
      const from = Math.max(text.lastIndexOf('}', i - 1), text.lastIndexOf('{', i - 1), text.lastIndexOf(';', i - 1)) + 1;
      const sel = cleanSelector(text.slice(from, i));
      if (sel && !sel.startsWith('@')) return splitSelectors(sel);
    }
  }
  // 규칙 바깥(선택자 자체를 바꾼 경우): 그 줄부터 다음 '{'까지
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const brace = text.indexOf('{', offset);
  if (brace === -1) return [];
  const sel = cleanSelector(text.slice(lineStart, brace));
  return sel && !sel.startsWith('@') ? splitSelectors(sel) : [];
}

function splitSelectors(sel) {
  return sel.split(',').map((s) => s.trim()).filter((s) => s && !s.includes('&'));
}

/** 줄들에 있는 className/class 값 → '.a.b' 선택자 */
function classSelectors(lines) {
  const out = [];
  const re = /\b(?:className|class)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["'`]([^"'`]*)["'`]\s*\})/g;
  for (const line of lines) {
    for (const m of line.matchAll(re)) {
      const classes = (m[1] ?? m[2] ?? m[3] ?? '').split(/\s+/).filter((c) => c && !/[${}]/.test(c));
      if (classes.length) out.push(classes.map((c) => `.${cssEscape(c)}`).join(''));
    }
  }
  return out;
}

/** 넣은 글자에서 화면에 보일 글자만: 태그·중괄호 식을 빼고 공백 정리 */
function visibleText(ins, after, at) {
  const lastLt = after.lastIndexOf('<', at - 1), lastGt = after.lastIndexOf('>', at - 1);
  if (lastLt > lastGt) return null; // 태그 속성 안
  const t = ins.replace(/<[^>]*>/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length >= 2 && /[\p{L}\p{N}]/u.test(t) ? t : null;
}

/** Text of the changed lines that would show on screen (tags and {expressions} removed). Nothing if it's 1 character or less */
function lineText(lines) {
  const t = lines.join(' ').replace(/<[^>]*>/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length >= 2 && !/[<>]/.test(t) ? t : null;
}

const uniq = (a) => [...new Set(a)];

/**
 * 재생 작업 하나를 화면과 연결할 단서로.
 * @param {string} file 실제 파일 경로
 * @param {string} after 수정 후 내용
 * @param {{at:number, del:string, ins:string}} op
 */
function describeOp(file, after, op) {
  const start = op.at;
  const end = op.at + op.ins.length;
  const line = lineOf(after, start) + 1;
  const endLine = lineOf(after, Math.max(start, end - (op.ins.endsWith('\n') ? 1 : 0))) + 1;
  const base = path.basename(file);
  const fallback = `${base}:${line}`;

  if (CSS_RE.test(file)) {
    const selectors = uniq(cssSelectorsAt(after, start));
    return { line, endLine, selectors, texts: [], label: selectors[0] || fallback };
  }
  const lines = after.split('\n').slice(line - 1, endLine);
  const selectors = uniq(classSelectors(lines));
  const t = op.ins ? visibleText(op.ins, after, start) : null;
  // When text was inserted, search first with the whole changed line's text (more specific), then the inserted fragment
  const whole = t ? lineText(lines) : null;
  const texts = uniq([whole, t].filter(Boolean));
  return { line, endLine, selectors, texts, label: texts[0] || selectors[0] || fallback };
}

/** "2번", "#2", "②" → 숫자 목록(나온 순서, 중복 제거). "#2a2a2a"·"#123456" 같은 색 코드는 제외 */
function extractNumbers(prompt) {
  const s = String(prompt || '');
  const hits = [];
  for (const m of s.matchAll(/(\d{1,3})\s*번/g)) hits.push([m.index, Number(m[1])]);
  for (const m of s.matchAll(/#\s?(\d{1,3})(?!\w)/g)) hits.push([m.index, Number(m[1])]);
  [...s].forEach((ch, i) => {
    const k = CIRCLED.indexOf(ch);
    if (k >= 0) hits.push([i, k + 1]);
  });
  return uniq(hits.sort((a, b) => a[0] - b[0]).map((h) => h[1])).filter((n) => n > 0);
}

function formatContext(marks, numbers, root) {
  const rows = [];
  for (const n of numbers) {
    const m = marks.find((x) => x.n === n);
    if (!m) continue;
    const r = root ? path.relative(root, m.file) : '';
    // 프로젝트 안이면 상대 경로(구분자는 /), 밖이면 그대로. path.relative가 Windows의 / \ 섞임도 맞춘다.
    const rel = r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : m.file;
    const lines = m.line === m.endLine ? `${m.line}` : `${m.line}-${m.endLine}`;
    let row = `#${n} = ${rel} ${m.line === m.endLine ? 'line' : 'lines'} ${lines}`;
    if (m.selectors && m.selectors.length) row += ` (${m.selectors.join(', ')})`;
    if (m.texts && m.texts.length) row += ` — on-screen text '${m.texts[0]}'`;
    if (m.agent) row += ` · changed by ${m.agent} in the previous request`;
    rows.push(row);
  }
  if (!rows.length) return '';
  return ['[Agent Live View] The numbers the user mentions refer to the numbered changes from the previous request, shown in the browser and the agent pane:', ...rows].join('\n');
}

// ── 저장 ──
function defaultHome() {
  return process.env.AGENT_LIVE_VIEW_HOME || path.join(os.homedir(), '.claude', 'agent-live-view');
}

/** 프로젝트 폴더 → 짧은 이름(번호·기록 파일을 프로젝트별로 나눌 때) */
function projectId(root) {
  return crypto.createHash('sha1').update(root).digest('hex').slice(0, 16);
}

function marksFile(root, home = defaultHome()) {
  return path.join(home, 'marks', `${projectId(root)}.json`);
}

function loadMarks(root, home) {
  try { return JSON.parse(fs.readFileSync(marksFile(root, home), 'utf8')); } catch { return []; }
}

/** 본인만 읽는 폴더에 JSON을 통째로 바꿔 쓴다(읽는 쪽이 반쯤 쓴 파일을 보지 않게) */
function writeJsonAtomic(f, data) {
  const dir = path.dirname(f);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

function saveMarks(root, marks, home) {
  writeJsonAtomic(marksFile(root, home), marks);
}

function resetMarks(root, home) {
  try { fs.unlinkSync(marksFile(root, home)); } catch { /* 없음 */ }
}

// ── 켜기/끄기 (VS Code 설정을 확장이 적어 두면, VS Code 밖에서 도는 훅이 읽는다) ──
const prefsFile = (home = defaultHome()) => path.join(home, 'prefs.json');

/** 파일이 없거나 깨졌으면 {} = 모두 켜짐 */
function loadPrefs(home) {
  try { return JSON.parse(fs.readFileSync(prefsFile(home), 'utf8')) || {}; } catch { return {}; }
}

function savePrefs(prefs, home) {
  writeJsonAtomic(prefsFile(home), prefs);
}

// ── 확장이 켜져 있는지 (훅이 읽어 갈 확장이 없을 때 전달 파일을 쌓지 않게) ──
// 확장은 켜질 때 alive/<프로세스 번호> 파일을 만들고 꺼질 때 지운다. 시간 기준이 아니라 프로세스가 살아 있는지로 본다.
const aliveDir = (home = defaultHome()) => path.join(home, 'alive');

/** 이 프로세스를 '켜짐'으로 표시한다. 돌려주는 함수를 부르면 표시를 지운다. */
function markAlive(home, pid = process.pid) {
  const f = path.join(aliveDir(home), String(pid));
  writeJsonAtomic(f, { pid });
  return () => { try { fs.unlinkSync(f); } catch { /* 이미 없음 */ } };
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } // EPERM: 있지만 신호 권한만 없음
}

/** 표시된 확장 프로세스 중 하나라도 살아 있으면 true. 죽은 표시(비정상 종료로 남은 것)는 지운다. */
function extensionRunning(home) {
  let names;
  try { names = fs.readdirSync(aliveDir(home)); } catch { return false; }
  let alive = false;
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    if (pidAlive(Number(n))) alive = true;
    else { try { fs.unlinkSync(path.join(aliveDir(home), n)); } catch { /* 다른 쪽이 지움 */ } }
  }
  return alive;
}

/** 프로젝트 기준 폴더: git 최상위, 아니면 그 폴더(실제 경로) */
function projectRoot(dir) {
  try {
    const top = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (top) return fs.realpathSync(top);
  } catch { /* git 아님 */ }
  try { return fs.realpathSync(dir); } catch { return dir; }
}

module.exports = {
  describeOp, extractNumbers, formatContext, marksFile, loadMarks, saveMarks, resetMarks, projectRoot,
  loadPrefs, savePrefs, writeJsonAtomic, defaultHome, markAlive, extensionRunning, projectId,
};
