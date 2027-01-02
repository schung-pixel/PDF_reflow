// 목차 시트: 목차, 쪽 미리보기, 책갈피(PDF) 또는 목차, 책갈피, 주석(EPUB). 탭은 시트 맨 아래.
import { $, el, sheet } from './ui.js';
import { KINDS, notes as allNotes } from './notes.js';
import { ReflowDocument } from './reflow/document.js';
import { unmark } from './split.js';

let ctx; // { open(), jump(page), chapter(chapter, anchor), bookmark(b), add(), remove(b), note(n) }
let tab = 'toc';
let watcher = null, drawing = Promise.resolve();
const outlines = new WeakMap();

const TABS = {
  pdf: [['toc', '목차'], ['pages', '쪽 미리보기'], ['marks', '책갈피']],
  epub: [['toc', '목차'], ['marks', '책갈피'], ['notes', '주석']],
};

function row(label, side, onClick, { depth = 0, current = false } = {}) {
  const li = el('li'), b = el('button');
  b.type = 'button';
  if (current) b.setAttribute('aria-current', 'true');
  b.style.paddingLeft = `${16 + depth * 20}px`;
  b.append(el('span', 'label', label));
  if (side != null) b.append(el('span', 'side', side));
  b.addEventListener('click', onClick);
  li.append(b);
  return li;
}
const list = (cls, items, empty) => {
  if (!items.length) return el('p', 'hint', empty);
  const ul = el('ul', cls);
  ul.append(...items);
  return ul;
};

// PDF 목차: 제목, 쪽, 깊이
async function outline(pdf) {
  if (!outlines.has(pdf)) {
    outlines.set(pdf, (async () => {
      const out = [];
      const walk = async (nodes, depth) => {
        for (const node of nodes) {
          let page = null;
          try {
            const dest = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest;
            if (dest) page = (typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest[0]) + 1;
          } catch (e) { console.error(e); }
          if (page) out.push({ title: node.title, page, depth });
          if (node.items?.length && depth < 3) await walk(node.items, depth + 1);
        }
      };
      await walk((await pdf.getOutline()) ?? [], 0);
      return out;
    })());
  }
  return outlines.get(pdf);
}

// 목차가 없는 PDF는 본문의 제목으로 만든다. 읽던 화면에 영향이 없게 따로 분석한다.
const made = new WeakMap(); // pdf → { items, page, done, paint }
async function headings(pdf, pdfjs, memo, job, stopped) {
  // 전체 쪽을 훑으므로 쪽마다 그림을 비운다. 두지 않으면 그림이 많은 긴 문서에서 앱이 꺼질 수 있다.
  const doc = new ReflowDocument(pdf, pdfjs, { release: true, memo });
  await doc.prepare();
  const found = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    if (stopped()) return false;
    // 스캔한 쪽은 건너뛴다. 여기서 글자 인식을 시작하지 않는다.
    if (!(await doc.raw(n, false)).scan) {
      for (const b of await doc.page(n)) {
        if (b.type !== 'heading') continue;
        const title = unmark(b.runs.map((r) => r.text).join('')).replace(/\s+/g, ' ').trim();
        if (title.length > 1 && !/^[\d\s.,()%/-]+$/.test(title)) found.push({ title, page: n, level: b.level });
      }
    }
    // 위에 더 큰 제목이 없는 항목은 들여쓰지 않는다.
    const above = [];
    job.items = found.map((f) => {
      while (above.length && above.at(-1) >= f.level) above.pop();
      above.push(f.level);
      return { title: f.title, page: f.page, depth: above.length - 1 };
    });
    job.page = n;
    job.paint();
  }
  return true;
}
function generated(current, at) {
  const pdf = current.doc.pdf;
  const box = el('div'), status = el('p', 'hint'), holder = el('div');
  status.setAttribute('role', 'status');
  box.append(status, holder);
  let job = made.get(pdf);
  const fresh = !job;
  if (fresh) made.set(pdf, job = { items: [], page: 0, done: false, paint() {} });
  let shown = -1;
  job.paint = () => {
    status.textContent = !job.done ? `본문의 제목으로 목차를 만드는 중… (${job.page}/${pdf.numPages}쪽)`
      : job.items.length ? '본문의 제목으로 만든 목차입니다.' : '이 PDF에는 목차가 없고, 본문에서 제목도 찾지 못했습니다.';
    if (job.items.length === shown) return;
    shown = job.items.length;
    const here = job.items.findLastIndex((t) => t.page <= at);
    holder.replaceChildren(...(shown ? [list('rows', job.items.map((t, i) => row(t.title, t.page, () => { $('toc').close(); ctx.jump(t.page); }, { depth: t.depth, current: i === here })))] : []));
  };
  job.paint();
  if (fresh) {
    const stopped = () => ctx.open() !== current;
    headings(pdf, ctx.pdfjs, current.doc.memo, job, stopped).then((whole) => {
      if (!whole) return made.delete(pdf);
      job.done = true;
      job.paint();
      ctx.sections(current, job.items.map((t) => ({ title: t.title, at: t.page })));
    }).catch((e) => {
      made.delete(pdf);
      if (stopped()) return;
      console.error(e);
      status.textContent = '목차를 만들지 못했습니다.';
    });
  }
  return box;
}

