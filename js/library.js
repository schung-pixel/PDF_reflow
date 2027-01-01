// 서재: 문서 종류(PDF, EPUB), 정렬, 보기, 최근 읽은 문서, 검색, 설정.
import { $, el, icon, dock, longPress, sheet, setSwitch, isOn, toast, fadeIn, day } from './ui.js';
import { app, setApp } from './settings.js';
import * as store from './store.js';
import { android } from './native.js';
import * as covers from './covers.js';
import * as find from './find.js';
import * as fulltext from './fulltext.js';
import * as backup from './backup.js';
import * as drivesheet from './drivesheet.js';
import * as ocr from './ocr/index.js';

let tab = 'home'; // home | search
// 서재는 PDF 칸과 EPUB 칸으로 나뉜다. 칸마다 보던 자리를 기억한다.
const slot = () => (app.libFilter === 'epub' ? 'epub' : 'pdf');
const offsets = { pdf: 0, epub: 0 };
const sortKey = () => (slot() === 'epub' ? 'epubSort' : 'libSort');
const reverseKey = () => (slot() === 'epub' ? 'epubReverse' : 'libReverse');
const viewKey = () => (slot() === 'epub' ? 'epubView' : 'pdfView');
let onScreen = slot(); // 지금 그려 둔 칸. 고른 칸(slot)은 문서를 열면 화면보다 먼저 바뀐다.
// 서재를 떠나기 전에 부른다.
export const keepScroll = () => { if (tab === 'home') offsets[onScreen] = window.scrollY; };
let files = [];
let pictures = new Map(); // id → 저장해 둔 첫 쪽 그림이나 표지
const urls = new Map(); // id → 그 그림의 주소
let act = { open() {}, remove() {}, changed() {}, edit() {}, offer() {}, release() {}, busy: () => false };

export const baseName = (file) => file.name.replace(/\.(pdf|epub)$/i, '').normalize('NFC');
export const bytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

// 아직 한 번도 다 열지 못한 파일에는 종류가 적혀 있지 않아 이름으로 본다.
export const isEpub = (f) => (pictures.get(f.id)?.kind ?? f.kind ?? (/\.epub$/i.test(f.name) ? 'epub' : 'pdf')) === 'epub';
// 바꾼 이름이 있으면 그것을, 없으면 EPUB은 책에 적힌 제목을, PDF는 파일 이름을 보인다.
const bookTitle = (f) => (isEpub(f) && pictures.get(f.id)?.title?.normalize('NFC')) || null;
const nameOf = (f) => f.title || bookTitle(f) || baseName(f);
const authorOf = (f) => pictures.get(f.id)?.author?.normalize('NFC') || '';
// 읽은 만큼(0~100). 아직 읽지 않았으면 null.
function progress(f) {
  if (f.status === 'done') return 100;
  if (!f.pos) return null;
  if (isEpub(f)) return f.pos.percent ?? 0;
  return f.pages ? Math.round((f.pos.page / f.pages) * 100) : null;
}
// new(안 읽음) | reading | done. 끝까지 봤으면(pos.end) 다 읽음이다.
// 파일을 열면 첫 자리가 저장되므로, 끝이 아니면서 첫 쪽이나 0%면 안 읽음으로 본다.
function state(f) {
  if (f.status === 'done') return 'done'; // 손으로 표시한 것. 다시 읽어 옮기면 지워진다.
  if (!f.pos) return 'new';
  if (f.pos.end || (isEpub(f) ? progress(f) >= 99 : f.pages > 1 && f.pos.page >= f.pages)) return 'done';
  return (isEpub(f) ? progress(f) <= 0 : f.pos.page <= 1) ? 'new' : 'reading';
}
// 화면에 보이는 비율. 모든 곳이 state와 같게 말한다: 읽는 중은 1~99%.
const percent = (f) => ({ new: 0, done: 100 })[state(f)] ?? Math.min(99, Math.max(1, progress(f) ?? 1));
const short = (f) => ({ new: '안 읽음', done: '다 읽음' })[state(f)] ?? `${percent(f)}%`;
function detail(f) {
  const s = state(f);
  if (isEpub(f) || !f.pages) return s === 'reading' ? `${percent(f)}% 읽음` : short(f);
  return s === 'reading' ? `${f.pages}쪽 중 ${f.pos.page}쪽` : `${f.pages}쪽, ${short(f)}`;
}

