// 읽기 화면. 보고 있는 쪽 주변만 처리하고, 멀어진 쪽은 높이만 남기고 비운다.
import { renderBlocks, renderOriginal, renderParts, foldTables } from './render.js';
import { regions } from './columns.js';
import { balance } from './justify.js';
import { holdText, dropPapers } from './page.js';
import { createPager } from './pager.js';

const KEEP = 12; // 화면에 채워 두는 쪽 수
const KEEP_ORIGINAL = 8; // 원본은 캔버스가 메모리를 많이 쓴다
const KEEP_COLUMNS = 5; // 단 맞춤은 두 배쯤 크게 그린다
const AROUND = '1500px 0px';

// book이 있으면 EPUB이고, 한 '쪽'은 한 장이다.
export async function createReader({ root, doc, book, original, view = {}, top, landing = top, stale, drawn }) {
  const count = book ? book.count : doc.pdf.numPages;
  const first = book ? null : (await doc.pdf.getPage(1)).getViewport({ scale: 1 });
  if (stale()) return null; // 그사이 다른 화면을 열었으면 건드리지 않는다.
  const filled = new Map(); // 쪽 번호 → 그림 주소
  const wanted = new Set();
  const sections = [];
  let dead = false, held = false, chain = Promise.resolve(), pumping = false, current = 1, turning = false, going = 0;

  // view.column은 단 맞춤일 때의 단 사이 자리(쪽 폭에 대한 비율)다. 두 단을 이어 놓으면 세 배쯤 길다.
  const height = original ? root.clientWidth * (first.height / first.width) * (view.column ? 3 : 1) : window.innerHeight * 1.2;
  root.replaceChildren();
  for (let n = 1; n <= count; n++) {
    const section = document.createElement('section');
    section.dataset.page = n;
    section.style.minHeight = `${height}px`;
    sections.push(section);
    root.append(section);
  }
  // EPUB의 쪽 넘김은 한 장씩 펴서 단으로 나눈다. PDF는 늘 스크롤이다.
  const pager = book && view.flip === 'page' ? createPager(root) : null;

  // 한 번에 한 쪽씩만 처리한다.
  const run = (job) => (chain = chain.then(job).catch((e) => console.error(e)));

  async function originalNodes(n, urls) {
    const parts = view.column ? await regions(doc.pdf, n, view.column).catch((e) => console.error(e)) : null;
    return parts ? renderParts(doc.pdf, n, parts) : [await renderOriginal(doc.pdf, n, urls, null, view.trim || !!view.column)];
  }

  async function load(n) {
    if (dead || filled.has(n)) return;
    const section = sections[n - 1], urls = [];
    let nodes;
    try {
      nodes = book ? await book.render(n, urls) : original ? await originalNodes(n, urls) : await renderBlocks(doc, n, urls, view);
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
    const above = !pager && before.top < top() && before.bottom < top() + window.innerHeight * 0.5;
    section.replaceChildren(...nodes);
    section.style.minHeight = '';
    foldTables(section);
    if (!original && !pager) balance(section); // 쪽 넘김은 펼 때 맞춘다.
    if (above) window.scrollBy(0, section.getBoundingClientRect().height - before.height);
    filled.set(n, urls);
    trim();
    drawn?.();
  }

  function trim() {
    const far = [...filled.keys()].filter((n) => !wanted.has(n) && n !== current)
      .sort((a, b) => Math.abs(b - current) - Math.abs(a - current));
    for (const n of far) {
      if (filled.size <= (view.column ? KEEP_COLUMNS : original ? KEEP_ORIGINAL : KEEP)) break;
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
  if (!pager) sections.forEach((s) => observer.observe(s));

  // 쪽 넘김: 지금 장을 편 뒤, 넘길 때 기다리지 않게 앞뒤 장을 채워 둔다.
  function open(n, i, f) {
    current = n;
    pager.show(sections[n - 1], i, f);
    drawn?.(); // 정렬을 손보며 글 조각이 바뀌었으면 표시를 다시 칠한다.
    for (const near of [n + 1, n - 1]) if (near >= 1 && near <= count) run(() => load(near));
  }
  // 한 쪽을 넘긴다. 옮겼으면 done을 부른다(장을 채우느라 늦을 수 있다).
  function turn(direction, done) {
    if (turning || going) return; // 옮겨 갈 장을 채우는 동안에는 넘기지 않는다. 읽던 자리를 덮어쓴다.
    if (pager.turn(direction)) return done();
    const n = current + direction;
    if (n < 1 || n > count) return;
    const go = () => {
      open(n, 0, 0);
      if (direction < 0) pager.last();
      done();
    };
    if (filled.has(n)) return go();
    turning = true;
    run(() => load(n)).then(() => {
      turning = false;
      if (!dead) go();
    });
  }
  // 창 크기나 글꼴이 바뀌면 다시 나눈다.
  const repage = () => { pager.layout(); drawn?.(); };
  if (pager) {
    window.addEventListener('resize', repage);
    document.fonts.addEventListener('loadingdone', repage);
  }

  // 화면 맨 위에 걸린 것: 쪽, 그 쪽의 몇째 덩어리, 그 안의 높이 비율.
  function anchor() {
    if (pager) {
      const { i, f } = pager.spot();
      const node = [...sections[current - 1].children].filter((c) => !c.classList.contains('hit'))[i];
      return { page: current, i, f, at: Number(node?.dataset.at || 0), original };
    }
    // 맨 위에서는 위 막대가 첫 줄을 덮고 있어도 문서의 처음을 읽는 자리로 본다.
    const edge = window.scrollY ? top() : 0;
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
    // x는 가로 위치다. 단 맞춤에서 같은 높이의 왼쪽 단과 오른쪽 단을 가린다.
    return { page: lo + 1, i, f, at, original, ...(node.dataset.x && { x: Number(node.dataset.x) }) };
  }

  // 단 맞춤: 그 높이가 있는 영역. 두 단에 다 있으면 같은 쪽 단.
  function part(nodes, pos) {
    const at = pos.at || pos.f;
    if (!at) return nodes[0]; // 쪽의 처음으로 가는 것은 읽는 순서의 첫 영역이다.
    const top = (e) => Number(e.dataset.top || 0);
    const has = (e) => at >= top(e) - 0.01 && at <= top(e) + Number(e.dataset.span || 1) + 0.01;
    const gap = (e) => Math.abs(Number(e.dataset.x || 0.5) - (pos.x ?? 0));
    const saved = pos.original ? nodes[pos.i] : null;
    if (saved && has(saved) && (pos.x == null || gap(saved) < 0.1)) return saved;
    return nodes.filter(has).sort((a, b) => gap(a) - gap(b))[0]
      ?? nodes.reduce((best, e) => (Math.abs(top(e) - at) < Math.abs(top(best) - at) ? e : best));
  }

  // keep: 같은 화면을 다시 만들며 읽던 자리로 돌아올 때. 새로 옮겨 가는 것이 아니다.
  async function goTo(pos, keep) {
    if (pager) {
      const n = Math.min(count, pos?.page ?? 1);
      going++;
      wanted.add(n); // 지금 장에서 먼 장이라도 펴기 전에 비우지 않는다.
      await run(() => load(n));
      wanted.delete(n);
      going--;
      if (!dead) open(n, pos?.i ?? 0, pos?.f ?? 0);
      return;
    }
    if (!keep) landing(); // 옮겨 갈 화면이 어디에서 시작할지 먼저 정한다.
    if (!pos) return window.scrollTo(0, 0);
    current = Math.min(count, pos.page);
    await run(() => load(current));
    if (dead) return;
    const section = sections[current - 1];
    const nodes = [...section.children].filter((c) => !c.classList.contains('hit'));
    let node = nodes[0] ?? section, f = pos.f;
    if (original) { // 원본으로: 쪽 안 높이 비율로. 예전에 저장한 원본 위치는 f만 있다.
      if (nodes.length > 1) node = part(nodes, pos);
      f = pos.original && !pos.at ? pos.f : Math.min(1, Math.max(0, (pos.at - Number(node.dataset.top || 0)) / Number(node.dataset.span || 1)));
    } else if (pos.original === original) node = nodes[pos.i] ?? node;
    else { // 원본 → 리플로우: 그 높이에 있던 덩어리로
      const at = pos.at || pos.f;
      // 단 맞춤 원본에서 왔으면 같은 쪽 단의 덩어리를 고른다.
      const same = pos.x > 0.55 ? (e) => e.dataset.x > 0.55 : pos.x < 0.45 ? (e) => !(e.dataset.x > 0.55) : () => true;
      for (const e of nodes) if (same(e) && Number(e.dataset.at || 0) <= at + 0.02) node = e;
      f = 0;
    }
    // 문서의 처음은 위 막대 아래에서 시작한다. 막대가 본문에 겹치는 화면에서도 첫 줄이 가리지 않게 한다.
    if (current === 1 && f < 0.001 && node === section.firstElementChild) return window.scrollTo(0, 0);
    const r = node.getBoundingClientRect();
    window.scrollBy(0, r.top + r.height * f - top());
  }

  return {
    original,
    anchor,
    pages: pager && {
      turn,
      reveal: pager.reveal,
      visible: pager.visible,
      reached: pager.reached,
      seek: pager.seek,
      // 장 안에서 읽은 비율
      progress: pager.progress,
      atEnd: () => current === count && pager.atLast(),
    },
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
      if (pager) return repage();
      filled.forEach((_, n) => {
        foldTables(sections[n - 1]);
        if (!original) balance(sections[n - 1]);
      });
      drawn?.();
    },
    destroy() {
      dead = true;
      observer.disconnect();
      if (pager) {
        window.removeEventListener('resize', repage);
        document.fonts.removeEventListener('loadingdone', repage);
        pager.destroy();
      }
      filled.forEach((urls) => urls.forEach((u) => URL.revokeObjectURL(u)));
      dropPapers([root]);
      if (held) holdText(false);
      held = false;
      root.replaceChildren();
      return chain;
    },
  };
}
