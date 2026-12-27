// 화면: 파일 목록, 읽기, 보기 설정.
import { unmark } from './split.js';
import { android, onIncoming, exportFile } from './native.js';
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { ReflowDocument } from './reflow/document.js';
import { createReader } from './reader.js';
import * as store from './store.js';
import * as notes from './notes.js';
import * as find from './find.js';
import * as ocr from './ocr/index.js';
import { makeEpub } from './epub/write.js';
import { openBook } from './epub/read.js';
import { initAwake, poke } from './awake.js';
import { viewOf, setView, paintTheme, onSystemTheme } from './settings.js';
import { $, el, toast, sheet } from './ui.js';
import * as chrome from './chrome.js';
import * as library from './library.js';
import { baseName } from './library.js';

const asset = (p) => new URL(`../vendor/pdfjs/${p}`, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = asset('pdf.worker.min.mjs');

let open = null; // { file, doc 또는 book, reader }
let turn = 0; // 가장 마지막에 시킨 일만 화면에 반영한다.
let shows = 0;
let moving = false; // 화면을 갈아 끼우는 동안에는 위치를 저장하지 않는다.

const top = () => $('bar').offsetHeight;
const reading = () => !$('content').hidden;
const status = (text) => toast(text, 0);

function screen(on) {
  $('home').hidden = on;
  for (const id of ['bar', 'content']) $(id).hidden = !on;
  if (on) $('lib-search').hidden = true;
  chrome.reading(on);
}

// ── 열기 ──
async function closeFile() {
  const old = open;
  open = null;
  notes.useFile(null, () => {});
  $('find-text').value = '';
  $('find-items').replaceChildren();
  $('find-status').textContent = '';
  if (!old) return;
  $('export').close(); // 만들던 것은 이 파일과 함께 그만둔다.
  if (old.doc) ocr.cancel(old.doc.pdf);
  await old.reader?.destroy();
  await old.doc?.pdf.loadingTask.destroy();
}

async function openFile(id) {
  const mine = ++turn;
  status('여는 중…');
  try {
    if (open?.file.id !== id) {
      await closeFile();
      const [file, blob] = [await store.get(id), await store.data(id)];
      // 이름이 아니라 내용으로 가린다. EPUB은 ZIP이라 'PK'로 시작한다.
      if (new Uint8Array(await blob.slice(0, 2).arrayBuffer()).join() === '80,75') {
        const book = await openBook(blob);
        if (mine !== turn) return 'superseded';
        file.kind = 'epub';
        file.pages = book.count;
        open = { file, book };
        notes.useFile(file, saveNotes);
      } else {
        const pdf = await pdfjs.getDocument({
          data: new Uint8Array(await blob.arrayBuffer()), cMapUrl: asset('cmaps/'), cMapPacked: true,
          standardFontDataUrl: asset('standard_fonts/'), wasmUrl: asset('wasm/'), iccUrl: asset('iccs/'),
          isEvalSupported: false, fontExtraProperties: true,
        }).promise;
        const doc = new ReflowDocument(pdf, pdfjs);
        if (mine !== turn) {
          await pdf.loadingTask.destroy();
          return 'superseded';
        }
        file.pages = pdf.numPages;
        file.fingerprint = pdf.fingerprints[0];
        open = { file, doc };
        notes.useFile(file, saveNotes);
      }
    }
    open.file.opened = Date.now();
    await store.save(open.file);
    status('');
    if (!history.state?.reading) history.pushState({ reading: true }, '');
    await showReader(open.file.pos, open.file.pos?.original ?? true);
    return 'ok';
  } catch (e) {
    if (mine !== turn) return 'superseded';
    fail(e);
    return 'failed';
  }
}

async function showReader(pos, original) {
  const current = open, mine = ++shows;
  const stale = () => mine !== shows || open !== current;
  screen(true);
  $('title').textContent = baseName(current.file);
  const book = current.book;
  if (book) original = false;
  const mode = (o) => (book ? 'epub' : o ? 'pdf' : 'reflow');
  chrome.set({ mode: mode(current.reader ? current.reader.original : original), ready: false });
  // 리플로우는 문서 분석이 필요하다. 원본은 분석 없이 바로 보여준다.
  if (!original && !book) {
    if (!current.prepared) toast('리플로우를 준비하는 중…', 0);
    try {
      await (current.ready ??= current.doc.prepare());
      current.prepared = true;
      toast('');
    } catch (e) {
      current.ready = null;
      if (stale()) return;
      // 원본은 볼 수 있으므로 파일을 닫지 않는다.
      console.error(e);
      if (!current.reader) await showReader(pos, true);
      chrome.set({ mode: 'pdf', ready: true });
      toast('이 문서는 리플로우할 수 없습니다.');
      return;
    }
    if (stale()) return;
  }
  // 준비하는 동안 움직였을 수 있어 여기서 잰다. 아직 자리를 못 잡은 화면은 재지 않는다.
  pos ??= moving ? current.file.pos : current.reader?.anchor();
  const old = current.reader;
  current.reader = null;
  moving = true;
  chrome.set({ mode: mode(original), bookmarked: false });
  $('content').classList.toggle('pages', original);
  for (const row of document.querySelectorAll('.reflow-only')) row.hidden = original;
  applySettings();
  // 화면은 바로 비워진다. 글자 인식처럼 오래 걸리는 일이 끝나길 기다리지 않는다.
  old?.destroy();
  await document.fonts.ready;
  if (stale()) return;
  const reader = await createReader({ root: $('content'), doc: current.doc, book, original, top, stale, drawn: original ? null : notes.repaint });
  if (!reader) return;
  current.reader = reader;
  // 글자를 인식하는 동안에도 원본으로 돌아갈 수 있게 버튼을 먼저 켠다.
  chrome.set({ ready: true });
  chrome.jumped();
  await reader.goTo(pos);
  if (stale()) return;
  moving = false;
  showPageNumber();
  poke();
}

async function addFile(blob, name, stored) {
  let added;
  try {
    added = await store.add(blob, name);
  } catch (e) {
    return fail(e.name === 'QuotaExceededError' ? new Error('저장 공간이 부족합니다.') : e);
  }
  await stored?.();
  navigator.storage?.persist?.();
  const result = await openFile(added.id);
  // 열지 못한 새 파일은 남기지 않는다.
  if (added.fresh && result === 'failed') await store.remove(added.id).then(() => library.render());
}

function fail(e) {
  console.error(e);
  closeFile();
  screen(false);
  applySettings();
  poke();
  library.show();
  toast(e.name === 'PasswordException' ? '암호가 걸린 PDF는 열 수 없습니다.' : e.name === 'DrmError' ? e.message : `열 수 없습니다: ${e.message}`);
}

// ── 읽던 위치 ──
let timer = 0;
function showPageNumber() {
  if (!open?.reader || !reading()) return;
  const pos = open.reader.anchor();
  if (open.book) {
    const r = open.reader.section(pos.page).getBoundingClientRect();
    pos.percent = open.book.percent(pos.page, Math.min(1, Math.max(0, (top() - r.top) / Math.max(1, r.height - window.innerHeight + top()))));
  }
  open.file.pos = pos;
  paintPosition();
  clearTimeout(timer);
  timer = setTimeout(savePosition, 400);
}
const pageLabel = (n) => (open.book ? `${n}%` : `${open.reader?.original ? '' : '원본 '}${n}쪽`);
function paintPosition() {
  const pos = open.file.pos, book = open.book;
  const value = book ? pos.percent : pos.page, max = book ? 100 : open.file.pages;
  chrome.setPosition({ value, min: book ? 0 : 1, max, from: pageLabel(value), to: book ? '100%' : `${max}쪽` });
  chrome.set({ bookmarked: marksHere().length > 0 });
}
const savePosition = () => { if (open) store.save(open.file).catch(console.error); };
const saveNotes = (id, mutate) => store.editNotes(id, mutate).catch((e) => { console.error(e); toast('주석을 저장하지 못했습니다.'); });

window.addEventListener('scroll', () => { if (!moving) showPageNumber(); }, { passive: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) savePosition(); });

