// EPUB의 주석 위치: 장 번호와, 그 장의 글자(빈칸 제외) 가운데 몇째부터 몇째까지인지.
// 글꼴이나 크기를 바꿔도 같은 글자를 가리킨다. 표시는 문서를 고치지 않는 CSS 강조 기능으로 한다.
import { letters, compact } from './marks.js';
import { unmark } from './split.js';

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

// 가까운 곳에서 그 글이 시작하는 자리. 없으면 -1.
function nearest(text, want, from) {
  const before = text.lastIndexOf(want, from), after = text.indexOf(want, from);
  return before < 0 || (after >= 0 && after - from < from - before) ? after : before;
}

// 저장한 번호가 가리키는 글이 저장해 둔 글과 다르면 제자리를 다시 찾는다.
// 예전에는 책에 든 숨은 하이픈을 글자로 세기도 해서 번호가 밀린 것이 있다.
function span(section, skip, text, { start, end, text: saved }) {
  const want = compact(saved ?? '');
  const flat = compact(text);
  if (!want) return [start, end];
  // 여러 장에 걸친 주석은 장마다 글의 앞부분이나 뒷부분만 가진다.
  const fits = (piece) => piece === want || (piece.length > 8 && (want.startsWith(piece) || want.endsWith(piece)));
  // 지금 방식의 번호가 맞으면 그대로 쓴다. 예전 번호는 숨은 하이픈만큼 뒤로 밀려 있어 맞지 않는다.
  if (end <= flat.length && fits(flat.slice(start, end))) return [start, end];
  const old = letters(section, skip, true).text;
  const was = compact(old.slice(start, end));
  if (was && fits(was)) return [unmark(old.slice(0, start)).length, unmark(old.slice(0, end)).length];
  const found = nearest(flat, want, start);
  return found < 0 ? [start, end] : [found, found + want.length];
}

function rangeIn(at, [start, end]) {
  if (!at[start] || !at[end - 1]) return null;
  const range = document.createRange();
  range.setStart(...at[start]);
  const [node, offset] = at[end - 1];
  range.setEnd(node, offset + 1);
  return range;
}

// 지금 채워져 있는 장의 [주석, 범위].
function placed(notes, skip) {
  const out = [];
  for (const section of sections()) {
    const mine = notes.filter((n) => n.page === Number(section.dataset.page) && n.start != null);
    if (!mine.length) continue;
    const { text, at } = bookLetters(section, skip);
    for (const note of mine) {
      const range = rangeIn(at, span(section, skip ?? 'button', text, note));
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
