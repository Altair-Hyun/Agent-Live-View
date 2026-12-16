#!/usr/bin/env node
// 손 확인용: 파일 하나를 실제로 고치고, Orca 수정 훅이 남기는 것과 같은 이벤트를 Orca 전달 폴더에 넣는다.
//   node orca-plugin/scripts/demo-event.js <파일> [--block] [--preview http://localhost:5173/]
// 파일이 없으면 작은 JSX 견본을 만든다. 있으면 'Save' ↔ 'Save PDF'를 바꾼다(없으면 끝에 한 줄을 더한다).
// 워커가 켜져 있어야 재생된다. 사용자 프로젝트 파일이 아니라 시험용 파일에 쓴다.
'use strict';
const fs = require('fs');
const path = require('path');
const { orcaHome, inboxDir } = require('../lib/home');
const { buildEvent } = require('../shared/edit-hook');
const { writeJsonAtomic } = require('../shared/lib/marks');

const SAMPLE = [
  'export function Toolbar() {',
  '  return (',
  '    <div className="toolbar">',
  '      <h1 className="title">Invoice</h1>',
  '      <button className="btn">Save</button>',
  '    </div>',
  '  );',
  '}',
  '',
].join('\n');

async function main() {
  const args = process.argv.slice(2);
  const file = args[0] && path.resolve(args[0]);
  if (!file) { console.error('사용법: node orca-plugin/scripts/demo-event.js <파일> [--preview <주소>]'); process.exitCode = 1; return; }
  const i = args.indexOf('--preview');
  const preview = i >= 0 ? args[i + 1] : null;

  let before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (before === null) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, SAMPLE);
    before = SAMPLE;
  }
  let oldText, newText;
  if (args.includes('--block') && before.includes('</button>\n')) {
    // 긴 입력(여러 줄)을 넣어 재생 중인 모습을 보기 좋게
    oldText = '</button>\n';
    newText = '</button>\n      <small className="hint">Ctrl+S 로 저장 · 마지막 저장 {savedAt}</small>\n      <a className="link" href="/help">도움말</a>\n';
    if (before.includes('className="hint"')) { oldText = before.slice(before.indexOf('</button>\n'), before.indexOf('</div>')); newText = '</button>\n    '; }
  } else if (before.includes('>Save PDF<')) { oldText = '>Save PDF<'; newText = '>Save<'; }
  else if (before.includes('>Save<')) { oldText = '>Save<'; newText = '>Save PDF<'; }
  else { oldText = before.slice(-1); newText = `${oldText}// edited ${new Date().toLocaleTimeString()}\n`; }
  const after = before.replace(oldText, newText);
  fs.writeFileSync(file, after);

  const input = { tool_name: 'Edit', cwd: path.dirname(file), session_id: 'demo', tool_input: { file_path: file, old_string: oldText, new_string: newText } };
  const ev = await buildEvent(input, preview ? { AGENT_LIVE_VIEW_PREVIEW_URL: preview } : { AGENT_LIVE_VIEW_PREVIEW_URL: 'none' });
  if (!preview) ev.preview_url = null;
  const out = path.join(inboxDir(orcaHome()), `${String(ev.ts).padStart(13, '0')}-${process.pid}-demo.json`);
  writeJsonAtomic(out, ev);
  console.log(`이벤트를 넣었습니다: ${path.basename(file)} (${oldText.trim()} → ${newText.trim()})\n  ${out}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
