// Bash 명령이 바꾼 파일 잡기(1부, 순수): 명령 글자에서 경로 뽑기, git 기록(reflog) 가리기.
'use strict';
const os = require('os');
const path = require('path');

const SEPARATORS = new Set([' ', '\t', '\n', '\r', ';', '&', '|', '>', '<', '(', ')']);

/** 셸 따옴표를 풀며 낱말로 끊는다. 셸 해석기가 아니라 경로 후보만 찾으면 된다. win32는 \는 경로 구분자라 이스케이프가 아니다 */
function splitWords(command, win32) {
  const words = [];
  let cur = '';
  let has = false; // '' 같은 빈 따옴표도 낱말로 센다(나중에 빈 글자라 걸러진다)
  let quote = null;
  const heredocs = []; // 같은 줄에서 연 heredoc들 { delim, dash }. 줄이 끝나면 본문을 건너뛴다
  const flush = () => { if (has && cur) words.push(cur); cur = ''; has = false; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = null; else cur += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && !win32 && command[i + 1] === '\n') i++; // 줄 잇기: 둘 다 버린다
      else if (c === '\\' && !win32 && i + 1 < command.length) cur += command[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c; has = true;
    } else if (c === '\\' && !win32 && command[i + 1] === '\n') {
      flush(); i++; // 줄 잇기는 낱말 구분
    } else if (c === '\\' && !win32 && i + 1 < command.length) {
      cur += command[++i]; has = true;
    } else if (c === '<' && command[i + 1] === '<') {
      flush();
      if (command[i + 2] === '<') { i += 2; continue; } // <<< here-string은 heredoc이 아니다
      let j = i + 2;
      const dash = command[j] === '-';
      if (dash) j++;
      while (command[j] === ' ' || command[j] === '\t') j++;
      let delim = '';
      for (; j < command.length && !SEPARATORS.has(command[j]); j++) {
        if (command[j] !== "'" && command[j] !== '"' && command[j] !== '\\') delim += command[j];
      }
      if (delim) heredocs.push({ delim, dash });
      i = j - 1;
    } else if (c === '\n' && heredocs.length) {
      flush();
      let pos = i + 1;
      for (const { delim, dash } of heredocs.splice(0)) {
        while (pos < command.length) {
          let end = command.indexOf('\n', pos);
          if (end < 0) end = command.length;
          let l = command.slice(pos, end);
          if (dash) l = l.replace(/^\t+/, '');
          pos = Math.min(end + 1, command.length);
          if (l === delim) break;
        }
      }
      i = pos - 1;
    } else if (SEPARATORS.has(c)) {
      flush();
    } else {
      cur += c; has = true;
    }
  }
  flush();
  return words;
}

/** 명령 글자에 나온 경로를 절대 경로로. 중복 없이 나온 순서. 상대 경로는 cd를 따르지 않고 cwd 기준 */
function pathsInCommand(command, cwd, { homedir = os.homedir(), platform = process.platform } = {}) {
  const win32 = platform === 'win32';
  const P = win32 ? path.win32 : path.posix;
  const out = [];
  for (let w of splitWords(String(command || ''), win32)) {
    if (w.startsWith('-')) {
      const eq = w.indexOf('=');
      if (eq < 0) continue;
      w = w.slice(eq + 1);
    }
    if (!w || w.includes('://')) continue;
    // 홈: ~, ~/…, $HOME, $HOME/…, ${HOME}, ${HOME}/… (맨몸 ~·$HOME도 홈 폴더로 푼다)
    const home = /^(?:~|\$HOME|\$\{HOME\})(?:[\\/](.*))?$/.exec(w);
    let abs;
    if (home && (home[1] !== undefined || !w.includes('/'))) {
      abs = P.resolve(homedir, home[1] || '.');
    } else {
      let x = w;
      if (win32) {
        const g = /^\/([A-Za-z])(?:\/(.*))?$/.exec(x); // /c/w/b.txt → C:\w\b.txt
        if (g) x = `${g[1].toUpperCase()}:/${g[2] || ''}`;
      }
      const looksLikePath = x.includes('/') || (win32 && (x.includes('\\') || /^[A-Za-z]:/.test(x)));
      if (!looksLikePath) continue;
      abs = P.resolve(cwd, x);
    }
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}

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

module.exports = { pathsInCommand, classifyReflog };
