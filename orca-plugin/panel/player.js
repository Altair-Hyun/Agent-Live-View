// Agent Live View 패널 재생기(순수): 워커가 보낸 재생 계획 → 장면 목록.
// 시간 값은 VS Code 확장의 playChange와 같다(ms): 시작 350, 작업마다 140, 지울 글자 표시 320, 지운 뒤 120, 글자마다 step.delay.
// 브라우저 <script>로 읽으면 globalThis.AlvPlayer, Node require로 읽으면 module.exports.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AlvPlayer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const lineOf = (text, offset) => {
    let n = 0;
    for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) n++;
    return n;
  };

  /**
   * @param {{ before: string|null, after: string, ops: Array<{at:number, del:string, ins:string, steps:Array<{text:string, delay:number}>}>|null, typing: boolean, large: boolean }} play
   * @returns {Array<{ text: string, caret: number|null, sel: [number, number]|null, delay: number }>}
   */
  function timeline(play, { speed = 1 } = {}) {
    const done = { text: play.after, caret: null, sel: null, delay: 0 };
    if (!play.typing || play.large || !play.ops || !play.ops.length || typeof play.before !== 'string') return [done];
    const frames = [];
    let text = play.before;
    frames.push({ text, caret: play.ops[0].at, sel: null, delay: 350 / speed });
    for (const op of play.ops) {
      frames.push({ text, caret: op.at + op.del.length, sel: null, delay: 140 / speed });
      if (op.del) {
        frames.push({ text, caret: op.at + op.del.length, sel: [op.at, op.at + op.del.length], delay: 320 / speed });
        text = text.slice(0, op.at) + text.slice(op.at + op.del.length);
        frames.push({ text, caret: op.at, sel: null, delay: 120 / speed });
      }
      let at = op.at;
      for (const step of op.steps || []) {
        text = text.slice(0, at) + step.text + text.slice(at);
        at += step.text.length;
        frames.push({ text, caret: at, sel: null, delay: step.delay / speed });
      }
    }
    frames.push(done); // 어떤 경우에도 마지막은 실제 파일과 같은 내용
    return frames;
  }

  /** 끝난 뒤 초록으로 강조할 줄(0부터). 넣은 글자가 있는 줄, 지우기만 했으면 그 자리 줄 */
  function changedLines(after, ops) {
    const lines = new Set();
    for (const op of ops || []) {
      if (op.ins) {
        const s = op.at, e = op.at + op.ins.length;
        const a = lineOf(after, s);
        const b = lineOf(after, Math.max(s, e - (after[e - 1] === '\n' ? 1 : 0)));
        for (let l = a; l <= b; l++) lines.add(l);
      } else {
        lines.add(lineOf(after, op.at));
      }
    }
    return [...lines].sort((x, y) => x - y);
  }

  /** 지금 보는 워크스페이스의 수정만 재생한다. 워크스페이스가 아닌 폴더의 수정(null)은 늘 재생한다 */
  const shouldAnimate = (play, focusedId) => play.workspaceId == null || play.workspaceId === focusedId;

  /** 밀린 재생이 있으면 그만큼 빨리 따라잡는다 */
  const speedFor = (backlog) => 1 + Math.max(0, backlog);

  /** 묶음(Bash 한 번에 여러 파일)은 첫 파일만 화면을 가져온다. 묶음이 아니면 늘 */
  const takesFocus = (play) => !(play.batch && play.batch.index > 0);

  /** 묶음의 첫 파일에만 상태 줄 안내. 훅이 상한에 걸려 일부만 보냈으면(total > count) 그렇다고 알린다 */
  function batchNote(play) {
    const b = play.batch;
    if (!b || b.index !== 0) return null;
    return b.total > b.count
      ? `${play.label} · Bash 한 번에 파일 ${b.total}개 중 ${b.count}개만 보여 줌`
      : `${play.label} · Bash 한 번에 파일 ${b.count}개 → 결과만 보여 줌`;
  }

  return { timeline, changedLines, shouldAnimate, speedFor, lineOf, takesFocus, batchNote };
});