// ── 첫 쪽 그림과 표지 ──
function urlOf(cover) {
  if (!urls.has(cover.id)) urls.set(cover.id, URL.createObjectURL(cover.image));
  return urls.get(cover.id);
}
// 첫 쪽 그림에서 보일 부분을 고른다. window는 보이는 높이가 쪽 높이에서 차지하는 비율.
// 맨 위부터 보이되, 제목이 그 아래에 있거나 걸쳐 잘리면 제목이 보이게 내린다.
function shift(band, window) {
  if (!band || band.bottom <= window) return 0;
  return Math.max(0, Math.min(1 - window, band.top - window * 0.12));
}
function bar(percent) {
  const node = el('span', 'progress');
  node.append(el('span'));
  node.firstChild.style.width = `${percent}%`;
  return node;
}

// shape는 그림 칸의 높이/너비. 없으면 자르지 않고 그림 비율대로 둔다.
function picture(f, shape) {
  const box = el('span', isEpub(f) ? 'pic of-book' : 'pic');
  const cover = pictures.get(f.id);
  if (!cover && !isEpub(f)) return box; // 만드는 중
  if (cover?.image) {
    const img = el('img');
    img.alt = '';
    img.src = urlOf(cover);
    box.append(img);
    // 표지와 가로로 긴 쪽(발표자료)은 자르지 않고 전체를 넣는다.
    if (shape && (isEpub(f) || cover.ratio < 1)) box.classList.add('whole');
    else if (shape) img.style.translate = `0 ${-100 * shift(cover.band, shape / cover.ratio)}%`;
  } else if (isEpub(f)) { // 그림이 없거나 만드는 중인 책은 제목을 적은 표지
    const made = el('span', 'nocover');
    made.append(el('b', null, nameOf(f)), el('small', null, cover?.author ?? ''));
    made.setAttribute('aria-hidden', 'true'); // 이름은 옆의 글이나 단추 이름이 알려준다.
    box.append(made);
  }
  return box;
}

// ── 문서 하나 ──
// 그림이 나중에 만들어지면 그 문서가 보이는 자리를 다시 만든다.
let placed = [];
function place(f, build) {
  const node = build(f);
  placed.push({ id: f.id, f, build, node });
  return node;
}
export function covered(cover) {
  pictures.set(cover.id, cover);
  if (tab === 'search') return showResults(); // 지은이나 책 제목으로도 찾는다.
  for (const p of placed) {
    if (p.id !== cover.id) continue;
    const next = p.build(p.f);
    p.node.replaceWith(next);
    p.node = next;
  }
}

function opener(f, cls) {
  const b = el('button', cls);
  b.type = 'button';
  b.addEventListener('click', () => act.open(f.id));
  longPress(b, () => fileMenu(f));
  return b;
}
const text = (...parts) => {
  const box = el('span', 'text');
  box.append(...parts);
  return box;
};
// 표지 안 아래에 읽은 만큼을 막대로 보인다. 안 읽은 책에는 두지 않는다.
function shelved(f) {
  const box = picture(f, 1.5);
  if (state(f) !== 'new') box.append(bar(percent(f)));
  return box;
}
const BUILD = {
  thumbs: (f) => [picture(f, 31 / 88), text(el('span', 'name', nameOf(f)), el('span', 'meta', detail(f)))],
  compact: (f) => [el('span', 'name', nameOf(f)), el('span', 'meta', short(f))],
  grid: (f) => [picture(f, 1 / 1.414), el('span', 'name', nameOf(f)), el('span', 'meta', detail(f))],
  covers: (f) => [shelved(f)], // EPUB 격자. 제목은 표지에 있다.
};
function entry(f, layout) {
  const b = opener(f, 'entry');
  b.append(...BUILD[layout](f));
  if (layout === 'covers') b.setAttribute('aria-label', `${nameOf(f)}, ${short(f)}`); // 이름이 화면에 없다.
  return b;
}

// 검색 결과
function card(f, title) {
  const b = opener(f, 'card');
  const read = { new: '아직 안 읽음', done: '다 읽음' }[state(f)] ?? `${percent(f)}% 읽음`;
  b.append(text(title, el('span', 'meta', [isEpub(f) ? 'EPUB' : 'PDF', authorOf(f), read].filter(Boolean).join(', '))));
  return b;
}
const item = (node) => {
  const li = el('li');
  li.append(node);
  return li;
};

