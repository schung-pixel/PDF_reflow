// PDF 리플로우 화면의 주석: 고른 글자를 원본 쪽에서 찾고(저장할 때), 저장한 주석을 리플로우 글에서 다시 찾는다(그릴 때).
import { letters, compact } from './marks.js';
import { probe } from './page.js';

// 리플로우 글이 아닌 것. 원본을 대신 보여 주는 쪽의 글자층은 원본 화면과 같은 방식으로 다룬다.
export const SKIP = 'button, .page-mark, .note, .textLayer';
const AROUND = 40; // 같은 말이 여러 번 나올 때 가려내려고 앞뒤로 보는 글자 수
const ENOUGH = 0.85; // 고른 글자 가운데 이만큼은 찾아야 저장한다
// 예전에 바꾸지 않고 저장한 기호 글자. 지금 화면에는 다른 글자로 보이므로 그 자리는 어떤 글자든 맞는 것으로 본다.
const RAW = /[\ue000-\uf8ff\u{f0000}-\u{10fffd}]/u;

const sections = () => [...document.querySelectorAll('#content section[data-page]')].filter((s) => s.firstChild);

// 선택 범위를 쪽별 글자 자리로.
export function selected(range) {
  const out = [];
  for (const section of sections()) {
    if (!range.intersectsNode(section)) continue;
    const { text, at } = letters(section, SKIP);
    let start = -1, end = -1;
    for (let i = 0; i < at.length; i++) {
      const [node, offset] = at[i];
      if (range.comparePoint(node, offset) < 0 || range.comparePoint(node, offset + 1) > 0) continue;
      if (start < 0) start = i;
      end = i + 1;
    }
    if (start < 0) continue;
    out.push({
      page: Number(section.dataset.page), start, end, key: text.slice(start, end),
      before: text.slice(Math.max(0, start - AROUND), start), after: text.slice(end, end + AROUND),
      // 고른 글이 든 덩어리가 원본 쪽에서 시작하는 높이(0~1)
      y: Number(at[start][0].parentElement.closest('section > *')?.dataset.at ?? 0),
    });
  }
  return out;
}

// 견주기 전에 모양이 다른 같은 글자를 맞추고, 하이픈은 뺀다. from[i]는 원래 몇째 글자였는지.
function plain(text) {
  let out = '';
  const from = [];
  for (let i = 0; i < text.length; i++) {
    for (const c of text[i].normalize('NFKC').toLowerCase()) {
      if (/[\s\u00ad\u200b\u2010\u2011-]/.test(c)) continue;
      out += c;
      from.push(i);
    }
  }
  return { out, from };
}

const places = (hay, needle) => {
  const found = [];
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) found.push(i);
  return found;
};
const sameHead = (a, b) => { let n = 0; while (n < a.length && a[n] === b[n]) n++; return n; };
const sameTail = (a, b) => { let n = 0; while (n < a.length && n < b.length && a.at(-1 - n) === b.at(-1 - n)) n++; return n; };

// hay에서 needle의 조각들이 있는 곳. 리플로우에서 빠지거나 옮긴 글자(각주 번호, 표, 머리말)는 건너뛴다.
// 같은 말이 여러 곳이면 앞뒤 글이 가장 많이 같은 곳, 그것도 같으면 far가 작은 곳을 고른다.
export function match(hay, needle, { before = '', after = '' }, far) {
  // 앞에서부터, 원본에 있는 가장 긴 조각으로 나눈다.
  const pieces = [];
  let covered = 0;
  for (let i = 0; i < needle.length;) {
    let low = 0, high = needle.length - i;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (hay.includes(needle.slice(i, i + mid))) low = mid;
      else high = mid - 1;
    }
    if (low < Math.min(4, needle.length - i) || !low) { i++; continue; }
    pieces.push([i, low]);
    covered += low;
    i += low;
  }
  if (!pieces.length || covered / needle.length < ENOUGH) return null;
  // 가장 긴 조각의 자리를 먼저 정하고, 나머지는 그 앞뒤에서 가장 가까운 곳을 고른다.
  const anchor = pieces.reduce((best, p, i) => (p[1] > pieces[best][1] ? i : best), 0);
  const [start, length] = pieces[anchor];
  const head = (before + needle.slice(0, start)).slice(-AROUND), tail = (needle.slice(start + length) + after).slice(0, AROUND);
  const chunks = [];
  const first = places(hay, needle.slice(start, start + length)).map((at) => ({
    at,
    score: sameTail(head, hay.slice(Math.max(0, at - AROUND), at)) + sameHead(tail, hay.slice(at + length, at + length + AROUND)),
    far: far(at),
  })).sort((a, b) => b.score - a.score || a.far - b.far)[0].at;
  chunks[anchor] = [first, first + length];
  const piece = ([i, n]) => places(hay, needle.slice(i, i + n));
  for (let k = anchor - 1; k >= 0; k--) {
    const found = piece(pieces[k]), n = pieces[k][1];
    const at = found.findLast((p) => p + n <= chunks[k + 1][0]) ?? found[0];
    chunks[k] = [at, at + n];
  }
  for (let k = anchor + 1; k < pieces.length; k++) {
    const found = piece(pieces[k]), n = pieces[k][1];
    const at = found.find((p) => p >= chunks[k - 1][1]) ?? found.at(-1);
    chunks[k] = [at, at + n];
  }
  return chunks;
}