function showList() {
  notes.useFile(open?.file ?? null, saveNotes);
  savePosition();
  screen(false);
  applySettings();
  window.scrollTo(0, 0);
  library.show();
  poke();
}
$('back').addEventListener('click', () => history.back());
window.addEventListener('popstate', () => {
  if (history.state?.reading && open) showReader(open.file.pos, open.file.pos?.original ?? true).catch(fail);
  else if (reading()) showList();
  else library.leaveSearch();
});

async function toggleMode() {
  if (!open?.reader || open.book) return;
  const original = !open.reader.original;
  await showReader(undefined, original).catch(fail);
  if (open?.reader?.original === original) toast(original ? '원본으로 보는 중' : '리플로우로 보는 중', 1500);
}

// 폰을 돌리면 접을 표가 달라진다. 주소창이 숨겨질 때도 resize가 오므로 폭이 바뀔 때만 한다.
let width = window.innerWidth;
window.addEventListener('resize', () => {
  if (window.innerWidth === width) return;
  width = window.innerWidth;
  find.clear();
  if (!open?.reader || !reading()) return;
  const pos = open.file.pos;
  open.reader.refold();
  open.reader.goTo(pos);
});

// 시스템 메뉴나 단축키로 복사할 때도 줄바꿈 표시는 뺀다.
document.addEventListener('copy', (e) => {
  const text = window.getSelection().toString();
  if (unmark(text) === text) return;
  e.clipboardData.setData('text/plain', unmark(text));
  e.preventDefault();
});