// 맨 위의 한 줄: 일주일 안에 열어 본 문서를 최근 것부터. 넘치면 옆으로 민다.
// 추가만 한 문서에도 opened가 적혀 있으므로, 읽던 자리(pos)가 있는 것만 열어 본 것으로 친다.
const RECENT = 7 * 24 * 60 * 60 * 1000;
function recent(f) {
  const b = opener(f, 'entry');
  const box = picture(f, 1.4);
  // 칸보다 조금 납작한 쪽(레터 크기 등)은 아래에 빈 띠가 남지 않게 칸을 채운다.
  const ratio = pictures.get(f.id)?.ratio;
  if (ratio >= 1 && ratio < 1.4) box.classList.add('fill');
  b.append(box, bar(percent(f)), el('span', 'name', nameOf(f)), el('span', 'meta', short(f)));
  return b;
}
const rewind = () => { $('recent-row').scrollLeft = 0; };

async function change(file, patch) {
  await act.edit(file.id, patch);
  await render();
}
// 문서 정보: 서재가 아는 것만 적는다.
function showInfo(file) {
  const epub = isEpub(file);
  $('info-title').textContent = `${epub ? '책' : '문서'} 정보`;
  const rows = [
    ['이름', nameOf(file)],
    ['지은이', authorOf(file)],
    ['파일 이름', file.name.normalize('NFC')],
    ['종류', epub ? 'EPUB' : 'PDF'],
    ['크기', bytes(file.size)],
    [epub ? '장 수' : '쪽 수', file.pages ? `${file.pages}${epub ? '장' : '쪽'}` : ''],
    ['읽은 만큼', short(file)],
    ['마지막으로 연 날', file.opened ? new Date(file.opened).toLocaleDateString('ko-KR') : ''],
    ['주석', file.notes?.length ? `${file.notes.length}개` : ''],
    ['책갈피', file.bookmarks?.length ? `${file.bookmarks.length}개` : ''],
  ];
  $('info-rows').replaceChildren(...rows.filter(([, value]) => value).map(([name, value]) => {
    const row = el('div', 'row');
    row.append(el('span', null, name), el('span', 'value', value));
    return row;
  }));
  $('info').showModal();
  stackLong();
}
// 한 줄에 안 들어가는 값은 이름 아래에 왼쪽부터 쓴다. 창이 열려 있어야 줄 수를 알 수 있다.
function stackLong() {
  for (const row of $('info-rows').children) {
    row.classList.remove('long'); // 한 줄 모양에서 다시 잰다.
    const range = document.createRange();
    range.selectNodeContents(row.lastChild);
    row.classList.toggle('long', range.getClientRects().length > 1);
  }
}
window.addEventListener('resize', () => { if ($('info').open) stackLong(); });
function rename(file) {
  $('rename-text').value = nameOf(file);
  $('rename-form').onsubmit = () => {
    const name = $('rename-text').value.trim().normalize('NFC');
    // 원래 이름과 같거나 비었으면 바꾼 이름을 두지 않는다.
    change(file, { title: !name || name === (bookTitle(file) || baseName(file)) ? undefined : name }).catch(console.error);
  };
  $('rename').showModal();
  $('rename-text').select();
}

function fileMenu(file) {
  $('menu-name').textContent = nameOf(file);
  $('menu-info').querySelector('span').textContent = `${isEpub(file) ? '책' : '문서'} 정보`;
  $('menu-done').hidden = state(file) === 'done';
  $('menu-new').hidden = state(file) === 'new';
  const then = (run) => () => { $('menu').close(); run(); };
  $('menu-info').onclick = then(() => showInfo(file));
  $('menu-rename').onclick = then(() => rename(file));
  $('menu-done').onclick = then(() => change(file, { status: 'done' }).catch(console.error));
  // 안 읽음은 읽던 곳도 지운다. 다시 열면 처음부터다.
  $('menu-new').onclick = then(() => change(file, { status: undefined, pos: undefined }).catch(console.error));
  const removeText = $('delete').querySelector('span');
  removeText.textContent = '삭제';
  const kept = [['주석', file.notes?.length], ['책갈피', file.bookmarks?.length]].filter(([, n]) => n).map(([name, n]) => `${name} ${n}개`).join(', ');
  let sure = false;
  $('delete').onclick = async () => {
    if (!sure) {
      sure = true;
      removeText.textContent = kept ? `${kept}도 함께 지워집니다. 삭제` : '서재에서 지웁니다. 삭제';
      return;
    }
    $('menu').close();
    await act.remove(file);
    URL.revokeObjectURL(urls.get(file.id));
    urls.delete(file.id);
    await render();
  };
  $('menu').showModal();
}

