// Orca 설정 화면의 값 → 플러그인이 쓰는 설정. 기본값과 범위는 VS Code 확장(package.json)과 같다.
'use strict';

const DEFAULTS = Object.freeze({
  enabled: true, typingReplay: true, typingSpeed: 45, highlightSeconds: 6, openBrowser: true, numberBadges: true,
  numberReferences: true, agentsClaudeCode: true, agentsCodex: true, historyMaxRequests: 100, historyDays: 15,
});

/** 숫자 설정의 범위. integer는 내림 */
const RANGES = {
  typingSpeed: { min: 5 },
  highlightSeconds: { min: 0 },
  historyMaxRequests: { min: 1, max: 1000, integer: true },
  historyDays: { min: 1, max: 365, integer: true },
};

function readSettings(raw) {
  const out = {};
  for (const [key, def] of Object.entries(DEFAULTS)) {
    const v = raw ? raw[key] : undefined;
    if (typeof def === 'boolean') { out[key] = typeof v === 'boolean' ? v : def; continue; }
    let n = typeof v === 'number' && Number.isFinite(v) ? v : def;
    const r = RANGES[key] || {};
    if (r.integer) n = Math.floor(n);
    if (r.min !== undefined) n = Math.max(r.min, n);
    if (r.max !== undefined) n = Math.min(r.max, n);
    out[key] = n;
  }
  return out;
}

module.exports = { DEFAULTS, readSettings };