// ── 보기 설정 ──
const root = document.documentElement;
const kindOf = () => (open?.book ? 'epub' : 'reflow');
const view = () => viewOf(kindOf(), open?.file);
const LINES = { tight: 1.5, normal: 1.75, wide: 2 };

// 지금 화면의 색과 읽는 본문의 모양을 맞춘다. PDF 원본과 서재는 앱 테마를 따른다.
function applySettings() {
  const v = view();
  const readingBody = reading() && !$('content').classList.contains('pages');
  paintTheme(readingBody ? v : null);
  root.style.setProperty('--size', `${v.size}px`);
  root.style.setProperty('--line-height', v.line);
  Object.assign(root.dataset, { align: v.align, font: v.font, weight: v.weight });
  const line = Object.keys(LINES).find((k) => LINES[k] === v.line);
  const shown = { line, align: v.align, font: v.font, weight: v.weight, theme: v.theme };
  for (const [key, value] of Object.entries(shown)) {
    for (const b of document.querySelectorAll(`[data-key="${key}"] button`)) b.setAttribute('aria-pressed', String(b.dataset.value === value));
  }
  // 양쪽 정렬에서는 긴 영어 단어를 하이픈으로 나눈다. 브라우저의 영어 사전은 lang=en일 때만 쓰인다.
  for (const node of [$('content'), $('zoom')]) node.lang = v.align === 'justify' ? 'en' : 'ko';
  $('size').textContent = v.size;
  $('smaller').disabled = v.size <= 14;
  $('larger').disabled = v.size >= 24;
}

// 설정을 바꿔도 읽던 곳이 그대로 보이게 한다.
async function change(key, value) {
  const pos = open?.reader?.anchor();
  if (key !== 'theme') find.clear();
  setView(kindOf(), open?.file, { [key]: key === 'line' ? LINES[value] : value });
  if (open?.file.view) savePosition();
  applySettings();
  if (key === 'theme' || !pos) return; // 색만 바뀌면 위치를 옮기지 않는다.
  void $('content').offsetHeight;
  await document.fonts.ready;
  open?.reader?.refold();
  await open?.reader?.goTo(pos);
}