// 고른 글자가 있는 원본 쪽의 범위들. 문단이 다음 쪽으로 이어질 수 있어 뒤쪽과 앞쪽도 본다.
// 돌려준 것을 다 쓴 뒤에는 done()으로 글자층을 치운다.
export async function inOriginal(pdf, sel) {
  const want = plain(sel.key).out;
  const boxes = [];
  const chars = []; // [상자, 노드, 몇째]
  let hay = '';
  const done = () => boxes.forEach((b) => b.remove());
  try {
    for (const num of [sel.page, sel.page + 1, sel.page - 1]) {
      if (num < 1 || num > pdf.numPages) continue;
      const box = await probe(pdf, num);
      boxes.push(box);
      const { text, at } = letters(box.firstChild);
      const { out, from } = plain(text);
      hay += out;
      for (const i of from) chars.push([box, ...at[i]]);
      // 문단이 이어지는 다음 쪽까지는 늘 보고, 거기서 다 찾았으면 앞 쪽은 만들지 않는다.
      if (num > sel.page && hay.includes(want)) break;
    }
    // 리플로우 덩어리의 높이에서 가까운 곳. 다음 쪽은 한 쪽 아래로 친다.
    const far = (i) => {
      const [box, node] = chars[i];
      return Math.abs(node.parentElement.offsetTop / box.viewport.height + Number(box.dataset.page) - sel.page - sel.y);
    };
    const chunks = match(hay, want, { before: plain(sel.before).out, after: plain(sel.after).out }, far);
    if (!chunks) return { parts: [], done };
    const parts = [];
    for (const [a, b] of chunks) {
      // 두 쪽에 걸친 조각은 쪽마다 나눈다.
      for (let i = a, j = a; i < b; i = j) {
        const box = chars[i][0];
        while (j < b && chars[j][0] === box) j++;
        const range = document.createRange();
        range.setStart(chars[i][1], chars[i][2]);
        range.setEnd(chars[j - 1][1], chars[j - 1][2] + 1);
        parts.push({ box, range });
      }
    }
    return { parts, done };
  } catch (e) {
    done();
    throw e;
  }
}

// 저장한 주석이 리플로우 글의 어디인지. 원본 화면에서 만든 것은 같은 말이 한 번만 나올 때만 표시한다.
export function inReflow(notes) {
  const out = [];
  const read = new Map();
  for (const section of sections()) read.set(Number(section.dataset.page), letters(section, SKIP).text);
  for (const note of notes) {
    const saved = note.at?.key ?? note.text ?? '';
    if (!compact(saved)) continue; // 원본 화면에서 놓은 메모는 글이 없어 여기 보이지 않는다.
    const like = new RegExp(`(?=(${saved.split(RAW).map((s) => compact(s).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('.')}))`, 'gu');
    for (const page of note.at ? [note.at.page] : [note.page, note.page - 1]) {
      const text = read.get(page);
      if (text == null) continue;
      const found = [...text.matchAll(like)];
      let hit = found.find((m) => m.index === note.at?.start);
      if (!hit) {
        if (!found.length || (!note.at && found.length > 1)) continue;
        const from = note.at?.start ?? 0;
        hit = found.sort((a, b) => Math.abs(a.index - from) - Math.abs(b.index - from))[0];
      }
      out.push({ kind: note.kind, color: note.color, comment: note.comment, page, start: hit.index, end: hit.index + hit[1].length, of: note });
      break;
    }
  }
  return out;
}