// 맨 위에는 기준 이름과 화살표를 보인다. down은 처음 방향의 화살표가 아래인지. ways는 두 방향 단추의 글.
const DATES = ['최신순', '오래된순'];
const SORTS = {
  opened: { name: '연 날짜', down: true, ways: DATES, by: (a, b) => b.opened - a.opened },
  added: { name: '추가 날짜', down: true, ways: DATES, by: (a, b) => b.id - a.id },
  name: { name: '이름', down: false, ways: ['가나다순', '역순'], by: (a, b) => nameOf(a).localeCompare(nameOf(b), 'ko', { numeric: true }) },
};

// 보기 방식마다의 아이콘과 이름. PDF와 EPUB이 따로 골라 둔다.
const VIEWS = { thumbs: ['thumbs', '목록'], compact: ['lines', '간단 목록'], grid: ['grid', '격자'] };

const press = (group, value) => {
  for (const b of $(group).children) b.setAttribute('aria-pressed', String(b.dataset.value === value));
};
function paintSort() {
  const { name, down, ways } = SORTS[app[sortKey()]];
  const back = app[reverseKey()];
  $('sort-name').textContent = `${name} ${down === back ? '↑' : '↓'}`;
  $('sort').setAttribute('aria-label', `정렬: ${name}, ${ways[back ? 1 : 0]}`);
  press('sort-by', app[sortKey()]);
  [...$('sort-way').children].forEach((b, i) => { b.textContent = ways[i]; });
  press('sort-way', back ? 'reverse' : 'forward');
}

export async function render() {
  const [list, saved] = await Promise.all([store.list(), store.covers()]);
  files = list; // 연 순서
  pictures = saved;
  placed = [];
  const searching = tab === 'search';
  $('home-title').textContent = searching ? '서재 검색' : slot() === 'epub' ? 'EPUB' : 'PDF';
  $('empty').hidden = searching || files.length > 0;
  // 설정은 서재가 비어 있어도 열 수 있어야 한다(백업 복원). 보기는 문서가 있을 때만 고른다.
  $('home-top').hidden = searching;
  $('view-open').hidden = !files.length;
  // 지은이를 아직 적지 않은 예전 PDF 그림은 다시 만든다.
  covers.need(files.filter((f) => !pictures.has(f.id) || (!isEpub(f) && pictures.get(f.id).author === undefined)).map((f) => f.id));
  if (searching) {
    $('home-tools').hidden = true;
    return showResults();
  }

  onScreen = slot();
  // 예전에 EPUB에서 고른 심플과 책장은 격자로 연다.
  const chosen = VIEWS[app[viewKey()]] ? app[viewKey()] : 'grid';
  press('view-by', chosen);
  const [drawn, way] = VIEWS[chosen];
  $('view-icon').setAttribute('href', `#i-${drawn}`);
  $('view-open').setAttribute('aria-label', `보기: ${way}`);
  paintSort();
  const shown = files.filter((f) => isEpub(f) === (slot() === 'epub'));
  const layout = slot() === 'epub' && chosen === 'grid' ? 'covers' : chosen; // EPUB 격자는 세 권씩 표지만
  const kind = slot() === 'epub' ? '책' : '문서';
  const lately = shown.filter((f) => f.pos && Date.now() - f.opened < RECENT); // files는 연 순서다.
  $('recent-docs').hidden = !lately.length;
  $('recent-title').textContent = `최근 읽은 ${kind}`;
  $('recent-row').replaceChildren(...lately.map((f) => item(place(f, recent))));
  $('home-tools').hidden = !shown.length;
  $('all-count').textContent = `모든 ${kind} ${shown.length}`;
  const sign = app[reverseKey()] ? -1 : 1;
  const listed = [...shown].sort((a, b) => sign * SORTS[app[sortKey()]].by(a, b));
  $('files').className = `as-${layout}`; // 목차의 .thumbs 같은 이름과 겹치지 않게 한다.
  $('files').replaceChildren(...listed.map((f) => item(place(f, (f) => entry(f, layout)))));
  $('none').hidden = !files.length || shown.length > 0;
  $('none').textContent = `${slot() === 'epub' ? 'EPUB' : 'PDF'} 파일이 없습니다.`;
  $('recent-terms').hidden = true;
}

