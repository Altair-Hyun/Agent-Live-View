// 재생 계산 (VS Code에 의존하지 않는 순수 함수)
// - changesFromEvent: 훅 이벤트 → 파일별 { file, before, after, ops }
// - diffOps:          변경 전 → 후를 "여기서 이만큼 지우고 이걸 넣는다" 작업 목록으로
// - typingPlan:       넣을 글자를 사람이 치는 것 같은 단계(글자·지연)로
// - insertedRanges:   최종 내용에서 새로 들어간 구간(강조용)
'use strict';
const path = require('path');

/** 줄 단위로 나누되 줄바꿈 문자는 각 줄 끝에 붙여 둔다. */
function splitLines(s) {
  return s === '' ? [] : s.split(/(?<=\n)/);
}

function commonPrefix(a, b) {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) i++;
  return i;
}

function commonSuffix(a, b, skip = 0) {
  const max = Math.min(a.length, b.length) - skip;
  let i = 0;
  while (i < max && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
  return i;
}

/** 줄 목록 a → b의 차이를 [ ['=', 줄] | ['-', 줄] | ['+', 줄] ] 로 (LCS). */
function lineDiff(a, b) {
  const n = a.length, m = b.length;
  // 표가 너무 크면 가운데를 통째로 바꾼 것으로 본다(정확도보다 응답성을 택함).
  if (n * m > 4_000_000) return [...a.map((l) => ['-', l]), ...b.map((l) => ['+', l])];
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push(['=', a[i]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['-', a[i++]]);
    else out.push(['+', b[j++]]);
  }
  while (i < n) out.push(['-', a[i++]]);
  while (j < m) out.push(['+', b[j++]]);
  return out;
}

/**
 * 전·후 글을 줄로 나누고, 앞뒤의 같은 줄(head·tail)을 뺀 가운데만 줄 단위로 비교한다.
 * 재생 작업(diffOps)과 요청 기록의 줄 수·비교 출력이 함께 쓴다.
 */
function diffLines(before, after) {
  const a = splitLines(before), b = splitLines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head
    && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { a, b, head, tail, mid: lineDiff(a.slice(head, a.length - tail), b.slice(head, b.length - tail)) };
}

/**
 * 변경 전 → 후 작업 목록. 앞에서부터 차례로 적용하며, at은 "앞 작업이 이미 적용된 글"
 * 기준 위치다. 각 작업은 실제로 달라진 글자만 담는다.
 */
function diffOps(before, after) {
  if (before === after) return [];
  const { a, head, mid } = diffLines(before, after);

  const ops = [];
  let cur = a.slice(0, head).join('').length;
  let del = [], ins = [];
  const flush = () => {
    if (!del.length && !ins.length) return;
    const d = del.join(''), s = ins.join('');
    const p = commonPrefix(d, s);
    const q = commonSuffix(d, s, p);
    const op = { at: cur + p, del: d.slice(p, d.length - q), ins: s.slice(p, s.length - q) };
    if (op.del || op.ins) ops.push(op);
    cur += s.length;
    del = []; ins = [];
  };
  for (const [kind, line] of mid) {
    if (kind === '=') { flush(); cur += line.length; }
    else if (kind === '-') del.push(line);
    else ins.push(line);
  }
  flush();
  return ops;
}

function applyOp(text, op) {
  return text.slice(0, op.at) + op.ins + text.slice(op.at + op.del.length);
}

function applyOps(text, ops) {
  return ops.reduce(applyOp, text);
}

/** 최종 내용에서 새로 들어간 구간 [시작, 끝] 목록. 뒤 작업은 앞 구간을 밀지 않는다. */
function insertedRanges(ops) {
  return ops.filter((o) => o.ins).map((o) => [o.at, o.at + o.ins.length]);
}

/** Codex apply_patch 텍스트 → [{ kind, file, hunks: [{ oldLines, newLines }] }] */
function parsePatch(patch, cwd) {
  const abs = (p) => (path.isAbsolute(p) ? p : path.join(cwd || '/', p));
  const files = [];
  let cur = null, hunk = null;
  const newHunk = () => { hunk = { oldLines: [], newLines: [] }; cur.hunks.push(hunk); };
  for (const raw of String(patch || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    let m;
    if ((m = line.match(/^\*\*\* (Update|Add|Delete) File: (.+)$/))) {
      cur = { kind: m[1].toLowerCase(), file: abs(m[2].trim()), hunks: [] };
      hunk = null;
      files.push(cur);
      if (cur.kind === 'add') newHunk();
      continue;
    }
    if ((m = line.match(/^\*\*\* Move to: (.+)$/)) && cur) { cur.file = abs(m[1].trim()); continue; }
    if (line.startsWith('*** ')) { cur = null; hunk = null; continue; }
    if (!cur || cur.kind === 'delete') continue;
    if (line.startsWith('@@')) { newHunk(); continue; }
    if (!hunk) newHunk();
    const body = line.slice(1);
    if (line.startsWith('+')) hunk.newLines.push(body);
    else if (line.startsWith('-')) hunk.oldLines.push(body);
    else if (line.startsWith(' ') || line === '') { hunk.oldLines.push(body); hunk.newLines.push(body); }
  }
  for (const f of files) f.hunks = f.hunks.filter((h) => h.oldLines.length || h.newLines.length);
  return files;
}

/** after 안의 newText를 oldText로 되돌린다. 찾지 못하면 null. */
function undoOnce(after, oldText, newText) {
  if (newText === '') return null; // 어디였는지 알 수 없음
  const i = after.indexOf(newText);
  if (i < 0) return null;
  return after.slice(0, i) + oldText + after.slice(i + newText.length);
}

/**
 * 훅 이벤트 → 파일별 변경. 되살릴 수 없으면 ops를 비워 최종 내용만 보여 준다.
 * @param {object} ev 훅이 남긴 이벤트
 * @param {{ previous?: (file: string) => string | undefined }} [opts] 이전에 보여 준 내용
 */
function changesFromEvent(ev, opts = {}) {
  const raw = ev.snapshots || {};
  // 경로 표기가 달라도(Windows의 / 와 \ 섞임) 같은 파일의 내용을 찾는다
  const byPath = new Map(Object.keys(raw).map((k) => [path.resolve(k), k]));
  const snap = new Proxy(raw, { get: (o, f) => (typeof f === 'string' ? o[f] ?? o[byPath.get(path.resolve(f))] : undefined) });
  const previous = opts.previous || (() => undefined);
  const make = (file, before) => {
    const after = snap[file];
    if (typeof after !== 'string') return null;
    if (before === null) return { file, before: after, after, ops: [] };
    return { file, before, after, ops: diffOps(before, after) };
  };

  if (ev.tool === 'Edit' || ev.tool === 'MultiEdit') {
    let text = snap[ev.file];
    if (typeof text !== 'string') return [];
    for (const e of [...(ev.edits || [])].reverse()) {
      text = text === null ? null : undoOnce(text, e.old ?? '', e.new ?? '');
    }
    return [make(ev.file, text)].filter(Boolean);
  }

  if (ev.tool === 'Write') {
    const before = typeof ev.original === 'string' ? ev.original : (previous(ev.file) ?? '');
    return [make(ev.file, before)].filter(Boolean);
  }

  if (ev.tool === 'apply_patch') {
    return parsePatch(ev.patch, ev.cwd)
      .filter((f) => f.kind !== 'delete')
      .map((f) => {
        if (f.kind === 'add') return make(f.file, '');
        let text = snap[f.file];
        if (typeof text !== 'string') return null;
        for (const h of [...f.hunks].reverse()) {
          if (text === null) break;
          text = undoOnce(text, h.oldLines.join('\n'), h.newLines.join('\n'));
        }
        return make(f.file, text);
      })
      .filter(Boolean);
  }
  return [];
}

/**
 * 넣을 글자를 타이핑 단계로. 각 단계: { text, delay(ms, 이 단계를 넣은 뒤 기다릴 시간) }
 * - 초당 cps자, 흔들림 ±40%. 공백은 빠르게, 줄바꿈 뒤에는 잠깐 멈춘다.
 * - 줄바꿈 뒤 들여쓰기는 편집기처럼 한 번에 들어간다.
 * - 전체가 maxMs를 넘으면 여러 글자씩 묶어서 넣는다. 아주 긴 여러 줄이면 줄 단위로 넣는다.
 */
function typingPlan(text, { cps = 45, maxMs = 3500, rng = Math.random } = {}) {
  const lines = splitLines(text);
  if (lines.length > 30) {
    const delay = Math.max(8, Math.min(60, maxMs / lines.length));
    return lines.map((l) => ({ text: l, delay }));
  }
  // 글자 단위(한글·이모지 포함)로 나누고, 줄바꿈 + 뒤따르는 들여쓰기는 한 덩어리로.
  const units = [];
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '\n') {
      let u = '\n';
      while (i + 1 < chars.length && (chars[i + 1] === ' ' || chars[i + 1] === '\t')) u += chars[++i];
      units.push(u);
    } else units.push(chars[i]);
  }
  const base = 1000 / cps;
  const delayOf = (u) => {
    const jitter = 0.6 + rng() * 0.8;
    if (u.startsWith('\n')) return base * 3 * jitter;
    if (u === ' ' || u === '\t') return base * 0.5 * jitter;
    return base * jitter;
  };
  const raw = units.map((u) => ({ text: u, delay: delayOf(u) }));
  const total = raw.reduce((t, s) => t + s.delay, 0);
  if (total <= maxMs) return raw;
  const k = Math.ceil(total / maxMs);
  const out = [];
  for (let i = 0; i < raw.length; i += k) {
    const group = raw.slice(i, i + k);
    out.push({ text: group.map((s) => s.text).join(''), delay: group.reduce((t, s) => t + s.delay, 0) / k });
  }
  return out;
}

module.exports = {
  diffOps, diffLines, applyOp, applyOps, insertedRanges, parsePatch, changesFromEvent, typingPlan, splitLines,
};
