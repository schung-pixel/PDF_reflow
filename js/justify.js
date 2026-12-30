// 양쪽 정렬에서 한글은 글자 단위로 줄을 바꾼다(css/app.css). 그러면 가운뎃점이 줄 맨 앞에 올 수 있어 앞 글자에 붙인다.
// 그래도 공백이 크게 벌어지는 문단만 손본다. 차례대로:
// 1) 자간을 눈에 띄지 않게 조금 바꿔 줄바꿈을 다시 잡는다. 먼저 좁혀서, 조금 넘치는 단어를 앞줄에 붙인다.
// 2) 그래도 벌어지면, 벌어진 줄 다음에 오는 긴 영어 단어, 인터넷 주소, 종목코드에 나눌 자리를 넣는다. 원래 있는 하이픈에서는 브라우저가 먼저 나눈다.
// 3) 그래도 남으면 가장 덜 벌어지는 자간으로 두고 양쪽 정렬을 지킨다.
import { breakable, CODE, JOIN, SHY, ZWSP } from './split.js';

const TRIES = ['', '-0.012em', '-0.025em', '0.012em', '0.025em', '0.04em'];
const WIDE = 3; // 보통 공백의 몇 배부터 벌어진 것으로 볼지
const SPLITS = 30; // 한 문단에서 손대는 단어 수의 상한
const DOT = /^[·ㆍᆞ‧∙⋅・･•]/, DOTS = /(?<=\S)(?=[·ㆍᆞ‧∙⋅・･•])/g;
const KEPT = 'h1, h2, h3, h4, h5, h6, table, pre, code, .cite, .figref, .caption'; // 단어를 자르지 않는 곳과 글을 그대로 읽는 곳
const changed = new WeakMap(); // 고친 글 조각의 원래 글

const textNodes = (p) => {
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  const out = [];
  for (let node; (node = walker.nextNode());) out.push(node);
  return out;
};

const rectAt = (range, node, from, to) => {
  range.setStart(node, from);
  range.setEnd(node, to);
  return range.getClientRects()[0];
};

// 마지막 줄을 뺀 줄의 공백 가운데 limit보다 넓은 것들과, 가장 넓은 폭
function gaps(p, range, limit) {
  range.selectNodeContents(p);
  const bottom = Math.max(...[...range.getClientRects()].map((r) => r.bottom));
  const wide = [];
  let max = 0;
  for (const node of textNodes(p)) {
    for (let i = node.data.indexOf(' '); i >= 0; i = node.data.indexOf(' ', i + 1)) {
      const r = rectAt(range, node, i, i + 1);
      if (!r || bottom - r.bottom <= r.height / 2) continue;
      max = Math.max(max, r.width);
      if (r.width > limit) wide.push(r);
    }
  }
  return { wide, max };
}

// 벌어진 줄의 다음 줄 첫 덩어리를 나눌 수 있게 만든다. 고친 것이 없으면 false.
function splitAfter(p, range, gap) {
  for (const node of textNodes(p)) {
    for (const m of node.data.matchAll(/[^\s-]+-?/g)) {
      // 종목코드는 앞에 붙은 이름이 벌어진 줄에 남고 괄호부터 넘어가므로, 끝 글자의 위치를 본다.
      const at = CODE.test(m[0]) ? m.index + m[0].length - 1 : m.index;
      const r = rectAt(range, node, at, at + 1);
      if (!r || r.top <= gap.top + gap.height / 2) continue;
      // 하이픈 뒤쪽 조각이 넘어갔어도 덩어리 전체를 본다.
      const from = node.data.lastIndexOf(' ', m.index) + 1;
      const end = node.data.indexOf(' ', m.index);
      const token = node.data.slice(from, end < 0 ? undefined : end);
      const next = breakable(token);
      if (next === token || token.includes(SHY) || token.includes(ZWSP)) return false;
      if (!changed.has(node)) changed.set(node, node.data);
      node.data = node.data.slice(0, from) + next + node.data.slice(from + token.length);
      return true;
    }
  }
  return false;
}

function reset(root) {
  for (const e of root.querySelectorAll('[data-split]')) delete e.dataset.split;
  for (const node of textNodes(root)) {
    if (changed.has(node)) { node.data = changed.get(node); changed.delete(node); }
  }
}

function join(root) {
  let before = ''; // 앞 글 조각. 굵은 글자 뒤처럼 조각 처음에 오는 가운뎃점도 붙인다.
  for (const node of textNodes(root)) {
    const text = node.data, first = DOT.test(text) && /\S$/.test(before);
    before = text;
    if (node.parentElement.closest(KEPT)) continue;
    const next = (first ? JOIN : '') + text.replace(DOTS, JOIN);
    if (next === text) continue;
    changed.set(node, text);
    node.data = next;
    node.parentElement.dataset.split = '';
  }
}

function fit(p, range) {
  // 보통 공백의 폭은 글꼴 크기의 약 0.28배다.
  const limit = parseFloat(getComputedStyle(p).fontSize) * 0.28 * WIDE;
  const measure = (spacing) => {
    p.style.letterSpacing = spacing;
    return gaps(p, range, limit);
  };
  const spaced = () => TRIES.some((spacing) => !measure(spacing).wide.length);
  if (spaced()) return;
  for (let n = 0; n < SPLITS; n++) {
    const { wide } = measure('');
    if (!wide.some((gap) => splitAfter(p, range, gap))) break;
    p.dataset.split = ''; // 넣은 표시가 있는 문단
    if (spaced()) return;
  }
  const best = TRIES.map((spacing) => [measure(spacing).max, spacing]).sort((a, b) => a[0] - b[0])[0];
  p.style.letterSpacing = best[1];
}

export function balance(root) {
  const on = document.documentElement.dataset.align === 'justify';
  const range = document.createRange();
  reset(root);
  if (on) join(root);
  for (const p of root.querySelectorAll('p')) {
    p.style.letterSpacing = '';
    if (on && p.offsetParent && !p.matches('.caption')) fit(p, range);
  }
}