// ── 검색 ──
const terms = () => {
  try { return JSON.parse(localStorage.getItem('searches')) ?? []; } catch (e) { console.error(e); return []; }
};
const remember = (q) => { if (q) localStorage.setItem('searches', JSON.stringify([q, ...terms().filter((t) => t !== q)].slice(0, 8))); };

function marked(name, q) {
  const node = el('span', 'name');
  const at = name.toLowerCase().indexOf(q);
  if (at < 0) node.textContent = name;
  else node.append(name.slice(0, at), el('mark', null, name.slice(at, at + q.length)), name.slice(at + q.length));
  return node;
}

// 본문 검색. 이름으로 찾은 것 아래에 문서마다 첫 자리를 보인다.
let searching = 0, waiting = 0;
function searchInside(q, named) {
  const mine = ++searching;
  clearTimeout(waiting);
  if (q.replace(/\s/g, '').length < 2) return;
  $('none').hidden = true;
  const stale = () => mine !== searching || tab !== 'search';
  // 글자를 치는 동안에는 시작하지 않는다.
  waiting = setTimeout(async () => {
    if (stale()) return; // 그사이 검색을 닫았다.
    const head = el('li', 'found-head', '본문에서 찾는 중…');
    head.setAttribute('role', 'status');
    $('files').append(head);
    const ids = new Set(named.map((f) => f.id));
    let inside = 0, failed = 0;
    for (const [i, f] of files.entries()) {
      head.textContent = `본문에서 찾는 중… (${i + 1}/${files.length})`;
      try {
        const { pages, labels } = await fulltext.textOf(f.id);
        if (stale()) return;
        const hits = [];
        await find.searchText(pages.length, (n) => pages[n - 1], q, (n, list) => hits.push(...list), () => stale() || hits.length >= 300);
        if (stale()) return;
        if (!hits.length) continue;
        inside++;
        ids.add(f.id);
        $('files').append(item(passage(f, hits, labels)));
        $('lib-count').textContent = `${ids.size}건`;
      } catch (e) {
        console.error(e);
        failed++;
      }
      if (stale()) return;
    }
    head.textContent = failed ? `${failed}개 문서는 본문을 읽지 못했습니다` : '본문에서 찾음';
    if (!inside && !failed) head.remove();
    $('none').hidden = ids.size > 0;
    $('none').textContent = '맞는 문서가 없습니다. 이름, 지은이, 본문에서 찾았습니다.';
  }, 400);
}
// 본문에서 찾은 문서 하나. 누르면 열고 그 말을 찾는다.
function passage(f, hits, labels) {
  const b = el('button', 'card');
  b.type = 'button';
  const [first] = hits;
  const quote = el('span', 'quote');
  quote.append(first.before, el('mark', null, first.hit), first.after);
  // EPUB은 책 안 검색처럼 차례 제목으로 자리를 알린다.
  const where = `${labels?.[first.page - 1] ?? `${first.page}쪽`}${hits.length >= 300 ? ', 300곳 넘게' : hits.length > 1 ? ` 외 ${hits.length - 1}곳` : ''}`;
  b.append(text(el('span', 'name', nameOf(f)), quote, el('span', 'meta', where)));
  b.addEventListener('click', () => {
    const q = $('lib-text').value.trim();
    remember(q);
    act.open(f.id, q);
  });
  longPress(b, () => fileMenu(f));
  return b;
}

function showResults() {
  const q = $('lib-text').value.normalize('NFC').trim().toLowerCase();
  // 보이는 이름, 파일 이름, 책 제목, 지은이 어느 쪽으로도 찾는다.
  const matched = (f) => [nameOf(f), baseName(f), bookTitle(f), authorOf(f)].find((n) => n?.toLowerCase().includes(q));
  const found = q ? files.filter(matched) : [];
  $('recent-docs').hidden = true;
  $('none').hidden = !q || found.length > 0;
  $('none').textContent = '맞는 문서가 없습니다. 본문 검색은 두 글자부터 합니다.';
  placed = [];
  $('files').className = 'cards';
  $('files').replaceChildren(...found.map((f) => {
    // 지은이로 찾았으면 이름은 그대로 보인다.
    const hit = matched(f);
    const b = card(f, marked(hit === authorOf(f) ? nameOf(f) : hit, q));
    b.addEventListener('click', () => remember($('lib-text').value.trim()));
    return item(b);
  }));
  $('lib-count').textContent = q ? `${found.length}건` : '';
  searchInside(q, found);
  const past = terms();
  $('recent-terms').hidden = !past.length;
  $('recent-list').replaceChildren(...past.map((t) => {
    const b = el('button', 'chip', t);
    b.type = 'button';
    b.addEventListener('click', () => {
      $('lib-text').value = t;
      showResults();
    });
    return b;
  }));
}

