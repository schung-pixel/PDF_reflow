// 리플로우 본문의 '그림 3', 'Table 2'를 누르면 보여 줄 그림과 표를 설명(캡션)으로 찾는다.
// 문서에 설명이 있는 번호만 누를 수 있게 한다.
import { TITLED } from './reflow/layout.js';
import { unmark } from './split.js';
import { readable } from './marks.js';

const WORD = '(?:(?:그림|도표|표)\\s?|(?:Figure|FIGURE|Fig\\.|FIG\\.|Table|TABLE)\\s?)';
const NUMBER = '(?:\\d{1,3}(?:[-.]\\d{1,3})*|[IVX]{1,5}(?![A-Za-z]))';
// 본문에서 가리키는 말. '발표 2', '표 2개' 같은 것은 뺀다.
export const REF = new RegExp(`((?<![가-힣A-Za-z])${WORD}${NUMBER}(?![개건명장차위배%A-Za-z]))`);
const HEAD = new RegExp(`^\\s*(?:[<〈\\[［【(]\\s*)?(그림|도표|표|Figure|FIGURE|Fig\\.?|FIG\\.?|Table|TABLE)\\s?(${NUMBER})`);

// 'Fig. 3'과 '그림 3'은 같은 것이다.
function keyOf(text) {
  const found = HEAD.exec(text);
  if (!found) return null;
  return `${/^(그림|fig)/i.test(found[1]) ? 'figure' : 'table'} ${found[2].toUpperCase()}`;
}
// "Figure 3 (b) on the next page …", "표 1 (오른쪽)은 …"처럼 괄호 뒤로 문장이 이어지면 본문이다.
// "표 1 (단위: 억원) 이용 현황"은 설명이라, 조사는 괄호에 바로 붙고 거기서 낱말이 끝나야 한다.
const PROSE = /^\s*(?:\(\s*(?:[a-h]|left|right|top|bottom|upper|lower)\s*\)\s*[a-z]|\([^)]{0,12}\)(?:은|는|이|가|을|를|의|에|에서|와|과|도|로|으로)(?=[\s,]|$))/;
export function isCaption(text) {
  const head = HEAD.exec(text);
  return !!head && TITLED.test(text) && !PROSE.test(text.slice(head[0].length));
}
const textOf = (b) => unmark((b.runs ?? []).map((r) => r.text).join('')).replace(/\s+/g, ' ').trim();

// 쪽의 글을 높이가 같고 가까이 붙은 것끼리 한 줄로 묶는다. 두 단의 글은 따로 남는다.
function lines(items) {
  const rows = new Map();
  for (const it of items) {
    if (!it.str?.trim()) continue;
    const y = Math.round(it.transform[5]);
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push(it);
  }
  const out = [];
  for (const [y, row] of rows) {
    row.sort((a, b) => a.transform[4] - b.transform[4]);
    let line = null;
    for (const it of row) {
      const x = it.transform[4], size = it.height || 10;
      if (!line || x - line.right > size * 1.5) out.push(line = { text: '', x, y, h: size });
      else if (x - line.right > size * 0.18) line.text += ' ';
      line.text += it.str;
      line.h = Math.max(line.h, size);
      line.right = x + it.width;
    }
  }
  // 빈칸을 제어 문자로 적은 PDF가 있다.
  for (const line of out) line.text = unmark(readable(line.text)).trim();
  return out;
}

// 글머리표나 번호로 시작하는 줄
const MARK = /^(?:[-–—•·○●◦▪■□◆◇※*▶►❍①-⑳]|ㅇ(?=\s)|\d{1,2}[.)](?=\s)|[가-하][.)](?=\s))/;

// 문장이 줄 끝에서 넘어와 우연히 '그림 5.'로 시작한 본문 줄은 설명이 아니다.
// 바로 윗줄이 단의 끝까지 찼고 문장이 끝나지 않았으면 이어진 줄로 본다.
function carried(line, all) {
  const h = line.h, same = all.filter((p) => Math.abs(p.h - h) < h * 0.15);
  return same.some((p) => {
    if (!(p.y > line.y && p.y - line.y < h * 2.2)) return false;
    // 글머리표 줄에서 이어진 글은 표 안으로 들여 쓴다. 표와 같은 자리에서 시작하면 새 줄이다.
    // 다른 줄은 문단 첫 줄 들여쓰기가 있어 윗줄이 더 안쪽일 수 있다.
    const indent = (line.x - p.x) / h;
    if (!(MARK.test(p.text) ? indent > 0.4 && indent < 3 : indent > -3.5 && indent < 1.5)) return false;
    if (p.right - p.x <= h * 12 || /[.!?。:;)\]”’"'>〉】」』]$/.test(p.text)) return false;
    const edge = Math.max(line.right, ...same.filter((q) => Math.abs(q.x - p.x) < h * 3.5).map((q) => q.right));
    return p.right > edge - h * 6;
  });
}

