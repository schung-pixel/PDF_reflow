// 문서 전체에서 낱말 찾기.
import { compact, readable, ranges } from './marks.js';
import { named } from './symbols.js';
import { unmark } from './split.js';
import * as ocr from './ocr/index.js';

const cache = new WeakMap(); // pdf → 쪽별 글

// 스캔한 쪽은 글자를 인식해서 찾는다.
async function pageText(pdf, pdfjs, num) {
  if (!cache.has(pdf)) cache.set(pdf, new Map());
  const pages = cache.get(pdf);
  if (!pages.has(num)) {
    const page = await pdf.getPage(num);
    let content = await page.getTextContent();
    if (content.items.reduce((n, i) => n + i.str.trim().length, 0) < 40 && await ocr.isScan(pdf, pdfjs, num)) {
      // 글자 PDF에 섞인 그림 쪽은 인식해 둔 것만 찾는다.
      const read = await ocr.cached(pdf, num) ?? (await ocr.isScanDoc(pdf, pdfjs) ? await ocr.read(pdf, num, 0) : null);
      if (read) content = ocr.asTextContent(read, page, pdfjs.Util);
      else return readable(content.items.map((i) => i.str + (i.hasEOL ? ' ' : '')).join(''));
    }
    content = await named(page, content);
    pages.set(num, readable(content.items.map((i) => i.str + (i.hasEOL ? ' ' : '')).join('')));
  }
  return pages.get(num);
}

// 앞 쪽부터 찾으며 쪽마다 결과를 알린다. cancelled()가 참이면 멈춘다.
export const search = (pdf, pdfjs, query, onPage, cancelled) => searchText(pdf.numPages, (num) => pageText(pdf, pdfjs, num), query, onPage, cancelled);

export async function searchText(count, textOf, query, onPage, cancelled) {
  const want = compact(query);
  let failed = 0;
  for (let num = 1; num <= count && want; num++) {
    let text = '';
    // 한 쪽을 인식하지 못해도 나머지는 계속 찾는다.
    try { text = await textOf(num); } catch (e) { failed++; if (!cancelled() && e.message !== 'cancelled') console.error(e); }
    if (cancelled()) return;
    let flat = '';
    const at = [];
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i]) || !unmark(text[i])) continue; // 책에 든 숨은 하이픈이 낱말을 가르지 않게 한다.
      flat += text[i].toLowerCase()[0];
      at.push(i);
    }
    const found = [];
    for (let i = flat.indexOf(want), nth = 0; i >= 0; i = flat.indexOf(want, i + want.length), nth++) {
      const from = at[i], to = at[i + want.length - 1] + 1;
      // 두 칸을 쓰는 글자(𝑥, 그림 문자)를 반으로 자르지 않는다.
      let start = Math.max(0, from - 20), end = to + 30;
      if (/[\udc00-\udfff]/.test(text.charAt(start))) start--;
      if (/[\ud800-\udbff]/.test(text.charAt(end - 1))) end++;
      found.push({ page: num, nth, before: text.slice(start, from), hit: text.slice(from, to), after: text.slice(to, end) });
    }
    onPage(num, found);
  }
  return failed;
}

