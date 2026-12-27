// 서재: 이어 읽기, 문서 목록(추가순), 최근(연 순), 검색, 설정.
import { $, el, icon, dock, longPress, sheet, setSwitch, isOn } from './ui.js';
import { app, setApp } from './settings.js';
import * as store from './store.js';

let tab = 'all'; // all | recent | search
let files = [];
let act = { open() {}, remove() {}, changed() {} };

export const baseName = (file) => file.name.replace(/\.(pdf|epub)$/i, '').normalize('NFC');
export const bytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

const kind = (f) => (f.kind === 'epub' ? 'EPUB' : 'PDF');
// 읽은 만큼(0~100). 아직 읽지 않았으면 null.
function progress(f) {
  if (!f.pos) return null;
  if (f.kind === 'epub') return f.pos.percent ?? 0;
  return f.pages ? Math.round((f.pos.page / f.pages) * 100) : null;
}
const meta = (f, percent = progress(f)) => `${kind(f)}, ${percent == null ? '아직 안 읽음' : `${percent}% 읽음`}`;

// title이 있으면 검색 결과다(화살표 없이).
function card(f, title) {
  const li = el('li');
  const b = el('button', 'card');
  b.type = 'button';
  const text = el('span', 'text');
  text.append(title ?? el('span', 'name', baseName(f)), el('span', 'meta', meta(f)));
  b.append(text);
  if (!title) b.append(icon('chevron'));
  b.addEventListener('click', () => act.open(f.id));
  longPress(b, () => fileMenu(f));
  li.append(b);
  return li;
}

// 마지막에 연 문서는 크게 보인다.
let resumed = null;
function resume(f) {
  resumed = f;
  const box = $('continue');
  box.hidden = !f;
  if (!f) return;
  const percent = progress(f) ?? 0;
  const bar = el('span', 'progress');
  bar.append(el('span'));
  bar.firstChild.style.width = `${percent}%`;
  const where = f.kind !== 'epub' && f.pos && f.pages ? `PDF, ${f.pages}쪽 중 ${f.pos.page}쪽` : meta(f);
  box.replaceChildren(el('span', 'meta', '이어 읽기'), el('span', 'name', baseName(f)), bar, el('span', 'meta', where));
  box.onclick = () => act.open(f.id);
}

function fileMenu(file) {
  $('menu-name').textContent = baseName(file);
  $('delete').textContent = '삭제';
  const kept = [['주석', file.notes?.length], ['책갈피', file.bookmarks?.length]].filter(([, n]) => n).map(([name, n]) => `${name} ${n}개`).join(', ');
  let sure = !kept;
  $('delete').onclick = async () => {
    if (!sure) {
      sure = true;
      $('delete').textContent = `${kept}도 함께 지워집니다. 삭제`;
      return;
    }
    $('menu').close();
    await act.remove(file);
    await render();
  };
  $('menu').showModal();
}

export async function render() {
  files = await store.list(); // 연 순서
  const searching = tab === 'search';
  $('home-title').textContent = { all: '서재', recent: '최근', search: '서재 검색' }[tab];
  $('empty').hidden = searching || files.length > 0;
  if (searching) return showResults();
  const last = files.find((f) => f.pos);
  resume(tab === 'all' ? last : null);
  const rows = tab === 'recent' ? files : files.filter((f) => f !== last).sort((a, b) => b.id - a.id); // 최근에 넣은 것부터
  $('files').replaceChildren(...rows.map((f) => card(f)));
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

function showResults() {
  const q = $('lib-text').value.normalize('NFC').trim().toLowerCase();
  const found = q ? files.filter((f) => baseName(f).toLowerCase().includes(q)) : [];
  $('continue').hidden = true;
  $('files').replaceChildren(...found.map((f) => {
    const li = card(f, marked(baseName(f), q));
    li.querySelector('button').addEventListener('click', () => remember($('lib-text').value.trim()));
    return li;
  }));
  $('lib-count').textContent = q ? `${found.length}건` : '';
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
  const item = (name, label, t) => ({ icon: name, label, current: tab === t, run: () => go(t) });
  dock({
    items: [item('books', '서재', 'all'), item('clock', '최근', 'recent'), item('search', '검색', 'search'), { icon: 'sliders', label: '설정', run: openSettings }],
    round: { icon: 'plus', label: '파일 추가', run: () => $('file').click() },
  });
  return render();
}

function go(next) {
  if (next === tab) return;
  window.scrollTo(0, 0);
  // 검색 화면은 뒤로 가기로 닫는다.
  if (next === 'search') history.pushState({ search: true }, '');
  show(next);
  if (next === 'search') $('lib-text').focus();
}

// 뒤로 가기로 검색에서 나왔을 때
export const leaveSearch = () => { if (tab === 'search' && !history.state?.search) show('all'); };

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
}

export function init(actions) {
  act = actions;
  sheet($('lib-settings'));
  longPress($('continue'), () => resumed && fileMenu(resumed));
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
    else show('all');
  });
  $('menu-cancel').addEventListener('click', () => $('menu').close());
  // 키보드가 화면을 줄이지 않는 브라우저(iOS)에서도 입력창이 키보드 바로 위에 있게 한다.
  const view = window.visualViewport;
  const lift = () => document.documentElement.style.setProperty('--kb', `${Math.max(0, window.innerHeight - view.height - view.offsetTop)}px`);
  view?.addEventListener('resize', lift);
  view?.addEventListener('scroll', lift);
  sheet($('menu'));
  paintSettings();
}
