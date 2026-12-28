// 문서 전체에서 낱말 찾기.
import { compact, readable, ranges } from './marks.js';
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
    try { text = await textOf(num); } catch (e) { failed++; if (!cancelled()) console.error(e); }
    if (cancelled()) return;
    let flat = '';
    const at = [];
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) continue;
      flat += text[i].toLowerCase()[0];
      at.push(i);
    }
    const found = [];
    for (let i = flat.indexOf(want), nth = 0; i >= 0; i = flat.indexOf(want, i + want.length), nth++) {
      const from = at[i], to = at[i + want.length - 1] + 1;
      found.push({ page: num, nth, before: text.slice(Math.max(0, from - 20), from), hit: text.slice(from, to), after: text.slice(to, to + 30) });
    }
    onPage(num, found);
  }
  return failed;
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
export async function show(section, query, result, top) {
  clear();
  await Promise.all([...section.querySelectorAll('.paper')].map((p) => p.textReady));
  const found = ranges(section, query);
  if (!found.length) return;
  const target = closest(section, found, result);
  const box = target.getBoundingClientRect();
  window.scrollBy(0, box.top - top - window.innerHeight * 0.25);
  // 리플로우와 EPUB은 글자에 바로 칠한다. 지금 보는 결과는 글자색과 바탕색을 뒤집는다.
  if (!section.querySelector('.textLayer') && globalThis.CSS?.highlights) {
    CSS.highlights.set('find', new Highlight(...found.filter((r) => r !== target)));
    const current = new Highlight(target);
    current.priority = 1;
    CSS.highlights.set('find-current', current);
    return;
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
}
