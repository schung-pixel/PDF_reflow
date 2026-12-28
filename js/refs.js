// 리플로우 본문의 [n]을 누르면 보여 줄 참고문헌 항목을 문서 뒤쪽에서 찾는다.
import { unmark } from './split.js';

const TITLE = /^\s*(?:(?:\d+|[IVX]+)[.)]?\s*)?(?:references|bibliography|works cited|literature cited|참고\s*문헌|인용\s*문헌|참고\s*자료)\s*:?\s*$/i;
const BACK = 60; // 뒤에서부터 이만큼의 쪽에서 참고문헌 제목을 찾는다.
const LOOSE = 6; // 제목이 없으면 끝의 이만큼에서 [n]으로 시작하는 문단을 찾는다.
const textOf = (b) => unmark((b.runs ?? []).map((r) => (r.sup || r.sub ? r.text.trim() : r.text)).join('')).replace(/\s+/g, ' ').trim();

// [3, 5–7] → [3, 5, 6, 7]
export function numbers(cite) {
  const out = [];
  for (const part of cite.slice(1, -1).split(',')) {
    const [from, to = from] = part.split(/[–—-]/).map(Number);
    for (let n = from; n <= Math.min(to, from + 20); n++) out.push(n);
  }
  return [...new Set(out)].slice(0, 12);
}

const cache = new WeakMap(); // 문서 → 약속 [{ page, text }]

// 참고문헌 제목 다음부터의 문단. 제목이 없으면 문서 끝부분의 문단.
async function gather(doc) {
  const total = doc.pdf.numPages;
  const tail = [];
  for (let page = total; page >= 1 && total - page < BACK; page--) {
    const raw = await doc.raw(page, false);
    if (raw.scan || raw.failed) continue; // 스캔한 쪽은 여기서 글자 인식을 시작하지 않는다.
    const blocks = (await doc.page(page)).filter((b) => b.type === 'p' || b.type === 'heading').map((b) => ({ page, type: b.type, text: textOf(b) }));
    const at = blocks.findLastIndex((b) => TITLE.test(b.text));
    tail.unshift(...blocks.slice(at + 1));
    if (at >= 0) {
      const end = tail.findIndex((b) => b.type === 'heading'); // 부록 따위
      return end < 0 ? tail : tail.slice(0, end);
    }
  }
  return tail.filter((b) => b.page > total - LOOSE && /^\[\d{1,3}\]/.test(b.text));
}

// n번 항목. 여러 항목이 한 문단에 붙어 있으면 다음 번호 앞에서 자른다.
function entry(blocks, n) {
  const cut = (text) => {
    const next = text.indexOf(`[${n + 1}]`, 1);
    return (next < 0 ? text : text.slice(0, next)).trim();
  };
  const head = new RegExp(`^(?:\\[${n}\\]|${n}[.)]\\s)`);
  const own = blocks.find((b) => head.test(b.text));
  if (own) return { n, page: own.page, text: cut(own.text) };
  const inside = blocks.find((b) => b.text.includes(` [${n}] `));
  return inside ? { n, page: inside.page, text: cut(inside.text.slice(inside.text.indexOf(`[${n}] `))) } : null;
}

export async function find(doc, cite) {
  if (!cache.has(doc)) cache.set(doc, gather(doc).catch((e) => { cache.delete(doc); throw e; }));
  const blocks = await cache.get(doc);
  return numbers(cite).map((n) => entry(blocks, n)).filter(Boolean);
}
