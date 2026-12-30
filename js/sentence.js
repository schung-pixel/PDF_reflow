// 누른 낱말이 든 문장의 범위를 찾는다. 마침표로 끝을 가리되 흔한 약어, 이름 머리글자, 번호에서는 끊지 않는다.
// 남는 잘못은 선택 손잡이로 고친다.
import { $ } from './ui.js';

const BLOCK = 'address,article,aside,blockquote,caption,dd,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,li,main,nav,ol,p,pre,section,table,tbody,td,tfoot,th,thead,tr,ul';
// 늘 약어인 것
const ABBREVIATION = /(^|[^A-Za-z])(al|vs|e\.g|i\.e|cf|dr|mr|mrs|prof|approx|figs|eqs|refs|resp|jr|dept|univ|inc|ltd|u\.s|st)$/i;
// 뒤에 번호가 올 때만 약어인 것 (그 밖에는 문장 끝 낱말일 수 있다). Fig. S1, ref. [12], no. NCT0123
const NUMBERED = /(^|[^A-Za-z])(fig|eq|ref|no|vol|pp|p|sec|ch|tab|ca|ms|sp|spp)$/i;
const NUMBER = /^(\d|\(|\[|[A-Z]{0,4}\d|[IVX]+\b)/;
// 새 문장을 여는 흔한 말
const STARTER = /^(The|This|These|Those|We|In|It|Our|Here|Thus|However|Moreover|Therefore|They|All|Each|Both|Patients|Samples|Cells|Mice|Results|After|When|Then|For|No|A\s|An\s)\b/;
// 뒤의 대문자 한 글자가 머리글자가 아니라 갈래 이름인 말: Group A, vitamin C
const KIND = /\b(group|cohort|arm|hepatitis|vitamin|type|part|phase|class|grade|table|figure|appendix|panel|factor|strain|protocol|study|model|method|condition|site)\s+[A-Z]$/i;
// 마침표 뒤에 붙는 닫는 따옴표, 괄호, 각주 번호
const TAIL = /^(?:[.!?…]|["'”’)\]}」』】〉》]|\[\d[\d,\s–-]*\]|[¹²³⁰⁴-⁹])*/;

const MARKER = /^\s*(\d{1,4}|[\[(]?\d{1,3}[\])]|[\d.]{2,8}|[A-Za-z가-힣][.)]|[•·◦▪○●\-–*])\s*$/;

// 원본 글자층의 조각들을 줄로 묶어, 이웃한 두 조각 사이를 정한다: 붙음(''), 띄어쓰기(' '), 끊김('\n')
// 줄의 글자 크기는 가장 큰 조각으로 본다. 작은 각주 번호가 줄 끝이나 처음에 있어도 제목과 본문을 가를 수 있다.
function gaps(nodes) {
  const lines = [], at = new Map(), out = new Map();
  for (const node of nodes) {
    const box = node.parentElement.getBoundingClientRect(), layer = node.parentElement.closest('.textLayer');
    let line = lines.at(-1);
    const before = at.get(nodes[at.size - 1]);
    const same = line?.layer === layer && Math.min(box.bottom, line.bottom) - Math.max(box.top, line.top) > Math.min(box.height, line.height) * 0.3;
    if (same) {
      // 낱말 사이로 보기에는 너무 벌어졌으면 표의 칸이다. 줄번호나 목록 번호 뒤의 틈은 빼고 본다.
      if ((box.left - before.box.right > box.height * 2.5 || (!node.data.trim() && box.width > box.height * 2.5)) && !MARKER.test(line.lead)) line.cells = true;
      line.lead += node.data;
      line.top = Math.min(line.top, box.top);
      line.bottom = Math.max(line.bottom, box.bottom);
      line.height = Math.max(line.height, box.height);
      line.right = Math.max(line.right, box.right);
    } else lines.push(line = { layer, top: box.top, bottom: box.bottom, height: box.height, right: box.right, cells: false, lead: node.data });
    at.set(node, { box, line });
  }
  // 보통 줄 간격. 줄 간격이 넓은 문서와 글자를 읽은 스캔본에서도 문단을 가를 수 있다.
  // 글자 크기가 비슷한 줄끼리 센다. 작은 글씨의 참고문헌이 많아도 본문의 간격은 그대로다.
  const steps = lines.slice(1).map((l, i) => ({ height: lines[i].height, step: l.layer === lines[i].layer ? l.top - lines[i].top : 0 })).filter((s) => s.step > 0);
  const usualFor = (height) => {
    const near = steps.filter((s) => Math.abs(s.height - height) <= height * 0.15).map((s) => s.step).sort((a, b) => a - b);
    return near[(near.length - 1) >> 1] ?? 0;
  };
  nodes.slice(1).forEach((node, i) => {
    const a = at.get(nodes[i]), b = at.get(node), x = a.line, y = b.line;
    if (x === y) {
      const wide = x.cells && (b.box.left - a.box.right > b.box.height * 2.5 || (!nodes[i].data.trim() && a.box.width > a.box.height * 2.5));
      return out.set(node, wide ? '\n' : b.box.left - a.box.right > a.box.height * 0.2 || b.box.right < a.box.left ? ' ' : '');
    }
    const usual = usualFor(x.height);
    // 다음 줄. 글자 크기가 달라지거나(제목) 줄 사이가 크게 벌어지거나 표의 줄이면 끊는다. 다음 단으로 가는 것은 이어진다.
    const apart = x.layer === y.layer && y.top - x.top > Math.max(usual * 1.35, x.height * 1.5);
    // 글자를 읽은 스캔본은 줄마다 높이가 조금씩 다르다. 조금 다른 것은 짧은 줄(제목)이거나 더 벌어졌을 때만 크기가 바뀐 것으로 본다.
    const ratio = Math.max(x.height, y.height) / Math.min(x.height, y.height);
    const resized = ratio > 1.3 || (ratio > 1.15 && (x.right < y.right - x.height * 3 || y.top - x.top > usual * 1.15));
    out.set(node, x.cells || y.cells || apart || resized ? '\n' : ' ');
  });
  return out;
}

// 그 낱말이 든 덩어리(문단, 원본은 그 쪽의 글자층들)를 한 줄의 글로 펴고, 글자마다 [마디, 자리]를 둔다.
function flow(boxes) {
  const layer = boxes[0].classList.contains('textLayer');
  const nodes = [], breakBefore = new Set();
  let broken = false;
  for (const box of boxes) {
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeName === 'BR') { if (!layer) broken = true; continue; }
      if (n.nodeType !== Node.TEXT_NODE || !n.length) continue;
      if (!layer && n.parentElement.closest(BLOCK) !== box) { broken = true; continue; }
      if (broken) breakBefore.add(n);
      broken = false;
      nodes.push(n);
    }
  }
  const between = layer ? gaps(nodes) : null;
  let text = '';
  const at = [];
  const add = (c, where) => { text += c; at.push(where); };
  nodes.forEach((n, k) => {
    const gap = !k ? '' : breakBefore.has(n) ? '\n' : between?.get(n) ?? '';
    if (gap) add(gap, null);
    for (let i = 0; i < n.length; i++) add(n.data[i], [n, i]);
  });
  return { text, at };
}

// 문장이 끝나는 자리들 (그 자리 앞까지가 한 문장)
export function breaks(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') { out.push(i); continue; }
    if (!'.!?…。！？'.includes(c)) continue;
    let end = i + 1 + TAIL.exec(text.slice(i + 1, i + 40))[0].length;
    const head = text.slice(Math.max(0, i - 12), i);
    // 보통 숫자로 적힌 위첨자 각주: "shown.1,2 The", "하였다.1 다음"
    if (c === '.' && /[A-Za-z가-힣)\]"”’]{2}$/.test(head) && (!ABBREVIATION.test(head) || /(al|inc|ltd)$/i.test(head)) && !NUMBERED.test(head)) end += /^(\d{1,3}\)?([,–-]\d{1,3}\)?)*(?=\s|$))?/.exec(text.slice(end, end + 20))[0].length;
    const rest = text.slice(end, end + 14).trimStart(), next = rest[0] ?? text.slice(end).match(/\S/)?.[0];
    if ('。！？'.includes(c)) { out.push(end); i = end - 1; continue; }
    if (end < text.length && !/\s/.test(text[end])) continue; // 3.5, a.b
    // 소문자로 이어지면 문장 가운데다. p53, mRNA 같은 말과 한글 문장 뒤의 영문은 새 문장일 수 있다.
    if (next && /[a-z]/.test(next) && !/[A-Z0-9]/.test(rest.split(/\s/)[0].slice(1)) && !/[가-힣]/.test(text[i - 1] ?? '')) continue;
    // “가자.” 라고 말했다
    if (/["'”’」』]/.test(text.slice(i + 1, end)) && /^(라[고며는던면]|하[고며]|고\s|며\s|면서)/.test(rest)) continue;
    if (c === '.' && next) {
      // "et al." 뒤에 문장을 여는 말이 오면 거기서 끝난 것이다.
      if (ABBREVIATION.test(head) && !(/(al|inc|ltd)$/i.test(head) && STARTER.test(rest))) continue;
      if (NUMBERED.test(head) && NUMBER.test(rest)) continue;
      // 이름의 머리글자: by J. Smith, Dr. J. Watson, Kim, J. H.
      // 갈래 이름(vitamin C. All)과 단위(5 M. The, 37 °C. The)에서는 끊는다.
      if (/(^|[^A-Za-z0-9°.]|[A-Z]\.)[A-Z]$/.test(head) && !/\d\s*[A-Z]$/.test(head) && !KIND.test(text.slice(Math.max(0, i - 20), i)) && /^[A-Z]([a-z]|\.)/.test(rest) && !STARTER.test(rest)) continue;
      if (/\d$/.test(head) && /\d/.test(next)) continue; // 2026. 12.
      if (/\d{4}\.\s*\d{1,2}\.\s*\d{1,2}$/.test(text.slice(Math.max(0, i - 16), i))) continue; // 2026. 12. 29. 회의
      if (/(^|\n)\s*(\d{1,3}|[가-힣A-Za-z]|[IVX]+)$/.test(text.slice(0, i))) continue; // 목록 번호 "1. ", "가. "
    }
    out.push(end);
    i = end - 1;
  }
  return out;
}

// 범위의 첫 글자가 든 문장. 못 찾으면 null.
export function sentenceRange(range, root = $('content')) {
  let node = range.startContainer, offset = range.startOffset;
  if (node.nodeType !== Node.TEXT_NODE || !root.contains(node)) return null;
  const box = node.parentElement.closest('.textLayer') ?? node.parentElement.closest(BLOCK);
  if (!box || !root.contains(box)) return null;
  // 단 맞춤에서는 한 쪽이 여러 장으로 나뉜다. 단을 넘는 문장을 위해 그 쪽의 글자층을 모두 본다.
  const paper = box.classList.contains('textLayer') && box.closest('.paper');
  const boxes = paper ? [...root.querySelectorAll(`.paper[data-page="${paper.dataset.page}"] .textLayer`)] : [box];
  const { text, at } = flow(boxes);
  const k = at.findIndex((w) => w && w[0] === node && w[1] >= offset);
  if (k < 0) return null;
  const ends = breaks(text);
  let from = ends.filter((e) => e <= k).at(-1) ?? 0, to = ends.find((e) => e > k) ?? text.length;
  while (from < to && (!at[from] || /\s/.test(text[from]))) from++;
  while (to > from && (!at[to - 1] || /\s/.test(text[to - 1]))) to--;
  if (from >= to) return null;
  const out = document.createRange();
  out.setStart(...at[from]);
  out.setEnd(at[to - 1][0], at[to - 1][1] + 1);
  return out;
}