applySettings();
onSystemTheme(applySettings);
$('smaller').addEventListener('click', () => change('size', Math.max(14, view().size - 1)));
$('larger').addEventListener('click', () => change('size', Math.min(24, view().size + 1)));
for (const group of document.querySelectorAll('[data-key]')) {
  group.addEventListener('click', (e) => {
    const value = e.target.dataset.value;
    if (value) change(group.dataset.key, value);
  });
}
for (const id of ['settings', 'more', 'goto', 'note', 'export']) sheet($(id));
$('zoom-close').addEventListener('click', () => $('zoom').close());
$('zoom-color').addEventListener('click', () => $('zoom-color').setAttribute('aria-pressed', String($('zoom').classList.toggle('true-color'))));

// ── 메뉴: 쪽 이동, 차례, 검색, 주석 ──
const jump = async (page) => {
  chrome.jumped();
  await open?.reader?.show(Math.min(Math.max(1, page), open.file.pages));
  showPageNumber();
};
// 옮기기 전 자리를 기억해 '이전 위치로'를 잠시 보인다.
function remember(keep) {
  const current = open;
  if (!current?.reader) return;
  const pos = current.reader.anchor();
  chrome.offerReturn(async () => {
    if (open !== current) return;
    chrome.jumped();
    await current.reader?.goTo(pos);
    showPageNumber();
  }, keep);
}
// 자리를 눌러 놓는 메모는 원본 화면에서 다룬다.
const toOriginal = async () => { if (open?.reader && !open.reader.original) await showReader(undefined, true); };

function item(label, small, depth, onClick) {
  const li = el('li'), button = el('button');
  button.type = 'button';
  button.style.paddingLeft = `${16 + depth * 16}px`;
  if (small) button.append(el('small', null, small));
  button.append(...[].concat(label));
  button.addEventListener('click', onClick);
  li.append(button);
  return li;
}

function openList(title, items, empty) {
  $('list-title').textContent = title;
  $('list-items').replaceChildren(...(items.length ? items : [el('p', 'hint', empty)]));
  $('list').showModal();
}

function openGoto() {
  if (!open) return;
  if (open.book) return openToc(); // EPUB은 쪽 번호가 없다.
  $('goto-page').max = open.file.pages;
  $('goto-page').value = open.file.pos?.page ?? 1;
  $('goto-count').textContent = `(1~${open.file.pages})`;
  $('goto').showModal();
  $('goto-page').select();
}

// 책 안의 한 곳으로 옮긴다.
async function goChapter(chapter, anchor) {
  const current = open;
  chrome.jumped();
  await current.reader?.show(chapter);
  if (open !== current || !current.reader) return;
  if (anchor) {
    const node = [...current.reader.section(chapter).querySelectorAll('[data-anchor]')].find((e) => e.dataset.anchor === anchor);
    if (node) window.scrollBy(0, node.getBoundingClientRect().top - top() - 8);
  }
  showPageNumber();
}

const follow = (e) => {
  const link = e.target.closest?.('[data-go]');
  if (!link || !open?.book) return;
  const [chapter, ...anchor] = link.dataset.go.split('#');
  goChapter(Number(chapter), anchor.join('#'));
};
$('content').addEventListener('click', follow);
$('content').addEventListener('keydown', (e) => { if (e.key === 'Enter') follow(e); });

