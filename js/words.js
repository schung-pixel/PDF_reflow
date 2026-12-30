// 글자 선택을 낱말(띄어쓰기) 단위로 넓힌다.
// 선택 자체를 프로그램으로 바꾸면 휴대폰의 선택 손잡이가 사라지므로, 선택은 그대로 두고 넓힌 범위를 칠해 보이고 그 범위를 쓴다.
import { $ } from './ui.js';

// 빈칸 없이 이어 쓰는 글자(한자, 가나)는 넓히지 않는다. 넓히면 한 줄이 통째로 잡힌다.
const isWord = (c) => !!c && !/[\s\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/.test(c);
// 넓히다가 새로 딸려 온 괄호 덩어리([3], (word))와 바깥 끝의 문장 부호는 뺀다. 직접 고른 부호는 둔다.
const OPEN = /[([{（【〔《〈「『]/, CLOSE = /[)\]}）】〕》〉」』]/, PUNCT = /[\u2060\u00ad\u200bㆍᆞ‧∙⋅・･•\-.,;:!?…·、。，"'“”‘’«»–—―()[\]{}（）【】〔〕《》〈〉「」『』]/;
const BLOCK = 'address,article,aside,blockquote,button,caption,dd,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,tbody,td,tfoot,th,thead,tr,ul';

const charBox = (node, i) => {
  const r = document.createRange();
  r.setStart(node, i);
  r.setEnd(node, i + 1);
  return r.getBoundingClientRect();
};

// 이웃한 두 글 마디가 한 낱말로 이어지는지
function joined(a, b) {
  if (a.parentElement.closest(BLOCK) !== b.parentElement.closest(BLOCK)) return false;
  if (!a.parentElement.closest('.textLayer')) return true;
  // 원본의 글자층은 조각마다 자리를 따로 잡는다. 같은 줄에서 같은 크기로 붙어 있을 때만 잇는다(작은 각주 번호는 뺀다).
  const x = charBox(a, a.length - 1), y = charBox(b, 0);
  return Math.abs(x.height - y.height) < x.height * 0.2 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > x.height / 2 && Math.abs(y.left - x.right) < x.height * 0.2;
}

// 앞(-1)이나 뒤(1)의 글 마디. 줄바꿈(<br>)을 만나면 없다.
function step(node, way, root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  walker.currentNode = node;
  for (let n; (n = way > 0 ? walker.nextNode() : walker.previousNode());) {
    if (n.nodeName === 'BR') return null;
    if (n.nodeType === Node.TEXT_NODE && n.length) return n;
  }
  return null;
}

// 범위 안에서 빈칸이 아닌 첫 글자(way 1)나 마지막 글자(way -1)의 [마디, 자리]
function edge(range, way, root) {
  let node = way > 0 ? range.startContainer : range.endContainer;
  const offset = way > 0 ? range.startOffset : range.endOffset;
  if (node.nodeType !== Node.TEXT_NODE) {
    let child = node.childNodes[way > 0 ? offset : offset - 1];
    if (!child) {
      while (node !== root && !(way > 0 ? node.nextSibling : node.previousSibling)) node = node.parentNode;
      child = node === root ? null : way > 0 ? node.nextSibling : node.previousSibling;
    }
    if (!child) return null;
    node = child;
    if (way < 0) while (node.lastChild) node = node.lastChild;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  walker.currentNode = node;
  if (node.nodeType !== Node.TEXT_NODE) node = way > 0 ? walker.nextNode() : walker.previousNode();
  for (; node && range.intersectsNode(node); node = way > 0 ? walker.nextNode() : walker.previousNode()) {
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.length;
    for (let i = way > 0 ? from : to - 1; i >= from && i < to; i += way) if (!/\s/.test(node.data[i])) return [node, i];
  }
  return null;
}

// 선택의 양 끝을 낱말 끝까지 넓힌 범위
export function wordRange(range, root = $('content')) {
  const out = range.cloneRange();
  if (!root.contains(range.commonAncestorContainer)) return out;
  for (const way of [-1, 1]) {
    const at = edge(range, -way, root);
    if (!at) continue;
    let [node, i] = at;
    // 고른 끝이 빈칸 없이 쓰는 글자나 괄호면 그대로 둔다.
    if (!isWord(node.data[i]) || OPEN.test(node.data[i]) || CLOSE.test(node.data[i])) continue;
    const added = [];
    for (;;) {
      let other = node, j = i + way;
      if (j < 0 || j >= node.length) {
        other = step(node, way, root);
        if (!other) break;
        j = way > 0 ? 0 : other.length - 1;
        if (!(way > 0 ? joined(node, other) : joined(other, node))) break;
      }
      [node, i] = [other, j];
      if (!isWord(node.data[i])) break;
      if (way > 0 ? out.comparePoint(node, i + 1) <= 0 : out.comparePoint(node, i) >= 0) continue; // 이미 고른 글자
      if ((way > 0 ? OPEN : CLOSE).test(node.data[i])) break;
      added.push([node, i]);
    }
    while (added.length && PUNCT.test(added.at(-1)[0].data[added.at(-1)[1]])) added.pop();
    if (!added.length) continue;
    const [last, k] = added.at(-1);
    if (way > 0) out.setEnd(last, k + 1);
    else out.setStart(last, k);
  }
  return out;
}

// 낱말 단위로 넓힌 선택의 글. 줄바꿈은 화면의 선택이 주는 대로 둔다.
export function wordText(selection) {
  if (!selection.rangeCount || selection.isCollapsed) return selection.toString();
  const range = selection.getRangeAt(0), wide = wordRange(range);
  const before = wide.cloneRange(), after = wide.cloneRange();
  before.setEnd(range.startContainer, range.startOffset);
  after.setStart(range.endContainer, range.endOffset);
  return before.toString() + selection.toString() + after.toString();
}

if (window.Highlight) {
  document.addEventListener('selectionchange', () => {
    const selection = document.getSelection();
    const range = selection.rangeCount && !selection.isCollapsed && selection.getRangeAt(0);
    // 본문 밖까지 고른 것('모두 선택')은 칠하지 않고 원래 선택 색을 둔다.
    const inside = !!range && $('content').contains(range.commonAncestorContainer);
    $('content').toggleAttribute('data-words', inside);
    if (!inside) return void CSS.highlights.delete('word-pick');
    CSS.highlights.set('word-pick', new Highlight(wordRange(range)));
  });
}
