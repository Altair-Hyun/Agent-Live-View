// Agent Live View 패널의 간단한 문법 색칠(의존성 없음). 한 줄씩: 문자열 s · 주석 c · 키워드/속성 k · 숫자/색 n · 태그 t.
// 여러 줄에 걸친 주석·문자열은 줄마다 따로 본다(재생 화면용으로 충분한 정도).
// 브라우저 <script>로 읽으면 globalThis.AlvHighlight, Node require로 읽으면 module.exports.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AlvHighlight = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const JS_KEYWORDS = 'const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|import|export|from|default|class|extends|new|this|async|await|try|catch|finally|throw|typeof|instanceof|in|of|null|undefined|true|false|yield|interface|type|enum|as|implements|public|private|protected|readonly|static';
  const STR = '"(?:[^"\\\\]|\\\\.)*"?|\'(?:[^\'\\\\]|\\\\.)*\'?';

  // 언어마다: 정규식(앞에 올수록 먼저)과 캡처 묶음별 색 종류
  const RULES = {
    js: {
      re: new RegExp(`(\\/\\/.*$|\\/\\*.*?(?:\\*\\/|$))|(${STR}|\`(?:[^\`\\\\]|\\\\.)*\`?)|(<\\/?)([A-Za-z][\\w.:-]*)|(?<![\\w$])(\\d+(?:\\.\\d+)?)(?![\\w$])|\\b(${JS_KEYWORDS})\\b`, 'g'),
      cls: ['c', 's', null, 't', 'n', 'k'],
    },
    css: {
      re: new RegExp(`(\\/\\*.*?(?:\\*\\/|$))|(${STR})|(@[\\w-]+)|([\\w-]+)(?=\\s*:)|(#[0-9a-fA-F]{3,8}\\b)|(?<![\\w#-])(-?\\d*\\.?\\d+(?:px|em|rem|%|vh|vw|vmin|vmax|ch|ms|s|deg|fr)?)(?![\\w-])`, 'g'),
      cls: ['c', 's', 'k', 'k', 'n', 'n'],
    },
    html: {
      re: new RegExp(`(<!--.*?(?:-->|$))|(<\\/?)([A-Za-z][\\w:-]*)|("[^"]*"?|'[^']*'?)`, 'g'),
      cls: ['c', null, 't', 's'],
    },
  };

  const LANG_OF_EXT = {
    js: 'js', jsx: 'js', ts: 'js', tsx: 'js', mjs: 'js', cjs: 'js', mts: 'js', cts: 'js',
    css: 'css', scss: 'css', sass: 'css', less: 'css',
    html: 'html', htm: 'html', vue: 'html', svelte: 'html', astro: 'html', mdx: 'html', xml: 'html', svg: 'html',
  };

  /** 파일 이름 → 'js' | 'css' | 'html' | 'plain' */
  function langOf(file) {
    const m = String(file || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return (m && LANG_OF_EXT[m[1]]) || 'plain';
  }

  /** 한 줄 → [{ text, cls }]. text를 이어 붙이면 원래 줄 */
  function tokenize(line, lang) {
    const rule = RULES[lang];
    if (!rule) return [{ text: line, cls: null }];
    const out = [];
    const push = (text, cls) => {
      if (!text) return;
      const prev = out[out.length - 1];
      if (prev && prev.cls === null && cls === null) prev.text += text;
      else out.push({ text, cls });
    };
    const re = new RegExp(rule.re.source, 'g');
    let last = 0;
    for (let m = re.exec(line); m; m = re.exec(line)) {
      if (m[0] === '') { re.lastIndex++; continue; }
      push(line.slice(last, m.index), null);
      for (let g = 1; g < m.length; g++) if (m[g] !== undefined) push(m[g], rule.cls[g - 1]);
      last = m.index + m[0].length;
    }
    push(line.slice(last), null);
    return out;
  }

  return { tokenize, langOf };
});