async function openToc() {
  const current = open;
  if (current.book) {
    const items = current.book.toc.map((t) => item(t.title, null, t.depth, () => { $('list').close(); remember(); goChapter(t.chapter, t.anchor); }));
    return openList('차례', items, '이 책에는 차례가 없습니다.');
  }
  const pdf = current.doc.pdf;
  const items = [];
  const walk = async (nodes, depth) => {
    for (const node of nodes) {
      let page = null;
      try {
        const dest = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest;
        if (dest) page = (typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest[0]) + 1;
      } catch (e) { console.error(e); }
      if (page) items.push(item(node.title, `${page}쪽`, depth, () => { $('list').close(); remember(); jump(page); }));
      if (node.items?.length && depth < 3) await walk(node.items, depth + 1);
    }
  };
  await walk((await pdf.getOutline()) ?? [], 0);
  if (open === current) openList('차례', items, '이 PDF에는 차례가 없습니다.');
}

// ── 책갈피 ──
function editBookmarks(current, mutate) {
  current.file.bookmarks = mutate(current.file.bookmarks ?? []);
  return store.editBookmarks(current.file.id, mutate).catch((e) => { console.error(e); toast('책갈피를 저장하지 못했습니다.'); });
}

// 지금 보고 있는 곳의 책갈피. 원본은 같은 쪽, 리플로우와 EPUB은 화면에 걸린 것.
function marksHere() {
  const reader = open?.reader, pos = open?.file.pos;
  if (!reader || !pos) return [];
  return (open.file.bookmarks ?? []).filter((b) => {
    if (reader.original || b.original) return b.page === pos.page;
    const node = reader.section(b.page)?.children[b.i];
    const r = node?.getBoundingClientRect();
    return r && r.bottom > top() && r.top < window.innerHeight;
  });
}
function toggleBookmark() {
  const current = open, here = marksHere();
  if (!current?.reader) return;
  if (here.length) editBookmarks(current, (all) => all.filter((b) => !here.some((h) => h.id === b.id)));
  else addBookmark(current);
  paintPosition();
}

function addBookmark(current) {
  if (moving) return; // 아직 자리를 못 잡은 화면은 재지 않는다.
  showPageNumber(); // 지금 위치를 다시 잰다.
  const pos = current.file.pos;
  const node = current.reader.section(pos.page).children[pos.i];
  const text = current.reader.original ? '' : unmark(node?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50);
  const made = { ...pos, id: Date.now().toString(36), text };
  editBookmarks(current, (all) => [...all.filter((b) => b.page !== made.page || b.i !== made.i || b.original !== made.original), made]);
}

function openBookmarks() {
  const current = open;
  if (!current?.reader) return;
  const where = (b) => (current.book ? `${current.book.label(b.page)} (${b.percent}%)` : `${b.page}쪽`);
  const add = item('+ 지금 위치에 책갈피', null, 0, () => { addBookmark(current); openBookmarks(); });
  add.className = 'add';
  const rows = [...(current.file.bookmarks ?? [])].sort((a, b) => a.page - b.page || a.i - b.i || a.f - b.f).map((b) => {
    const row = item(b.text || where(b), b.text ? where(b) : null, 0, async () => {
      $('list').close();
      remember();
      chrome.jumped();
      await current.reader?.goTo(b);
      if (open === current) showPageNumber();
    });
    const remove = el('button', 'remove', '✕');
    remove.type = 'button';
    remove.setAttribute('aria-label', '책갈피 삭제');
    remove.addEventListener('click', () => {
      editBookmarks(current, (all) => all.filter((x) => x.id !== b.id));
      openBookmarks();
    });
    row.className = 'bookmark';
    row.append(remove);
    return row;
  });
  $('list-title').textContent = '책갈피';
  $('list-items').replaceChildren(add, ...rows);
  if (!$('list').open) $('list').showModal();
}