const cache = new WeakMap(); // 문서 → { found: Map(번호 → 쪽들), watch: 알림들, done }
const breathe = () => new Promise((resolve) => setTimeout(resolve));

// 문서를 한 번 훑어 설명이 있는 번호를 모은다. 새로 찾을 때마다 changed를 부른다.
export function watch(doc, stale, changed) {
  let index = cache.get(doc);
  if (!index) {
    cache.set(doc, index = { found: new Map(), done: false, changed });
    scan(doc, index, stale).catch((e) => {
      cache.delete(doc);
      if (!stale()) console.error(e);
    });
  }
  index.changed = changed;
  changed();
}

async function scan(doc, index, stale) {
  let fresh = false;
  for (let num = 1; num <= doc.pdf.numPages; num++) {
    if (stale()) return cache.delete(doc);
    const page = await doc.pdf.getPage(num);
    const { items } = await page.getTextContent();
    const all = lines(items);
    for (const line of all) {
      if (!isCaption(line.text) || carried(line, all)) continue;
      const key = keyOf(line.text);
      const pages = index.found.get(key) ?? [];
      if (!pages.includes(num)) {
        index.found.set(key, [...pages, num]);
        fresh = true;
      }
    }
    if (fresh && (num < 8 || num % 8 === 0 || num === doc.pdf.numPages)) {
      fresh = false;
      index.changed();
    }
    await breathe();
  }
  index.done = true;
  if (fresh) index.changed();
}

// 화면의 가리키는 말 가운데 설명을 찾은 것만 누를 수 있게 표시한다.
export function mark(doc, root) {
  const found = cache.get(doc)?.found;
  for (const node of root.querySelectorAll('.figref')) node.classList.toggle('on', !!found?.has(keyOf(node.textContent)));
}

// 설명 가까이의 그림이나 표. 설명이 위인 문서도 아래인 문서도 있어 가까운 쪽을 고른다.
function graphicNear(blocks, at, kind) {
  const cap = blocks[at];
  let best = null, near = Infinity;
  for (const step of [-1, 1]) {
    for (let i = at + step, seen = 0; blocks[i] && seen < 2; i += step, seen++) {
      const b = blocks[i];
      if (b.type === 'p' && keyOf(textOf(b))) break; // 다른 설명 너머의 것은 그 설명의 것이다.
      if (b.type !== 'figure' && b.type !== 'table') continue;
      const isTable = b.type === 'table' || b.kind === 'table';
      // 종류가 다르면 뒤로 미루고, 높이 차이가 비슷하면 표는 아래, 그림은 위의 것을 고른다.
      const usual = (kind === 'table') === (step === 1) ? 0 : 8;
      const gap = Math.abs(b.y0 > cap.y ? b.y0 - cap.y : cap.y - b.y1) + usual + (isTable === (kind === 'table') ? 0 : 1000);
      if (gap < near) [best, near] = [b, gap];
      break;
    }
  }
  return best;
}

// { page, caption, block }. block이 없으면 그림을 따로 잘라내지 못한 것이다.
export async function find(doc, ref) {
  const key = keyOf(ref);
  const pages = cache.get(doc)?.found.get(key);
  if (!pages) return null;
  const kind = key.split(' ')[0];
  let fallback = null;
  for (const page of pages) {
    const blocks = await doc.page(page);
    for (let at = 0; at < blocks.length; at++) {
      if (blocks[at].type !== 'p' && blocks[at].type !== 'heading') continue;
      const caption = textOf(blocks[at]);
      if (keyOf(caption) !== key || !isCaption(caption)) continue;
      const block = graphicNear(blocks, at, kind);
      // 종류가 맞는 것이 있으면 바로 고른다. 아니면 뒤쪽 설명에 더 맞는 것이 있는지 본다.
      if (block && (block.type === 'table' || block.kind === 'table') === (kind === 'table')) return { page, caption, block };
      if (!fallback || (block && !fallback.block)) fallback = { page, caption, block };
    }
  }
  // 설명이 그림 안이나 표 안에 들어가 글로 남지 않은 경우
  return fallback ?? { page: pages[0], caption: '', block: null };
}
