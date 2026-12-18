// Agent Live View 패널 배너 결정(순수): 훅 등록 상태 → { text, button } 또는 null.
// 브라우저 <script>로 읽으면 globalThis.AlvBanners, Node require로 읽으면 module.exports.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AlvBanners = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * @param {Array<{state: string}>|null} states 에이전트마다 훅 상태('none'|'current'|'broken'|'outdated'|'unreadable')
   * @returns {{ text: string, button: string|null }|null} null이면 배너 없음
   */
  function hookBanner(states) {
    if (!Array.isArray(states)) return null;
    if (!states.length) {
      return { text: 'Claude Code·Codex 설정 폴더(~/.claude, ~/.codex)를 찾지 못했습니다. 에이전트를 한 번 실행한 뒤 패널을 다시 열어 주세요.', button: null };
    }
    const has = (...names) => states.some((s) => names.includes(s && s.state));
    if (has('broken')) return { text: '훅이 가리키는 Node.js를 찾을 수 없습니다.', button: '다시 등록' };
    if (has('none', 'unreadable')) return { text: '에이전트 훅이 등록되지 않았습니다. 등록해야 수정이 여기에 보입니다.', button: '등록' };
    if (has('outdated')) return { text: 'Bash 수정도 보려면 훅을 다시 등록해 주세요', button: '다시 등록' };
    return null;
  }

  return { hookBanner };
});
