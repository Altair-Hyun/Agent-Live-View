// Bash 명령 글자에서 파일 경로 후보 뽑기(순수). 셸을 흉내 낼 뿐 돌리지 않는다.
// bash-edits.js가 명령 직전 스냅숏에 넣을 파일을 고를 때 쓴다(Orca 훅 폴더에 함께 복사된다).
'use strict';
const os = require('os');
const path = require('path');

const SEPARATORS = new Set([' ', '\t', '\n', '\r', ';', '&', '|', '>', '<', '(', ')']);
const MAX_PATHS = 256; // 명령 하나에서 뽑는 경로 수

/**
 * 셸 따옴표를 풀며 낱말로 끊는다. 셸 해석기가 아니라 경로 후보만 찾으면 된다. win32는 \는 경로 구분자라 이스케이프가 아니다.
 * 낱말마다 { w, redir }: redir은 >·>>·>|·&>·<(앞의 fd 번호 포함) 뒤에 온 대상. >&2·2>&1 같은 복제는 대상이 아니다
 */
function scanWords(command, win32) {
  const words = [];
  let pending = false; // 방금 리다이렉트 연산자를 봤다: 다음 낱말이 그 대상
  let cur = '';
  let has = false; // '' 같은 빈 따옴표도 낱말로 센다(나중에 빈 글자라 걸러진다)
  let quote = null;
  const heredocs = []; // 같은 줄에서 연 heredoc들 { delim, dash }. 줄이 끝나면 본문을 건너뛴다
  const flush = () => { if (has && cur) { words.push({ w: cur, redir: pending }); pending = false; } cur = ''; has = false; };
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
    } else if (c === '>' || c === '<') {
      if (/^\d+$/.test(cur) && cur) { cur = ''; has = false; } // 2> 의 2: fd 번호는 낱말이 아니다
      flush();
      let j = i + 1;
      if (c === '>' && (command[j] === '>' || command[j] === '|')) j++;
      const dup = command[j] === '&' && /[\d-]/.test(command[j + 1] || ''); // >&2, 2>&1, >&-
      if (dup) {
        j++;
        while (/[\d-]/.test(command[j] || '')) j++;
        pending = false;
      } else {
        let k = j;
        while (command[k] === ' ' || command[k] === '\t') k++;
        pending = command[k] !== '(' && k < command.length; // <(…)·>(…)는 프로세스 치환
      }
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
      if (c !== ' ' && c !== '\t') pending = false;
    } else {
      cur += c; has = true;
    }
  }
  flush();
  return words;
}

/** 명령 글자에 나온 경로를 절대 경로로. 중복 없이 나온 순서, 256개까지. 상대 경로는 cd를 따르지 않고 cwd 기준 */
function pathsInCommand(command, cwd, { homedir = os.homedir(), platform = process.platform } = {}) {
  const win32 = platform === 'win32';
  const P = win32 ? path.win32 : path.posix;
  const out = new Set();
  for (const { w: word, redir } of scanWords(String(command || ''), win32)) {
    if (out.size >= MAX_PATHS) break;
    let w = word;
    if (redir && !/[$`*?[]/.test(w) && !w.startsWith('-')) { // 리다이렉트 대상은 /가 없어도 경로
      out.add(P.resolve(cwd, w));
      continue;
    }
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
    out.add(abs);
  }
  return [...out];
}

/**
 * /가 없는 맨 낱말(옵션·대입·글롭·셸 기호가 든 것과 리다이렉트 대상은 뺀다)을 cwd 기준 절대 경로로.
 * 믿는 레포 밖에서 `sed -i s/a/z/ b.txt`의 b.txt 같은 파일을 찾는 후보(실제 파일인지는 부르는 쪽이 본다)
 */
function bareWordsInCommand(command, cwd, { platform = process.platform } = {}) {
  const win32 = platform === 'win32';
  const P = win32 ? path.win32 : path.posix;
  const out = new Set();
  for (const { w, redir } of scanWords(String(command || ''), win32)) {
    if (redir || w.startsWith('-') || w === '.' || w === '..') continue;
    if (/[\\/=:$`*?[\]{}!~#<>|&;()"'\s]/.test(w)) continue;
    out.add(P.resolve(cwd, w));
  }
  return [...out];
}

/**
 * 네트워크 경로인가. 이런 경로는 stat만 해도 그 서버에 접속한다(Windows는 SMB로 사용자의 NTLM 자격 증명을 보내고,
 * macOS는 /net이 autofs로 그 호스트에 붙는다). 사용자가 승인하기 전의 명령 글자에서 나온 경로는 건드리지 않는다.
 * win32: \\서버\공유, \\?\UNC\…, //서버/공유처럼 \\·//로 시작하는 것 모두(\\.\ 장치·\\?\ 긴 경로 꼴도 함께 뺀다).
 * posix: /net, /Network 아래(대소문자 무시: macOS 기본 파일 시스템은 가리지 않는다)
 */
function networkPath(p, platform = process.platform) {
  const s = String(p);
  return platform === 'win32' ? /^[\\/]{2}/.test(s) : /^\/(net|network)(\/|$)/i.test(s);
}

module.exports = { scanWords, pathsInCommand, bareWordsInCommand, networkPath };
