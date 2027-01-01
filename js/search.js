// 본문 검색: 결과 시트, 그리고 결과를 따라 앞뒤로 옮기는 아래 막대.
import { $, el } from './ui.js';
import * as find from './find.js';
import * as chrome from './chrome.js';

let ctx; // { open(), top(), jump(page), reveal(y), uncover(rect), position(), remember() }
let results = [], index = -1, query = '';
let turn = 0, running = false;
// 찾는 중에 닫으면 남은 쪽의 인식은 그만둔다.
const stop = () => { if (running) { turn++; running = false; } };

// 목록에 보이게 된 결과의 미리보기만 다듬는다(줄이 바뀐 자리의 빈칸).
const shown = new WeakMap(); // 결과 버튼 → 일
let mending = Promise.resolve();
const watcher = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    watcher.unobserve(target);
    const job = shown.get(target);
    mending = mending.then(job).catch((e) => console.error(e));
  }
}, { rootMargin: '200px 0px' });
const write = (text, f) => text.replaceChildren(f.before, el('mark', null, f.hit), f.after);
function tidy(current, button, text, f) {
  if (current.book || find.unbroken(f)) return;
  shown.set(button, async () => {
    if (!button.isConnected || ctx.open() !== current) return;
    await (current.ready ??= current.doc.prepare().catch((e) => { current.ready = null; throw e; }));
    write(text, await find.preview(current.doc, f));
  });
  watcher.observe(button);
}

async function run() {
  const current = ctx.open(), mine = ++turn;
  query = $('find-text').value.trim();
  results = [];
  index = -1;
  $('find-items').replaceChildren();
  $('find-status').textContent = '';
  $('find-count').textContent = '';
  find.clear();
  if (!query || !current) return;
  $('find-text').blur();
  running = true;
  const cancelled = () => mine !== turn || ctx.open() !== current;
  const book = current.book;
  const onFound = (page, found) => {
    for (const f of found) {
      if (results.length >= 300) { results.over = true; break; }
      const n = results.push(f) - 1;
      const li = el('li'), b = el('button');
      b.type = 'button';
      const text = el('span');
      write(text, f);
      b.append(el('small', null, book ? book.label(f.page) : `${f.page}쪽`), text);
      tidy(current, b, text, f);
      b.addEventListener('click', () => go(n));
      li.append(b);
      $('find-items').append(li);
    }
    $('find-count').textContent = `${results.length}건`;
    $('find-status').textContent = `${page} / ${current.file.pages}${book ? '장' : '쪽'} 찾는 중…`;
  };
  const enough = () => cancelled() || results.over;
  try {
    const failed = book ? await find.searchText(book.count, (n) => book.text(n), query, onFound, enough)
      : await find.search(current.doc.pdf, ctx.pdfjs, query, onFound, enough);
    if (mine === turn) {
      $('find-status').textContent = results.over ? '300건 넘게 찾았습니다. 앞의 300건만 보여줍니다.'
        : failed ? `${failed}쪽은 글자를 인식하지 못했습니다` : results.length ? '' : '찾는 말이 없습니다.';
      $('find-count').textContent = `${results.length}건`;
    }
  } catch (e) {
    if (!cancelled()) { console.error(e); $('find-status').textContent = '검색하지 못했습니다.'; }
  }
  if (mine === turn) running = false;
}

// n번째 결과로 옮긴다. 검색을 닫거나 누를 때까지 '이전 위치로'를 둔다.
async function go(n) {
  const current = ctx.open();
  const result = results[n];
  if (!current?.reader || !result) return;
  if (index < 0) ctx.remember(true);
  index = n;
  if ($('find').open) $('find').close();
  chrome.setFace('results', { query, count: results.length, index });
  await ctx.jump(result.page);
  if (ctx.open() !== current || index !== n) return;
  chrome.jumped();
  const rect = await find.show(current.reader.section(result.page), query, result, ctx.top(), ctx.reveal);
  if (ctx.open() !== current || index !== n) return;
  ctx.uncover(rect);
  ctx.position();
}
export const step = (d) => go((index + d + results.length) % results.length);
export const active = () => index >= 0;
export const restore = () => chrome.setFace('results', { query, count: results.length, index });

// 검색을 끝낸다. 결과는 남아 있어 다시 열면 보인다.
export function end() {
  find.clear();
  if (index >= 0) chrome.expireReturn();
  index = -1;
  if (chrome.face() === 'results') chrome.setFace('base');
}

export function reset() {
  stop();
  results = [];
  index = -1;
  query = '';
  find.clear();
  $('find-text').value = '';
  $('find-items').replaceChildren();
  $('find-status').textContent = '';
  $('find-count').textContent = '';
}

const HINT = '검색어를 입력하고 키보드의 검색(Enter)을 누르면 찾습니다.';

export function show(text) {
  end();
  if (text) $('find-text').value = text;
  $('find').showModal();
  if (text) return run();
  if (!query) $('find-status').textContent = HINT;
  $('find-text').select();
}

export function init(actions) {
  ctx = actions;
  $('find-close').addEventListener('click', () => { stop(); $('find').close(); });
  $('find').addEventListener('cancel', stop); // 뒤로 가기, Esc
  $('find-form').addEventListener('submit', (e) => { e.preventDefault(); run(); });
  // 찾은 말을 고치면 다시 눌러야 찾는다는 것을 알린다.
  $('find-text').addEventListener('input', () => { if ($('find-text').value.trim() !== query) $('find-status').textContent = HINT; });
}