function openNotes() {
  if (open.book) return openBookNotes();
  openList('주석', notes.notes().map((n) => item(n.comment || n.text || '(내용 없음)', `${n.page}쪽 ${notes.KINDS[n.kind]}`, 0, async () => {
    $('list').close();
    // 리플로우에서 그 자리를 보여 줄 수 있으면 화면을 바꾸지 않는다.
    if (open.reader && !open.reader.original && n.kind !== 'memo') {
      await open.reader.show(n.at?.page ?? n.page);
      const range = notes.rangeOf(n);
      if (range) {
        window.scrollBy(0, range.getBoundingClientRect().top - top() - window.innerHeight * 0.25);
        return showPageNumber();
      }
    }
    await toOriginal();
    await jump(n.page);
    // 쪽 안에서 주석이 있는 높이로 옮긴다.
    const mark = open.reader.section(n.page).querySelector('.mark');
    const paper = mark?.closest('.paper');
    if (!paper) return;
    const [, y] = paper.viewport.convertToViewportPoint(n.rects[0][0], n.rects[0][3]);
    window.scrollBy(0, paper.getBoundingClientRect().top + y / paper.viewport.height * paper.clientHeight - top() - window.innerHeight * 0.25);
  })), '아직 주석이 없습니다. 글자를 길게 눌러 선택해 보세요.');
}

function openBookNotes() {
  const current = open;
  openList('주석', notes.notes().map((n) => item(n.comment || n.text || '(내용 없음)', `${current.book.label(n.page)} ${notes.KINDS[n.kind]}`, 0, async () => {
    $('list').close();
    await current.reader?.show(n.page);
    if (open !== current) return;
    const range = notes.rangeOf(n);
    if (range) window.scrollBy(0, range.getBoundingClientRect().top - top() - window.innerHeight * 0.25);
    showPageNumber();
  })), '아직 주석이 없습니다. 글자를 길게 눌러 선택해 보세요.');
}

// 내보내기 창: 만드는 동안 진행을 보이고, 끝나면 저장과 보내기 버튼을 내놓는다.
let exported = null, making = 0;
async function offer(name, make) {
  const mine = ++making;
  const stopped = () => mine !== making || !$('export').open;
  const say = (text) => { if (!stopped()) $('export-name').textContent = text; };
  $('export-share').hidden = $('export-save').hidden = true;
  $('export').showModal();
  say('만드는 중…');
  try {
    const blob = await make(say, stopped);
    if (!blob || stopped()) return;
    const made = new File([blob], name, { type: blob.type });
    if (exported) URL.revokeObjectURL(exported);
    exported = URL.createObjectURL(made);
    $('export-save').href = exported;
    $('export-save').download = name;
    $('export-name').textContent = name;
    $('export-save').hidden = false;
    $('export-share').hidden = !(android || navigator.canShare?.({ files: [made] }));
    $('export-share').onclick = () => (android ? exportFile(made, true) : navigator.share({ files: [made] })).catch((e) => { if (e.name !== 'AbortError') console.error(e); });
    // APK의 WebView는 링크 내려받기를 지원하지 않아 저장 창을 직접 연다.
    $('export-save').onclick = android ? (e) => { e.preventDefault(); exportFile(made, false).catch(console.error); } : null;
  } catch (e) {
    console.error(e);
    say(`내보낼 수 없습니다: ${e.message}`);
  }
}

function exportNotes() {
  const current = open;
  if (!current.file.notes?.length) return openList('내보내기', [], '내보낼 주석이 없습니다.');
  return offer(`${baseName(current.file)}_주석.pdf`, async (say) => {
    say('PDF를 만드는 중…');
    // 보고 있는 문서를 건드리지 않게 따로 열어 만든다.
    const blob = await store.data(current.file.id);
    const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false, cMapUrl: asset('cmaps/'), cMapPacked: true });
    try {
      return new Blob([await notes.exportPdf(await task.promise)], { type: 'application/pdf' });
    } finally {
      await task.destroy();
    }
  });
}