// ── 아래 막대와 탭 ──
export function show(next = tab) {
  tab = next;
  const searching = tab === 'search';
  $('lib-search').hidden = !searching;
  $('dock').hidden = searching;
  drawDock();
  // 검색에서 나오거나 문서에서 돌아오면 보던 자리로 간다.
  return render().then(() => {
    if (tab !== 'home') return;
    window.scrollTo(0, offsets[slot()]);
    rewind();
  });
}

function drawDock() {
  const kind = (value, name, drawn) => ({ icon: drawn, label: name, current: tab === 'home' && slot() === value, run: () => pick(value) });
  dock({
    cls: 'home',
    lead: { icon: 'search', label: '검색', run: () => go('search') },
    items: [kind('pdf', 'PDF', 'pdf'), kind('epub', 'EPUB', 'book')],
    round: { icon: 'plus', label: '파일 추가', run: () => $('file').click() },
  });
}

async function pick(value) {
  if (value === slot()) return;
  keepScroll();
  setApp({ libFilter: value });
  drawDock();
  // 스위치가 움직이기 시작한 뒤에 목록을 다시 그린다. 같이 시작하면 첫 장면들이 빠진다.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  await render();
  if (tab !== 'home' || slot() !== value) return; // 그사이에 검색을 열었거나 다른 탭을 골랐다.
  window.scrollTo(0, offsets[value]);
  rewind();
  for (const id of ['recent-docs', 'home-tools', 'files', 'none']) fadeIn($(id));
}

function go(next) {
  if (next === tab) return;
  keepScroll();
  window.scrollTo(0, 0);
  // 검색 화면은 뒤로 가기로 닫는다.
  if (next === 'search') history.pushState({ search: true }, '');
  show(next);
  if (next === 'search') $('lib-text').focus();
}

// 뒤로 가기로 검색에서 나왔을 때
export const leaveSearch = () => { if (tab === 'search' && !history.state?.search) show('home'); };

// ── 설정 ──
async function openSettings() {
  const size = files.reduce((n, f) => n + f.size, 0);
  $('storage').textContent = `문서 ${files.length}개${files.length ? `, ${bytes(size)}` : ''}`;
  paintSettings();
  $('lib-settings').showModal();
}

function paintSettings() {
  setSwitch($('left-hand'), app.leftHand);
  document.documentElement.toggleAttribute('data-left', app.leftHand);
  for (const b of $('app-theme').children) b.setAttribute('aria-pressed', String(b.dataset.value === app.theme));
  // 홈 화면 아이콘은 설치형 앱에서만 바꿀 수 있다. 웹 앱은 설치한 뒤에는 바뀌지 않는다.
  if (android?.setIcon) {
    $('app-icon-row').hidden = false;
    const now = android.icon();
    for (const b of $('app-icon').children) b.setAttribute('aria-pressed', String(b.dataset.value === now));
  }
  setSwitch($('backup-files'), app.backupFiles);
  $('backup-files-note').textContent = app.backupFiles ? '다른 폰에서 바로 이어 읽기' : '주석과 읽던 위치만 저장';
  drivesheet.paint();
}

// ── 백업과 복원 ──
function makeBackup() {
  const d = new Date(), two = (n) => String(n).padStart(2, '0');
  const name = `Read_백업_${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.${backup.EXTENSION}`;
  let scanned = false;
  act.offer(name, async (say, stopped) => {
    scanned = await ocr.any();
    return backup.make(app.backupFiles, (n, all) => say(`만드는 중… ${n}/${all}`), stopped);
  }, {
    size: (blob) => bytes(blob.size) + (scanned ? ' · 스캔한 쪽에서 인식한 글자는 담기지 않아, 복원한 뒤에 다시 인식합니다.' : ''),
    used() {
      setApp({ backedUp: Date.now() });
      paintSettings();
    },
  });
}