// 읽는 화면에 장 이름을 보이는 데 쓴다. at은 쪽(PDF)이나 장(EPUB) 번호.
export async function sections(current) {
  if (current.book) return current.book.toc.map((t) => ({ title: t.title, at: t.chapter, anchor: t.anchor }));
  const own = await outline(current.doc.pdf);
  return (own.length ? own : made.get(current.doc.pdf)?.items ?? []).map((t) => ({ title: t.title, at: t.page }));
}

async function contents(current) {
  const at = current.file.pos?.page ?? 1;
  if (current.book) {
    const { toc } = current.book;
    const here = toc.findLastIndex((t) => t.chapter <= at);
    return list('rows', toc.map((t, i) => row(t.title, `${current.book.percent(t.chapter, 0)}%`,
      () => { $('toc').close(); ctx.chapter(t.chapter, t.anchor); }, { depth: t.depth, current: i === here })), '이 책에는 목차가 없습니다.');
  }
  const items = await outline(current.doc.pdf);
  if (!items.length) return generated(current, at);
  const here = items.findLastIndex((t) => t.page <= at);
  return list('rows', items.map((t, i) => row(t.title, t.page, () => { $('toc').close(); ctx.jump(t.page); }, { depth: t.depth, current: i === here })));
}

// 쪽 미리보기: 보이는 쪽만 그리고, 멀어지면 비운다.
function thumbnails(current) {
  const pdf = current.doc.pdf, at = current.file.pos?.page ?? 1;
  const grid = el('div', 'thumbs');
  const wanted = new Set();
  async function draw(b) {
    const canvas = b.querySelector('canvas');
    if (!wanted.has(b) || canvas.width || !b.isConnected) return;
    const page = await pdf.getPage(Number(b.dataset.page));
    const vp = page.getViewport({ scale: 1 });
    const scale = (canvas.clientWidth * Math.min(2, window.devicePixelRatio)) / vp.width;
    const view = page.getViewport({ scale: scale || 0.3 });
    canvas.width = view.width;
    canvas.height = view.height;
    canvas.style.aspectRatio = `${vp.width} / ${vp.height}`;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: view }).promise;
  }
  watcher = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) {
        wanted.add(target);
        drawing = drawing.then(() => draw(target)).catch((e) => console.error(e));
      } else {
        wanted.delete(target);
        const c = target.querySelector('canvas');
        c.width = c.height = 0;
      }
    }
  }, { root: $('toc-body'), rootMargin: '200px 0px' });
  for (let n = 1; n <= pdf.numPages; n++) {
    const b = el('button');
    b.type = 'button';
    b.dataset.page = n;
    if (n === at) b.setAttribute('aria-current', 'true');
    const canvas = el('canvas');
    canvas.width = canvas.height = 0;
    b.append(canvas, el('span', null, `${n}쪽`));
    b.addEventListener('click', () => { $('toc').close(); ctx.jump(n); });
    grid.append(b);
    watcher.observe(b);
  }
  return grid;
}

