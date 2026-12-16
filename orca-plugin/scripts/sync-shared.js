#!/usr/bin/env node
// agent-live-view/의 공유 파일을 orca-plugin/shared/로 복사한다. 플러그인은 자기 폴더 밖 파일을 읽지 못하기 때문이다.
//   node orca-plugin/scripts/sync-shared.js          복사
//   node orca-plugin/scripts/sync-shared.js --check  다르면 이름을 찍고 exit 1 (CI)
// shared/는 손으로 고치지 않는다. 고칠 일은 agent-live-view/에서 하고 다시 복사한다.
'use strict';
const fs = require('fs');
const path = require('path');

const SHARED_FILES = [
  'edit-hook.js', 'prompt-hook.js', 'history.js',
  'lib/replay.js', 'lib/marks.js', 'lib/history.js', 'lib/devserver.js', 'lib/proxy.js', 'lib/hooks-setup.js',
  'media/overlay.js',
];

/** from의 SHARED_FILES 중 to와 다른 것을 찾고, check가 아니면 복사한다 */
function syncShared({ from, to, check = false }) {
  const changed = [];
  for (const rel of SHARED_FILES) {
    const src = path.join(from, ...rel.split('/'));
    const dst = path.join(to, ...rel.split('/'));
    const data = fs.readFileSync(src);
    let old = null;
    try { old = fs.readFileSync(dst); } catch { /* 없음 */ }
    if (old && old.equals(data)) continue;
    changed.push(rel);
    if (check) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, data);
  }
  return { changed };
}

if (require.main === module) {
  const root = path.join(__dirname, '..', '..');
  const check = process.argv.includes('--check');
  const { changed } = syncShared({ from: path.join(root, 'agent-live-view'), to: path.join(root, 'orca-plugin', 'shared'), check });
  if (check && changed.length) {
    console.error(`shared/가 agent-live-view/와 다릅니다: ${changed.join(', ')}\n  node orca-plugin/scripts/sync-shared.js 로 다시 복사하세요.`);
    process.exitCode = 1;
  } else if (!check) {
    console.log(changed.length ? `복사함: ${changed.join(', ')}` : '바뀐 파일 없음');
  }
}

module.exports = { SHARED_FILES, syncShared };