let chosen = null, replace = false, restoring = false;
function paintRestore() {
  press('restore-mode', replace ? 'replace' : 'merge');
  $('restore-note').textContent = replace ? '이 폰의 주석과 책갈피를 백업 것으로 바꿈' : '양쪽 주석을 합침. 이 폰에서 지운 것은 되살리지 않음';
}

// 창이 열려 있으면 아래 알림이 가려진다. 오류는 창 안에 적는다.
function showRestore(error, fresh) {
  $('restore-go').hidden = !!error;
  $('restore-mode').parentElement.hidden = $('restore-note').hidden = !!error || !!fresh;
  $('restore-cancel').textContent = error ? '닫기' : '취소';
  if (error) $('restore-summary').textContent = error;
  if (!$('restore').open) $('restore').showModal();
}

// run(replace, say, ready)은 백업 파일이나 드라이브에서 되돌리는 일. 드라이브 것은 문서를 나눠 받아 되돌린다.
function askRestore(list, run, cloud, note = '') {
  chosen = { list, run, cloud };
  const s = backup.summary(list);
  replace = false;
  paintRestore();
  const without = !cloud && s.files < s.docs ? (s.files ? `, 문서 파일 ${s.files}개` : ', 문서 파일 없음') : '';
  $('restore-summary').textContent = `${day(s.made)} 백업, 문서 ${s.docs}개, 주석 ${s.notes}개${without}${note && `. ${note}`}`;
  // 서재가 비어 있으면 합칠 것이 없어 묻지 않는다.
  showRestore(null, cloud && !files.length);
}

async function pickBackup(file) {
  try {
    const list = await backup.inspect(file);
    askRestore(list, (how, say, ready) => backup.restore(file, list, how, say, ready));
  } catch (e) {
    console.error(e);
    chosen = null;
    // 브라우저가 내는 오류 문구는 영어라 보이지 않는다.
    showRestore(`${e instanceof DOMException ? '백업 파일을 읽지 못했습니다.' : e.message} 서재는 그대로입니다.`);
  }
}

async function restoreBackup() {
  if (!chosen || restoring) return;
  restoring = true;
  $('restore').dataset.busy = ''; // 쓰는 동안에는 바깥을 누르거나 끌어내려 닫지 못한다.
  $('restore-go').disabled = $('restore-cancel').disabled = true;
  const { run, cloud } = chosen;
  let done;
  try {
    // 열어 둔 문서가 남아 있으면 그 낡은 기록이 되돌린 것을 덮을 수 있어 쓰기 전에 닫는다.
    done = await run(replace, (n, all) => { $('restore-summary').textContent = `복원하는 중… ${n}/${all}`; }, act.release);
  } catch (e) {
    console.error(e);
    const why = e.name === 'QuotaExceededError' ? '저장 공간이 부족합니다.' : e instanceof DOMException ? '' : cloud ? drivesheet.reason(e) : e.message;
    // 드라이브에서는 묶음마다 되돌려, 중간에 멈추면 앞의 묶음은 들어가 있다.
    showRestore(`복원하지 못했습니다. ${why} ${cloud ? '일부만 복원됐을 수 있습니다. 다시 복원하면 이어집니다.' : '서재는 그대로입니다.'}`);
    if (cloud) await render();
    return;
  } finally {
    restoring = false;
    chosen = null;
    delete $('restore').dataset.busy;
    $('restore-go').disabled = $('restore-cancel').disabled = false;
  }
  $('restore').close();
  $('backup').close();
  $('lib-settings').close();
  act.changed();
  paintSettings();
  await show(); // 설정이 되돌아오면 고른 칸도 바뀔 수 있어 아래 막대까지 다시 그린다.
  covers.need(done.ids);
  navigator.storage?.persist?.();
  drivesheet.restored();
  const skipped = done.skipped ? ` 파일이 없는 문서 ${done.skipped}개는 건너뛰었습니다. 그 문서를 추가한 뒤 다시 복원하세요.` : '';
  toast(`복원했습니다. 새 문서 ${done.added}개, 있던 문서 ${done.changed}개.${skipped}`, done.skipped ? 8000 : 4000);
}

