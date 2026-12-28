// 읽기 화면. 보고 있는 쪽 주변만 처리하고, 멀어진 쪽은 높이만 남기고 비운다.
import { renderBlocks, renderOriginal, foldTables } from './render.js';
import { balance } from './justify.js';
import { holdText, dropPapers } from './page.js';

const KEEP = 12; // 화면에 채워 두는 쪽 수
const KEEP_ORIGINAL = 8; // 원본은 캔버스가 메모리를 많이 쓴다
const AROUND = '1500px 0px';

// book이 있으면 EPUB이고, 한 '쪽'은 한 장이다.
export async function createReader({ root, doc, book, original, view = {}, top, stale, drawn }) {
  const count = book ? book.count : doc.pdf.numPages;
  const first = book ? null : (await doc.pdf.getPage(1)).getViewport({ scale: 1 });
  if (stale()) return null; // 그사이 다른 화면을 열었으면 건드리지 않는다.
  const filled = new Map(); // 쪽 번호 → 그림 주소
  const wanted = new Set();
  const sections = [];
  let dead = false, held = false, chain = Promise.resolve(), pumping = false, current = 1;

  const height = original ? root.clientWidth * (first.height / first.width) : window.innerHeight * 1.2;
  root.replaceChildren();
  for (let n = 1; n <= count; n++) {
    const section = document.createElement('section');
    section.dataset.page = n;
    section.style.minHeight = `${height}px`;
    sections.push(section);
    root.append(section);
  }

  // 한 번에 한 쪽씩만 처리한다.
  const run = (job) => (chain = chain.then(job).catch((e) => console.error(e)));

  async function load(n) {
    if (dead || filled.has(n)) return;
    const section = sections[n - 1], urls = [];
    let nodes;
    try {
      nodes = book ? await book.render(n, urls) : original ? [await renderOriginal(doc.pdf, n, urls, null, view.trim)] : await renderBlocks(doc, n, urls, view);
    } catch (e) {
      if (dead) return;
      console.error(e);
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = `${n}${book ? '장' : '쪽'}을 처리하지 못했습니다.`;
      nodes = [note];
    }
    if (dead) {
      dropPapers(nodes);
      return urls.forEach((u) => URL.revokeObjectURL(u));
    }
    // 위쪽 쪽이 채워지며 높이가 바뀌어도 읽던 줄은 그 자리에 있게 한다.
    const before = section.getBoundingClientRect();
    const above = before.top < top() && before.bottom < top() + window.innerHeight * 0.5;
    section.replaceChildren(...nodes);
    section.style.minHeight = '';
    foldTables(section);
    if (!original) balance(section);
    if (above) window.scrollBy(0, section.getBoundingClientRect().height - before.height);
    filled.set(n, urls);
    trim();
    drawn?.();
  }

  function trim() {
    const far = [...filled.keys()].filter((n) => !wanted.has(n) && n !== current)
      .sort((a, b) => Math.abs(b - current) - Math.abs(a - current));
    for (const n of far) {
      if (filled.size <= (original ? KEEP_ORIGINAL : KEEP)) break;
      const section = sections[n - 1];
      section.style.minHeight = `${section.offsetHeight}px`;
      section.querySelectorAll('canvas').forEach((c) => { c.width = c.height = 0; });
      dropPapers([section]);
      section.replaceChildren();
      filled.get(n).forEach((u) => URL.revokeObjectURL(u));
      filled.delete(n);
    }
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    for (;;) {
      const next = [...wanted].filter((n) => !filled.has(n)).sort((a, b) => Math.abs(a - current) - Math.abs(b - current))[0];
      if (dead || held || !next) break;
      await run(() => load(next));
    }
    pumping = false;
  }

  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) wanted[e.isIntersecting ? 'add' : 'delete'](Number(e.target.dataset.page));
    pump();
  }, { rootMargin: AROUND });
  sections.forEach((s) => observer.observe(s));

  // 화면 맨 위에 걸린 것: 쪽, 그 쪽의 몇째 덩어리, 그 안의 높이 비율.
  function anchor() {
    const edge = top();
    let lo = 0, hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sections[mid].getBoundingClientRect().bottom > edge + 4) hi = mid;
      else lo = mid + 1;
    }
    const section = sections[lo];
    current = lo + 1;
    const nodes = [...section.children].filter((c) => !c.classList.contains('hit'));
    const i = Math.max(0, nodes.findIndex((e) => e.getBoundingClientRect().bottom > edge + 4));
    const node = nodes[i] ?? section;
    const r = node.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (edge - r.top) / (r.height || 1)));
    // at은 쪽 안의 높이 비율이다. 원본은 여백을 잘랐으면 보이는 부분에서 되돌려 센다.
    const at = original ? Number(node.dataset.top || 0) + f * Number(node.dataset.span || 1) : Number(node.dataset.at || 0);
    return { page: lo + 1, i, f, at, original };
  }

  async function goTo(pos) {
    if (!pos) return window.scrollTo(0, 0);
    current = Math.min(count, pos.page);
    await run(() => load(current));
    if (dead) return;
    const section = sections[current - 1];
    const nodes = [...section.children].filter((c) => !c.classList.contains('hit'));
    let node = nodes[0] ?? section, f = pos.f;
    if (original) { // 원본으로: 쪽 안 높이 비율로. 예전에 저장한 원본 위치는 f만 있다.
      f = pos.original && !pos.at ? pos.f : Math.min(1, Math.max(0, (pos.at - Number(node.dataset.top || 0)) / Number(node.dataset.span || 1)));
    } else if (pos.original === original) node = nodes[pos.i] ?? node;
    else { // 원본 → 리플로우: 그 높이에 있던 덩어리로
      const at = pos.at || pos.f;
      for (const e of nodes) if (Number(e.dataset.at || 0) <= at + 0.02) node = e;
      f = 0;
    }
    const r = node.getBoundingClientRect();
    window.scrollBy(0, r.top + r.height * f - top());
  }

  return {
    original,
    anchor,
    section: (n) => sections[n - 1],
    // 그 쪽을 채우고 맨 위로 옮긴다.
    show: (n) => goTo({ page: n, i: 0, f: 0, at: 0, original }),
    goTo,
    // 곧 다른 화면으로 바꿀 것이면 더 그리지 않는다. 그만두면 이어서 그린다.
    hold(on) {
      if (held === on) return;
      held = on;
      holdText(on);
      if (!on) pump();
    },
    // 채워 둔 한 쪽을 다시 만든다(뒤늦게 글자를 읽었을 때).
    redraw: (n) => {
      if (!filled.has(n)) return;
      filled.get(n).forEach((u) => URL.revokeObjectURL(u));
      filled.delete(n);
      run(() => load(n));
    },
    refold: () => {
      filled.forEach((_, n) => {
        foldTables(sections[n - 1]);
        if (!original) balance(sections[n - 1]);
      });
      drawn?.();
    },
    destroy() {
      dead = true;
      observer.disconnect();
      filled.forEach((urls) => urls.forEach((u) => URL.revokeObjectURL(u)));
      dropPapers([root]);
      if (held) holdText(false);
      held = false;
      root.replaceChildren();
      return chain;
    },
  };
}
