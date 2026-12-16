#!/usr/bin/env node
// Orca 요청 기록 찾기 명령: 공유 history.js(list | search | show)를 Orca 홈의 기록으로 실행한다.
// 기록 찾기 스킬(orca-live-view-history)이 이 파일을 부른다.
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');
const { orcaHome } = require('../lib/home');

const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'shared', 'history.js'), ...process.argv.slice(2)], {
  env: { ...process.env, AGENT_LIVE_VIEW_HOME: orcaHome() },
  stdio: 'inherit',
});
process.exitCode = r.status ?? 1;