// 모든 쪽을 리플로우해 EPUB으로 묶는다. 창을 닫으면 그만둔다.
function exportEpub() {
  const current = open;
  return offer(`${baseName(current.file)}.epub`, async (say, stopped) => {
    say('문서를 분석하는 중…');
    await (current.ready ??= current.doc.prepare().catch((e) => { current.ready = null; throw e; }));
    return makeEpub(current.doc, baseName(current.file),
      (num) => say(`EPUB을 만드는 중… ${num} / ${current.file.pages}쪽 (닫으면 그만둡니다)`),
      () => stopped() || open !== current);
  });
}

let searching = 0, searchRunning = false;
// 찾는 중에 닫으면 남은 쪽의 인식은 그만둔다.
const stopSearch = () => { if (searchRunning) { searching++; searchRunning = false; } };
async function runSearch() {
  const current = open, mine = ++searching, query = $('find-text').value.trim();
  let count = 0;
  $('find-items').replaceChildren();
  $('find-status').textContent = '';
  find.clear();
  if (!query) return;
  $('find-text').blur();
  searchRunning = true;
  const cancelled = () => mine !== searching || open !== current;
  try {
    const book = current.book;
    const onFound = (page, found) => {
      for (const f of found) {
        if (++count > 300) break;
        $('find-items').append(item([f.before, el('mark', null, f.hit), f.after], book ? book.label(f.page) : `${f.page}쪽`, 0, async () => {
          $('find').close();
          await jump(f.page);
          await find.show(open.reader.section(f.page), query, f, top());
          showPageNumber();
        }));
      }
      $('find-status').textContent = `${page} / ${current.file.pages}${book ? '장' : '쪽'} 찾는 중… ${count}건`;
    };
    const enough = () => cancelled() || count > 300;
    const failed = book ? await find.searchText(book.count, (n) => book.text(n), query, onFound, enough)
      : await find.search(current.doc.pdf, pdfjs, query, onFound, enough);
    if (mine === searching) {
      $('find-status').textContent = count > 300 ? '300건 넘게 찾았습니다. 앞의 300건만 보여줍니다.'
        : `${count}건${failed ? `, ${failed}쪽은 글자를 읽지 못했습니다` : ''}`;
    }
  } catch (e) {
    if (!cancelled()) { console.error(e); $('find-status').textContent = '검색하지 못했습니다.'; }
  }
  if (mine === searching) searchRunning = false;
}

