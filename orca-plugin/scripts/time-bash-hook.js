#!/usr/bin/env node
// 속도 재기: Orca Bash 훅이 `true` 명령 하나에 쓰는 시간(Pre + Post)을 n번 재서 최소·중앙값·최대(ms)를 찍는다.
//   node orca-plugin/scripts/time-bash-hook.js [레포=.] [n=10]
// 가짜 Orca 환경(임시 홈 + 워커 켜짐 표시 + 그 레포를 믿는 워크스페이스로)에서 훅을 프로세스로 돌린다.
// 실제 ~/.claude/orca-live-view 는 건드리지 않는다. 목표: 중앙값 300ms 이하.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { markAlive, writeJsonAtomic } = require('../shared/lib/marks');

const HOOK = path.join(__dirname, '..', 'hooks', 'orca-bash-hook.js');

/** PATH에서 실행 파일 찾기(셸 없이, `which`와 같은 일) */
function which(name, env = process.env) {
  const exts = process.platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD').split(';') : [''];
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      const f = path.join(dir, name + ext);
      try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch { /* 다음 */ }
    }
  }
  return null;
}

function runHook(input, env) {
  spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env, stdio: ['pipe', 'ignore', 'ignore'] });
}

function main() {
  const repo = fs.realpathSync(path.resolve(process.argv[2] || '.'));
  const n = Math.max(1, Number(process.argv[3]) || 10);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'time-bash-hook-'));
  const stop = markAlive(home);
  try {
    writeJsonAtomic(path.join(home, 'workspaces.json'), { v: 1, paths: [repo] });
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('AGENT_LIVE_VIEW_')) env[k] = v;
    env.ORCA_APP_VERSION = '1.4.310';
    env.ORCA_LIVE_VIEW_HOME = home;

    const times = [];
    for (let i = 0; i < n; i++) {
      const base = { session_id: 'time-bash-hook', cwd: repo, tool_name: 'Bash', tool_input: { command: 'true' }, tool_use_id: `t${Date.now()}_${i}` };
      const t0 = process.hrtime.bigint();
      runHook({ ...base, hook_event_name: 'PreToolUse' }, env);
      runHook({ ...base, hook_event_name: 'PostToolUse' }, env);
      times.push(Number(process.hrtime.bigint() - t0) / 1e6);
    }
    const s = [...times].sort((a, b) => a - b);
    const median = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
    const r = (x) => Math.round(x);
    console.log(`레포: ${repo}`);
    console.log(`git: ${which('git', env) || '(PATH에 없음)'}`);
    console.log(`Pre+Post ${n}번: 최소 ${r(s[0])} / 중앙값 ${r(median)} / 최대 ${r(s[s.length - 1])} ms  (목표 중앙값 ≤ 300)`);
    console.log(`부하(loadavg): ${os.loadavg().map((x) => x.toFixed(2)).join(' ')}`);
  } finally {
    stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

main();