export function init(actions) {
  act = actions;
  sheet($('lib-settings'));
  sheet($('sort-sheet'));
  sheet($('restore'));
  drivesheet.init({
    busy: () => restoring || act.busy(),
    restore: (list, run, note) => askRestore(list, run, true, note),
  });
  $('backup-make').addEventListener('click', makeBackup);
  $('backup-files').addEventListener('click', () => {
    setApp({ backupFiles: !isOn($('backup-files')) });
    paintSettings();
  });
  $('backup-open').addEventListener('click', () => $('backup-pick').click());
  $('backup-pick').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = ''; // 같은 파일을 다시 골라도 읽는다.
    if (file) pickBackup(file);
  });
  $('restore-mode').addEventListener('click', (e) => {
    const value = e.target.dataset.value;
    if (!value || restoring) return;
    replace = value === 'replace';
    paintRestore();
  });
  $('restore-cancel').addEventListener('click', () => $('restore').close());
  // 쓰는 중에는 뒤로 가기로 닫지 않는다.
  $('restore').addEventListener('cancel', (e) => { if (restoring) e.preventDefault(); });
  $('restore-go').addEventListener('click', restoreBackup);
  $('settings-open').addEventListener('click', openSettings);
  // 보기 목록은 단추 아래로 펼친다. 고르거나 바깥을 누르면 닫는다.
  const menu = $('view-menu');
  menu.tabIndex = -1;
  $('view-open').addEventListener('click', () => {
    const at = $('home-top').getBoundingClientRect();
    menu.style.top = `${at.bottom + 6}px`;
    menu.style.right = `${document.documentElement.clientWidth - at.right}px`;
    menu.showModal();
    menu.focus(); // 첫 항목에 초점 테두리가 생기지 않게 한다.
  });
  menu.addEventListener('click', (e) => { if (e.target === menu || e.target.closest('button')) menu.close(); });
  // 화면을 돌리거나 뒤의 목록이 밀리면 단추와 어긋나므로 닫는다.
  for (const type of ['resize', 'scroll']) window.addEventListener(type, () => { if (menu.open) menu.close(); }, { passive: true });
  // 보기는 골라 둔 것을 기억한다.
  $('view-by').addEventListener('click', (e) => {
    const value = e.target.closest('button')?.dataset.value;
    if (!value) return;
    setApp({ [viewKey()]: value });
    render();
  });
  // 기준과 방향을 이어서 고를 수 있게 창은 열어 둔다. 기준을 바꾸면 방향은 처음대로다.
  $('sort').addEventListener('click', () => {
    paintSort();
    $('sort-sheet').showModal();
  });
  $('sort-by').addEventListener('click', (e) => {
    const value = e.target.dataset.value;
    if (!value || value === app[sortKey()]) return;
    setApp({ [sortKey()]: value, [reverseKey()]: false });
    render();
  });
  $('sort-way').addEventListener('click', (e) => {
    const value = e.target.dataset.value;
    if (!value) return;
    setApp({ [reverseKey()]: value === 'reverse' });
    render();
  });
  $('left-hand').addEventListener('click', () => {
    setApp({ leftHand: !isOn($('left-hand')) });
    paintSettings();
  });
  $('app-theme').addEventListener('click', (e) => {
    const value = e.target.dataset.value;
    if (!value) return;
    setApp({ theme: value });
    paintSettings();
    act.changed();
  });
  $('app-icon').addEventListener('click', (e) => {
    const value = e.target.closest('button')?.dataset.value;
    if (!value) return;
    android.setIcon(value);
    paintSettings();
  });
  $('lib-text').addEventListener('input', showResults);
  $('lib-search').addEventListener('submit', (e) => {
    e.preventDefault();
    remember($('lib-text').value.trim());
    $('lib-text').blur();
    showResults();
  });
  $('lib-close').addEventListener('click', () => {
    $('lib-text').value = '';
    if (history.state?.search) history.back();
    else show('home');
  });
  // 키보드가 화면을 줄이지 않는 브라우저(iOS)에서도 입력창이 키보드 바로 위에 있게 한다.
  const view = window.visualViewport;
  const lift = () => document.documentElement.style.setProperty('--kb', `${Math.max(0, window.innerHeight - view.height - view.offsetTop)}px`);
  view?.addEventListener('resize', lift);
  view?.addEventListener('scroll', lift);
  sheet($('menu'));
  sheet($('info'));
  sheet($('rename'));
  paintSettings();
}
