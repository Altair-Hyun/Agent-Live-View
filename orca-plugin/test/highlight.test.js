// 간단한 문법 색칠(순수, 의존성 없음): 토큰을 이어 붙이면 원래 줄이어야 하고, 대표 토큰은 맞는 색 종류여야 한다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tokenize, langOf } = require('../panel/highlight');

const SAMPLES = {
  js: ['export function Toolbar() {', '  const n = 42; // count', '    <button className="btn">Save</button>', "  return `x ${y}` + 'z';"],
  css: ['.btn { color: #fff; padding: 6px 12px; }', '/* note */ @media (max-width: 600px) {', "  font-family: 'Inter', sans-serif;"],
  html: ['<!-- head -->', '<div class="a" id=\'b\'>Hello</div>', '<br/>'],
};

for (const [lang, lines] of Object.entries(SAMPLES)) {
  test(`tokenize(${lang}): 이어 붙이면 원래 줄`, () => {
    for (const line of lines) assert.equal(tokenize(line, lang).map((t) => t.text).join(''), line);
  });
}

const kinds = (line, lang) => tokenize(line, lang).filter((t) => t.cls).map((t) => [t.text, t.cls]);

test('tokenize js: 키워드 k, 문자열 s, 주석 c, 숫자 n, JSX 태그 이름 t', () => {
  assert.deepEqual(kinds('  const n = 42; // count', 'js'), [['const', 'k'], ['42', 'n'], ['// count', 'c']]);
  assert.deepEqual(kinds('<button className="btn">Save</button>', 'js'), [['button', 't'], ['"btn"', 's'], ['button', 't']]);
});

test('tokenize css: 주석 c, @규칙 k, 속성 이름 k, 색·숫자 n, 문자열 s', () => {
  assert.deepEqual(kinds('/* note */ @media (max-width: 600px) {', 'css'), [['/* note */', 'c'], ['@media', 'k'], ['max-width', 'k'], ['600px', 'n']]);
  assert.deepEqual(kinds(".btn { color: #fff; font: 'x'; }", 'css'), [['color', 'k'], ['#fff', 'n'], ['font', 'k'], ["'x'", 's']]);
});

test('tokenize html: 주석 c, 태그 이름 t, 속성 값 s', () => {
  assert.deepEqual(kinds('<!-- head -->', 'html'), [['<!-- head -->', 'c']]);
  assert.deepEqual(kinds('<div class="a">Hi</div>', 'html'), [['div', 't'], ['"a"', 's'], ['div', 't']]);
});

test('tokenize plain: 색칠하지 않는다', () => {
  assert.deepEqual(tokenize('const 42 "x"', 'plain'), [{ text: 'const 42 "x"', cls: null }]);
});

test('langOf: 확장자로 언어를 고른다', () => {
  assert.equal(langOf('/a/App.tsx'), 'js');
  assert.equal(langOf('C:\\a\\x.mjs'), 'js');
  assert.equal(langOf('/a/b.scss'), 'css');
  assert.equal(langOf('/a/x.vue'), 'html');
  assert.equal(langOf('/a/index.HTML'), 'html');
  assert.equal(langOf('/a/README'), 'plain');
  assert.equal(langOf('/a/notes.txt'), 'plain');
});
