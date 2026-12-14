#!/usr/bin/env node
// 요청 기록 찾기 명령: 사람과 에이전트가 지난 요청(고친 파일·번호·세션·커밋)을 찾아본다.
//   node history.js list   [--all] [--limit N]     최근 요청(기본: 지금 폴더의 프로젝트)
//   node history.js search <낱말…> [--all]          세션 이름·파일·번호 설명·커밋 메시지에서 찾기
//   node history.js show   <요청 ID>                파일별 바뀐 줄과 전·후 내용 파일 위치
'use strict';
const path = require('path');
const H = require('./lib/history');
const { projectRoot } = require('./lib/marks');
const { diffLines } = require('./lib/replay');

const CONTEXT = 2; // 바뀐 줄 앞뒤로 보여 줄 줄 수(사람이 읽기 위한 출력 형식)

function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function commitText(rec, rel) {
  const c = rec.commits && rec.commits[rel];
  return c ? `commit ${c.hash.slice(0, 7)} "${c.subject}"` : 'uncommitted (커밋 전)';
}

function summary(rec) {
  const name = H.sessionName(rec);
  const lines = [`${rec.id}  ${fmtTime(rec.startedAt)}  ${rec.agent}${name ? ` · ${name}` : ''}  (${path.basename(rec.root)})`];
  for (const [rel, f] of Object.entries(rec.files)) {
    const marks = f.marks.map((m) => `#${m.n} ${m.line} ${m.label}`).join(' | ');
    lines.push(`  ${rel} +${f.added} -${f.removed}  ${commitText(rec, rel)}${marks ? `  ${marks}` : ''}`);
  }
  return lines.join('\n');
}

/** 바뀐 줄만, 앞뒤 CONTEXT줄과 함께. 떨어진 곳마다 "@@ line N"(수정 전 줄 번호)으로 나눈다. */
function hunks(before, after) {
  const { a, head, tail, mid } = diffLines(before, after);
  const rows = []; // [종류, 줄, 수정 전 줄 번호]
  let o = 1;
  for (let i = 0; i < head; i++) rows.push(['=', a[i], o++]);
  for (const [k, l] of mid) rows.push([k, l, k === '+' ? o : o++]);
  for (let i = a.length - tail; i < a.length; i++) rows.push(['=', a[i], o++]);
  const near = rows.map(() => false);
  rows.forEach(([k], i) => {
    if (k === '=') return;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(rows.length - 1, i + CONTEXT); j++) near[j] = true;
  });
  const out = [];
  let prev = -2;
  rows.forEach(([k, l, n], i) => {
    if (!near[i]) return;
    if (i !== prev + 1) out.push(`@@ line ${n}`);
    out.push(`${k === '=' ? ' ' : k}${l.replace(/\n$/, '')}`);
    prev = i;
  });
  return out.join('\n');
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const all = rest.includes('--all');
  const li = rest.indexOf('--limit');
  const limit = li >= 0 ? Number(rest[li + 1]) || 20 : 20;
  const words = rest.filter((w, i) => !w.startsWith('--') && rest[i - 1] !== '--limit');
  const root = all ? null : projectRoot(process.cwd());
  const roots = root ? [root] : H.projects();

  if (cmd === 'list' || cmd === 'search') {
    let recs = cmd === 'list' ? roots.flatMap((r) => H.list(r)) : H.search(words, { root });
    recs = recs.sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
    for (const rec of recs) await H.resolveCommits(rec);
    console.log(recs.length ? recs.map(summary).join('\n\n') : '(기록 없음)');
    return 0;
  }
  if (cmd === 'show' && words[0]) {
    const rec = H.find(words[0]);
    if (!rec) { console.error(`요청을 찾지 못했습니다: ${words[0]}`); return 1; }
    await H.resolveCommits(rec);
    const dir = H.projectDir(rec.root);
    const parts = [summary(rec), `base ${rec.base ? rec.base.slice(0, 7) : '-'}  session ${rec.session.id || '-'}`];
    for (const [rel, f] of Object.entries(rec.files)) {
      parts.push(`\n=== ${rel}  ${commitText(rec, rel)}`);
      parts.push(`before: ${path.join(dir, 'blobs', f.before.slice(0, 2), f.before)}`);
      parts.push(`after:  ${path.join(dir, 'blobs', f.after.slice(0, 2), f.after)}`);
      parts.push(hunks(H.readBlob(dir, f.before) || '', H.readBlob(dir, f.after) || ''));
    }
    console.log(parts.join('\n'));
    return 0;
  }
  console.log('사용법: node history.js list [--all] [--limit N] | search <낱말…> [--all] | show <요청 ID>');
  return cmd ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });

module.exports = { hunks };