// 검색 미리보기: PDF의 글은 줄이 바뀐 자리마다 띄워져 "보 이면"처럼 보인다.
// 화면에 보이는 결과만, 리플로우가 이어 붙인 글에 맞춰 없는 빈칸을 뺀다. 글자는 바꾸지 않는다.
const flat = (text) => {
  let chars = '';
  const gap = []; // 그 글자 앞에 빈칸이 있는가
  let space = false;
  for (const c of text) {
    if (/\s/.test(c)) space = true;
    else {
      chars += c.toLowerCase()[0];
      gap.push(space);
      space = false;
    }
  }
  return { chars, gap };
};
export const unbroken = (result) => !/[가-힣]\s|\s[가-힣]/.test(result.before + result.hit + result.after);
const textOfBlock = (b) => {
  const lists = b.type === 'table' ? (b.rows ?? []).flat() : b.type === 'footnotes' ? b.notes : [b];
  return lists.map((l) => (l.runs ?? []).map((r) => r.text).join('')).join(' ');
};
// flow(리플로우 글)에서 같은 자리를 찾아, 거기서 붙어 있는 글자 사이의 빈칸을 없앤 결과. 못 찾으면 null.
function mend(result, flow) {
  const snippet = result.before + result.hit + result.after;
  const from = flat(result.before).chars.length, hit = flat(result.hit).chars;
  const a = flat(snippet), b = flat(readable(unmark(flow)));
  let best = -1, score = -1;
  for (let i = b.chars.indexOf(hit); i >= 0; i = b.chars.indexOf(hit, i + 1)) {
    let n = 0;
    while (from - n - 1 >= 0 && b.chars[i - n - 1] === a.chars[from - n - 1]) n++;
    let m = 0;
    while (from + m < a.chars.length && b.chars[i + m] === a.chars[from + m]) m++;
    if (n + m > score) { best = i; score = n + m; }
  }
  // 앞뒤가 거의 맞지 않으면 다른 자리다.
  if (best < 0 || score < Math.min(hit.length + 4, a.chars.length)) return null;
  const joined = new Set(); // 빈칸을 뺄 글자 번호
  const look = (k) => { if (a.gap[k] && !b.gap[best + k - from]) joined.add(k); };
  for (let k = from; k > 0 && b.chars[best + k - from - 1] === a.chars[k - 1]; k--) look(k);
  for (let k = from + 1; k < a.chars.length && b.chars[best + k - from] === a.chars[k]; k++) look(k);
  let k = 0;
  // u: flat()처럼 글자 하나를 하나로 센다(𝑥나 그림 문자).
  const cut = (text) => text.replace(/(\s*)(\S)/gu, (all, space, c) => (joined.has(k++) ? c : space + c));
  const before = cut(result.before);
  // 찾은 말 바로 앞의 빈칸은 before 끝에 있다.
  return { before: joined.has(from) ? before.trimEnd() : before, hit: cut(result.hit), after: cut(result.after) };
}
export async function preview(doc, result) {
  // 앞 쪽에서 시작해 이 쪽으로 넘어온 문단은 앞 쪽의 글에 있다.
  for (const num of [result.page, result.page - 1]) {
    if (num < 1) break;
    const found = mend(result, (await doc.page(num)).map(textOfBlock).join(' '));
    if (found) return found;
  }
  return result;
}

export function clear() {
  document.querySelectorAll('.hit').forEach((h) => h.remove());
  globalThis.CSS?.highlights?.delete('find');
  globalThis.CSS?.highlights?.delete('find-current');
}

// 두 글이 끝(또는 처음)에서부터 몇 글자 같은지.
function same(a, b, fromEnd) {
  let n = 0;
  while (n < a.length && n < b.length && (fromEnd ? a.at(-1 - n) === b.at(-1 - n) : a[n] === b[n])) n++;
  return n;
}

// 리플로우는 글 순서가 달라질 수 있어, 앞뒤 글이 가장 비슷한 곳을 고른다.
function closest(section, found, { nth, before, after }) {
  const around = document.createRange();
  let best = null, bestScore = -1;
  found.forEach((range, i) => {
    around.setStart(section, 0);
    around.setEnd(range.startContainer, range.startOffset);
    let score = same(compact(around.toString()), compact(before), true);
    around.setStart(range.endContainer, range.endOffset);
    around.setEnd(section, section.childNodes.length);
    score += same(compact(around.toString()), compact(after), false);
    if (score > bestScore || (score === bestScore && i <= nth)) { best = range; bestScore = score; }
  });
  return best;
}

// 화면의 그 쪽에 찾은 말을 표시하고 그곳이 보이게 한다.
export async function show(section, query, result, top, reveal) {
  clear();
  await Promise.all([...section.querySelectorAll('.paper')].map((p) => p.textReady));
  const found = ranges(section, query);
  if (!found.length) return;
  const target = closest(section, found, result);
  const box = target.getBoundingClientRect();
  window.scrollBy(0, box.top - top - window.innerHeight * 0.25);
  reveal?.(target.getBoundingClientRect().top, target);
  const shown = target.getBoundingClientRect(); // 지금 보는 결과의 자리
  // 리플로우와 EPUB은 글자에 바로 칠한다. 지금 보는 결과는 글자색과 바탕색을 뒤집는다.
  if (!section.querySelector('.textLayer') && globalThis.CSS?.highlights) {
    CSS.highlights.set('find', new Highlight(...found.filter((r) => r !== target)));
    const current = new Highlight(target);
    current.priority = 1;
    CSS.highlights.set('find-current', current);
    return shown;
  }
  const base = section.getBoundingClientRect();
  for (const range of found) {
    for (const r of range.getClientRects()) {
      const hit = document.createElement('div');
      hit.className = range === target ? 'hit current' : 'hit';
      hit.style.cssText = `left:${r.left - base.left}px;top:${r.top - base.top}px;width:${r.width}px;height:${r.height}px`;
      section.append(hit);
    }
  }
  return shown;
}
