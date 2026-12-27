// 양쪽 정렬에서 한글 단어는 되도록 자르지 않고, 공백이 크게 벌어지는 문단만 손본다. 차례대로:
// 1) 자간을 눈에 띄지 않게 조금 바꿔 줄바꿈을 다시 잡는다. 먼저 좁혀서, 조금 넘치는 단어를 앞줄에 붙인다.
// 2) 그래도 벌어지면, 벌어진 줄 다음에 오는 단어에만 나눌 자리를 넣는다. 원래 있는 하이픈에서는 브라우저가 먼저 나눈다.
// 3) 그래도 남으면 가장 덜 벌어지는 자간으로 두고 양쪽 정렬을 지킨다.
import { breakable, koreanBreaks, unmark } from './split.js';

const TRIES = ['', '-0.012em', '-0.025em', '0.012em', '0.025em', '0.04em'];
const WIDE = 3; // 보통 공백의 몇 배부터 벌어진 것으로 볼지
const SPLITS = 30; // 한 문단에서 손대는 단어 수의 상한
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
      const r = rectAt(range, node, m.index, m.index + 1);
      if (!r || r.top <= gap.top + gap.height / 2) continue;
      // 하이픈 뒤쪽 조각이 넘어갔어도 덩어리 전체를 본다.
      const from = node.data.lastIndexOf(' ', m.index) + 1;
      const end = node.data.indexOf(' ', m.index);
      const token = node.data.slice(from, end < 0 ? undefined : end);
      const next = breakable(token);
      if (next === token || unmark(token) !== token) return false;
      if (!changed.has(node)) changed.set(node, node.data);
      node.data = node.data.slice(0, from) + next + node.data.slice(from + token.length);
      return true;
    }
  }
  return false;
}

function reset(p) {
  p.style.letterSpacing = '';
  delete p.dataset.split;
  for (const node of textNodes(p)) {
    if (changed.has(node)) { node.data = changed.get(node); changed.delete(node); }
  }
}

// 그 문단의 모든 긴 한글 단어에 나눌 자리를 넣는다.
function openAll(p) {
  for (const node of textNodes(p)) {
    const next = node.data.replace(/\S+/g, koreanBreaks);
    if (next === node.data) continue;
    if (!changed.has(node)) changed.set(node, node.data);
    node.data = next;
    p.dataset.split = '';
  }
}

function fit(p, range, again = true) {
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
  // 넘어간 단어만으로 안 되면 그 문단의 다른 긴 단어도 자를 수 있게 해 본다. 다 맞춰질 때만 쓴다.
  if (again) {
    reset(p);
    openAll(p);
    if (spaced()) return;
    reset(p);
    fit(p, range, false);
    return;
  }
  const best = TRIES.map((spacing) => [measure(spacing).max, spacing]).sort((a, b) => a[0] - b[0])[0];
  p.style.letterSpacing = best[1];
}

export function balance(root) {
  const on = document.documentElement.dataset.align === 'justify';
  const range = document.createRange();
  for (const p of root.querySelectorAll('p')) {
    reset(p);
    if (on && p.offsetParent) fit(p, range);
  }
}