function bookmarks(current) {
  const where = (b) => (current.book ? `${current.book.label(b.page)} (${b.percent}%)` : `${b.page}쪽`);
  const add = el('button', 'add', '+ 지금 위치에 책갈피');
  add.type = 'button';
  add.addEventListener('click', () => { ctx.add(); render(); });
  const rows = [...(current.file.bookmarks ?? [])].sort((a, b) => a.page - b.page || a.i - b.i || a.f - b.f).map((b) => {
    const li = row(b.text || where(b), b.text ? where(b) : null, () => { $('toc').close(); ctx.bookmark(b); });
    const remove = el('button', 'remove', '✕');
    remove.type = 'button';
    remove.setAttribute('aria-label', '책갈피 삭제');
    remove.addEventListener('click', () => { ctx.remove(b); render(); });
    li.append(remove);
    // 원본 화면에서 남긴 책갈피는 그 쪽의 소제목이나 첫 줄을 찾아 보인다.
    if (!b.text && !current.book) {
      ctx.lead(b.page).then((text) => {
        if (!text) return;
        const button = li.firstChild;
        button.querySelector('.label').textContent = text;
        button.append(el('span', 'side', where(b)));
      }).catch((e) => console.error(e));
    }
    return li;
  });
  const box = el('div');
  box.append(add, list('rows bookmarks', rows, '책갈피가 없습니다.'));
  return box;
}

// 남긴 주석: 고른 글, 메모, 위치
export function noteRow(n, where, onClick) {
  const li = el('li'), b = el('button');
  b.type = 'button';
  const quote = el('span', 'quote');
  const mark = el('mark', null, n.text || n.comment || '(내용 없음)');
  mark.dataset.kind = n.kind;
  if (n.color) mark.dataset.color = n.color;
  quote.append(mark);
  b.append(quote);
  if (n.comment && n.text) b.append(el('span', 'memo', `메모: ${n.comment}`));
  b.append(el('small', null, `${where} ${KINDS[n.kind]}`));
  b.addEventListener('click', onClick);
  li.append(b);
  return li;
}
const highlights = (current) => list('notes', allNotes().map((n) => noteRow(n, current.book.label(n.page), () => { $('toc').close(); ctx.note(n); })),
  '아직 주석이 없습니다. 글자를 길게 눌러 선택해 보세요.');

async function render() {
  const current = ctx.open();
  if (!current?.reader) return;
  watcher?.disconnect();
  watcher = null;
  const tabs = TABS[current.book ? 'epub' : 'pdf'];
  // 버튼은 두고 선택만 바꾼다. 그래야 선택 표시가 다른 자리처럼 미끄러진다.
  const bar = $('toc-tabs'), keys = tabs.map(([key]) => key).join();
  if (bar.dataset.keys !== keys) {
    bar.dataset.keys = keys;
    bar.replaceChildren(...tabs.map(([key, label]) => {
      const b = el('button', null, label);
      b.type = 'button';
      b.dataset.value = key;
      b.addEventListener('click', () => { tab = key; render(); });
      return b;
    }));
  }
  for (const b of bar.children) b.setAttribute('aria-pressed', String(b.dataset.value === tab));
  $('toc-title').textContent = tabs.find(([key]) => key === tab)[1];
  $('toc-where').textContent = tab === 'pages' ? `${current.file.pages}쪽 중 ${current.file.pos?.page ?? 1}쪽` : '';
  const asked = tab;
  const body = tab === 'toc' ? await contents(current) : tab === 'pages' ? thumbnails(current) : tab === 'marks' ? bookmarks(current) : highlights(current);
  if (asked !== tab || ctx.open() !== current) return;
  $('toc-body').replaceChildren(body);
  $('toc-body').scrollTop = 0;
  if ($('toc').open) reveal();
}

// 현재 위치가 보이게 연다.
const reveal = () => {
  const here = $('toc-body').querySelector('[aria-current]');
  if (here) $('toc-body').scrollTop = here.offsetTop - $('toc-body').offsetTop - $('toc-body').clientHeight / 3;
};

export async function show() {
  const current = ctx.open();
  if (!current) return;
  if (!TABS[current.book ? 'epub' : 'pdf'].some(([key]) => key === tab)) tab = 'toc';
  await render();
  if (ctx.open() !== current) return;
  $('toc').showModal();
  reveal();
}
export const close = () => $('toc').close();

export function init(actions) {
  ctx = actions;
  sheet($('toc'));
  $('toc').addEventListener('close', () => {
    watcher?.disconnect();
    watcher = null;
    $('toc-body').replaceChildren();
  });
}
