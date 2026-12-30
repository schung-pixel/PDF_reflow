// 본문을 길게 누르면 낱말 대신 그 문장을 고른다. 그 뒤 손잡이로 줄이거나 늘리면 낱말 단위다(words.js).
import { sentenceRange } from './sentence.js';
import { $ } from './ui.js';
import { android } from './native.js';

let word = null; // 길게 눌러 잡힌 낱말. 문장으로 넓히기 전까지 둔다.
export const holding = () => !!word;

const inside = (x, y) => {
  const selection = document.getSelection();
  if (!selection.rangeCount || selection.isCollapsed) return false;
  return [...selection.getRangeAt(0).getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
};

export function initPress() {
  let pointer = '', point = null, pressed = 0, down = 0, again = false;
  document.addEventListener('pointerdown', (e) => {
    pointer = e.pointerType;
    down = performance.now();
    again = inside(e.clientX, e.clientY);
    pressed = 0; // 새로 누르면 앞의 길게 누름은 끝난 것이다.
  }, true);
  // 길게 누르면 contextmenu가 먼저 오고 낱말이 선택된다. 마우스의 오른쪽 누르기는 뺀다.
  $('content').addEventListener('contextmenu', (e) => {
    // 고른 글을 다시 누른 것은 넓히지 않는다. 짧게 누를 때도 contextmenu가 온다(손잡이를 되살리는 누름 포함).
    if (pointer === 'mouse' || again || performance.now() - down < 300 || e.target.closest('a, button, input, textarea, [data-go]')) return;
    point = [e.clientX, e.clientY];
    pressed = performance.now();
  });
  document.addEventListener('selectionchange', () => {
    // 낱말 선택은 contextmenu보다 늦게 온다. 확대한 화면이나 느린 기기에서는 1초를 넘기도 한다.
    if (!pressed || performance.now() - pressed > 2500) return;
    const selection = document.getSelection();
    if (!selection.rangeCount || selection.isCollapsed) return;
    pressed = 0;
    word = selection.getRangeAt(0).cloneRange();
    // 앱에서는 손가락을 뗀 뒤에 넓힌다. 누른 채 끌면 그 선택을 그대로 둔다.
    if (android?.lift) android.lift();
    else setTimeout(grow);
  });
  window.pdfLifted = () => setTimeout(grow, 60);

  function grow() {
    if (!word) return;
    const chosen = word, selection = document.getSelection();
    word = null;
    // 넓히지 않고 끝나도 팝업이 지금 선택을 읽게 한다.
    document.dispatchEvent(new Event('selectionchange'));
    if (!chosen || !selection.rangeCount) return;
    const now = selection.getRangeAt(0);
    if (now.compareBoundaryPoints(Range.START_TO_START, chosen) || now.compareBoundaryPoints(Range.END_TO_END, chosen)) return;
    const sentence = sentenceRange(chosen);
    if (!sentence) return;
    selection.setBaseAndExtent(sentence.startContainer, sentence.startOffset, sentence.endContainer, sentence.endOffset);
    // 프로그램이 선택을 바꾸면 휴대폰의 손잡이가 사라진다. 누른 자리를 한 번 더 눌러 주면 돌아온다.
    if (!android?.tap) return;
    const view = window.visualViewport;
    const scale = (view?.scale ?? 1) * devicePixelRatio;
    setTimeout(() => android.tap((point[0] - (view?.offsetLeft ?? 0)) * scale, (point[1] - (view?.offsetTop ?? 0)) * scale), 80);
  }
}
