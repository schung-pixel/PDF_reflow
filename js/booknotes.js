// EPUB의 주석 위치: 장 번호와, 그 장의 글자(빈칸 제외) 가운데 몇째부터 몇째까지인지.
// 글꼴이나 크기를 바꿔도 같은 글자를 가리킨다. 표시는 문서를 고치지 않는 CSS 강조 기능으로 한다.
import { letters } from './marks.js';

const sections = () => [...document.querySelectorAll('#content section[data-page]')].filter((s) => s.firstChild);
// 표를 접을 때 생기는 버튼의 글은 책의 글이 아니다.
const bookLetters = (section, skip = 'button') => letters(section, skip);

export function selected(range) {
  const out = [];
  for (const section of sections()) {
    if (!range.intersectsNode(section)) continue;
    const { at } = bookLetters(section);
    let start = -1, end = -1;
    for (let i = 0; i < at.length; i++) {
      const [node, offset] = at[i];
      if (range.comparePoint(node, offset) < 0 || range.comparePoint(node, offset + 1) > 0) continue;
      if (start < 0) start = i;
      end = i + 1;
    }
    if (start >= 0) out.push({ page: Number(section.dataset.page), start, end });
  }
  return out;
}

function rangeIn(at, note) {
  if (!at[note.start] || !at[note.end - 1]) return null;
  const range = document.createRange();
  range.setStart(...at[note.start]);
  const [node, offset] = at[note.end - 1];
  range.setEnd(node, offset + 1);
  return range;
}

// 지금 채워져 있는 장의 [주석, 범위].
function placed(notes, skip) {
  const out = [];
  for (const section of sections()) {
    const mine = notes.filter((n) => n.page === Number(section.dataset.page) && n.start != null);
    if (!mine.length) continue;
    const { at } = bookLetters(section, skip);
    for (const note of mine) {
      const range = rangeIn(at, note);
      if (range) out.push([note, range]);
    }
  }
  return out;
}

export function paint(notes, skip) {
  if (!globalThis.CSS?.highlights) return;
  const sets = { highlight: [], 'highlight-green': [], 'highlight-blue': [], 'highlight-pink': [], underline: [], strike: [], memo: [], noted: [] };
  for (const [note, range] of placed(notes, skip)) {
    sets[note.color ? `${note.kind}-${note.color}` : note.kind]?.push(range);
    if (note.comment && note.kind !== 'memo') sets.noted.push(range);
  }
  for (const [name, list] of Object.entries(sets)) {
    if (list.length) CSS.highlights.set(`book-${name}`, new Highlight(...list));
    else CSS.highlights.delete(`book-${name}`);
  }
}

export const rangeOf = (note) => placed([note])[0]?.[1] ?? null;

// 누른 곳에 걸린 주석 가운데 가장 나중 것.
export const at = (notes, x, y, skip) => placed(notes, skip).reverse()
  .find(([, range]) => [...range.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom))?.[0] ?? null;