const fromMenu = (id, action) => $(id).addEventListener('click', () => { $('more').close(); if (open) action(); });
async function openMore() {
  $('m-ocr').hidden = true;
  // EPUB에는 쪽 번호와 PDF 주석이 없다.
  for (const id of ['m-goto', 'm-memo', 'm-export', 'm-epub']) $(id).hidden = Boolean(open?.book);
  $('more').showModal();
  const current = open, num = current?.reader?.anchor().page;
  if (!current?.reader?.original) return;
  const scan = await ocr.isScan(current.doc.pdf, pdfjs, num).catch(() => false);
  if (scan && open === current) $('m-ocr').hidden = Boolean(await ocr.cached(current.doc.pdf, num));
}
const openSearch = (query) => {
  if (query) $('find-text').value = query;
  $('find').showModal();
  if (query) runSearch();
  else $('find-text').select();
};
chrome.init({
  toc: () => openToc().catch(console.error),
  search: () => openSearch(),
  view: () => $('settings').showModal(),
  fit: () => {},
  more: openMore,
  toggle: toggleMode,
  bookmark: toggleBookmark,
  canMark: notes.canMark,
  highlight: () => notes.highlight(false),
  memo: () => notes.highlight(true),
  copy: notes.copy,
  unselect: notes.unselect,
  searchSelection: () => {
    const text = notes.selectedText();
    notes.unselect();
    openSearch(text);
  },
  stopPlacing: () => notes.setPlacing(false),
  goto: openGoto,
  label: (n) => (open ? pageLabel(n) : ''),
  async seek(value) {
    if (!open?.reader) return;
    remember();
    if (!open.book) return jump(value);
    const { chapter, fraction } = open.book.at(value);
    chrome.jumped();
    await open.reader.goTo({ page: chapter, i: 0, f: 0, at: 0, original: false });
    const r = open.reader?.section(chapter).getBoundingClientRect();
    if (r) window.scrollBy(0, r.top + fraction * Math.max(0, r.height - window.innerHeight + top()) - top());
    showPageNumber();
  },
});
// 원본 화면에서 스캔한 쪽의 글자를 고를 수 있게 인식한다.
fromMenu('m-ocr', () => {
  const current = open;
  ocr.read(current.doc.pdf, current.reader.anchor().page).catch((e) => {
    console.error(e);
    if (open === current) toast('글자를 인식하지 못했습니다. 인터넷 연결을 확인하세요.');
  });
});
ocr.onProgress((state) => {
  $('busy').textContent = state ? `${state.page}쪽 글자를 읽는 중…${android ? '' : ' (처음에는 인식 파일 약 50MB를 받습니다)'}` : '';
});
fromMenu('m-toc', () => openToc().catch(console.error));
fromMenu('m-goto', openGoto);
fromMenu('m-memo', async () => { await toOriginal(); notes.setPlacing(true); });
fromMenu('m-notes', openNotes);
fromMenu('m-marks', openBookmarks);
fromMenu('m-export', exportNotes);
fromMenu('m-epub', exportEpub);
fromMenu('m-settings', () => $('settings').showModal());
$('goto-form').addEventListener('submit', () => { remember(); jump(Number($('goto-page').value) || 1); });
$('list-close').addEventListener('click', () => $('list').close());
$('export-close').addEventListener('click', () => $('export').close());
$('find-close').addEventListener('click', () => { stopSearch(); $('find').close(); });
$('find').addEventListener('cancel', stopSearch); // 뒤로 가기, Esc
$('find-form').addEventListener('submit', (e) => { e.preventDefault(); if (open) runSearch(); });
notes.initNotes(() => open?.doc?.pdf, (state) => chrome.setFace(state ?? 'base'));
initAwake(reading);

// ── 파일 받기: 고르기, 끌어다 놓기, 공유 ──
$('file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = ''; // 같은 파일을 다시 골라도 열리게 한다.
  if (file) addFile(file, file.name);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = [...e.dataTransfer.files].find((f) => /\.(pdf|epub)$/i.test(f.name) || /^application\/(pdf|epub\+zip)$/.test(f.type));
  if (file) addFile(file, file.name);
  else status('PDF와 EPUB 파일만 열 수 있습니다.');
});

const local = ['localhost', '127.0.0.1'].includes(location.hostname);
const params = new URLSearchParams(location.search);

library.init({
  open: openFile,
  changed: applySettings,
  async remove(file) {
    turn++; // 여는 중이던 것은 그만둔다.
    status('');
    if (open?.file.id === file.id) await closeFile();
    await store.remove(file.id);
    if (file.fingerprint) await ocr.forget(file.fingerprint);
  },
});

async function start() {
  history.replaceState(null, '', location.pathname);
  await library.show('all');
  for (const s of await store.inbox()) await addFile(s.blob, s.name, () => store.removeInbox(s.key));
  await onIncoming(addFile);
  if (params.get('shared') === 'fail') status('공유받은 파일을 저장하지 못했습니다.');
  // 시험용: 개발 서버에서만 ?src=경로 로 파일을 바로 연다.
  const src = local && params.get('src');
  if (src) await addFile(await (await fetch(src)).blob(), decodeURIComponent(src.split('/').pop()));
}
start().catch(fail);

// 개발 중에는 예전 파일이 남지 않게 ?sw 를 붙였을 때만 켠다.
if ('serviceWorker' in navigator && !android && (!local || params.has('sw'))) {
  navigator.serviceWorker.register('sw.js', { type: 'module' }).catch(console.error);
}
