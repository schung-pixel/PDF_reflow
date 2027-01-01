// 화면: 파일 목록, 읽기, 보기 설정.
import { unmark } from './split.js';
import { wordText } from './words.js';
import { initPress } from './press.js';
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
import { app, setApp, onSystemTheme, view } from './settings.js';
import { isEnglish } from './english.js';
import { $, el, toast, sheet, setSwitch, isOn, crossfade, fadeIn } from './ui.js';
import * as viewsheet from './viewsheet.js';
import * as search from './search.js';
import * as toc from './toc.js';
import * as paging from './paging.js';
import * as chrome from './chrome.js';
import * as library from './library.js';
import * as covers from './covers.js';
import * as fulltext from './fulltext.js';
import * as refs from './refs.js';
import * as figures from './figures.js';
import * as columns from './columns.js';
import { enlargePaper, previewNode, zoomable, openViewer } from './render.js';
import { baseName } from './library.js';

const asset = (p) => new URL(`../vendor/pdfjs/${p}`, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = asset('pdf.worker.min.mjs');
// PDF를 열 때 늘 쓰는 것
const PDF = { cMapUrl: asset('cmaps/'), cMapPacked: true, standardFontDataUrl: asset('standard_fonts/'), wasmUrl: asset('wasm/'), iccUrl: asset('iccs/'), isEvalSupported: false };

let open = null; // { file, doc 또는 book, reader }
const READING = 'reading'; // 읽는 중인 문서 번호. 앱이 다시 만들어지면 이 문서를 연다.
let turn = 0; // 가장 마지막에 시킨 일만 화면에 반영한다.
let loading = 0; // 여는 중인 문서 수. 그동안에는 자동 백업을 미룬다.
let shows = 0;
let moving = false; // 화면을 갈아 끼우는 동안에는 위치를 저장하지 않는다.

// 가로로 든 휴대폰에서 PDF 원본을 볼 때는 막대를 옆에 세우고 본문 위에 겹친다.
const SIDE = window.matchMedia('(orientation: landscape) and (max-height: 540px)');
const root = document.documentElement;
const sideNow = () => root.classList.contains('side');
// 가로로 쓰던 넓은 쪽이 남아 있으면 세로로 돌아온 순간의 window.innerWidth가 그대로라, 화면 크기는 뿌리 요소에서 읽는다.
const viewLying = () => root.clientWidth > root.clientHeight;
// 화면 방향을 돌려 보고 안 되는 곳이면 참. 가로 화면에도 리플로우 단추를 남긴다.
let fixed = false;
const safeTop = () => parseFloat(getComputedStyle($('bar')).paddingTop) || 0;
// 읽는 자리의 위쪽 끝. 위 막대는 본문에 겹치므로 숨어 있으면 상태 표시줄 바로 아래다.
// 쪽 넘김은 화면 전체를 쓴다. 다만 막대가 떠 있을 때 옮겨 간 화면은 막대 아래에서 시작하고, 한 장 넘기면 다시 전체를 쓴다.
let under = false;
const barAbove = () => !sideNow() && (paging.paged() ? under : chrome.barsShown());
const offset = (above) => (above ? $('bar').offsetHeight : safeTop());
// 쪽 넘김의 문서 처음은 밀어낼 윗글이 없어 막대 자리를 비우지 않는다. 비우면 첫 줄이 가려진다.
const top = () => offset(barAbove() && !(paging.paged() && !window.scrollY));
const landing = () => {
  under = chrome.barsShown();
  return offset(barAbove());
};
const reading = () => !$('content').hidden;
const status = (text) => toast(text, 0);

function screen(on) {
  if (!on) {
    paging.set(false);
    lockScreen(null);
    // 세로 보기는 문서를 닫으면 풀린다. 문서는 다시 열 때를 위해 남아 있으므로 여기서 푼다.
    if (open) open.upright = false;
    pdfView(false);
    $('offer').hidden = true;
  }
  android?.reading?.(on);
  if (on && !$('home').hidden) library.keepScroll();
  $('home').hidden = on;
  for (const id of ['bar', 'content']) $(id).hidden = !on;
  if (on) $('lib-search').hidden = true;
  chrome.reading(on);
}

// ── 열기 ──
const titleOf = (current) => current.file.title || current.book?.title?.normalize('NFC') || baseName(current.file);

async function closeFile() {
  leaveVisit();
  notes.flushNote(); // 다른 문서를 열어도 쓰던 메모가 남는다.
  $('password').close(); // 암호를 묻던 문서는 그만둔다.
  const old = open;
  open = null;
  notes.useFile(null, () => {});
  search.reset();
  chrome.hideReturn(); // 남아 있던 '이전 위치로'가 다음 문서를 따라가지 않게 한다.
  if (!old) return;
  $('export').close(); // 만들던 것은 이 파일과 함께 그만둔다.
  $('ocr-ask').close();
  if (old.doc) ocr.cancel(old.doc.pdf);
  await old.reader?.destroy();
  await old.doc?.pdf.loadingTask.destroy();
}

// 영어만 있는 문서인지 한 번 보고 파일 기록에 남긴다. 앞의 몇 쪽과 고르게 흩어진 쪽을 먼저 보고 연 뒤, 나머지는 뒤에서 본다.
async function checkLanguage(current) {
  const { file, book, doc } = current;
  current.english = file.english === true;
  if (file.english !== undefined) return;
  const textOf = book ? (n) => book.text(n) : async (n) => {
    const page = await doc.pdf.getPage(n);
    let { items } = await page.getTextContent();
    if (!items.length) {
      const read = await ocr.cached(doc.pdf, n);
      if (read) items = ocr.asTextContent(read, page, pdfjs.Util).items;
    }
    return items.map((i) => i.str).join(' ');
  };
  const count = book ? book.count : doc.pdf.numPages;
  const all = Array.from({ length: count }, (_, i) => i + 1);
  const picks = new Set([...all.slice(0, 5), ...Array.from({ length: 8 }, (_, k) => 1 + Math.floor((k + 0.5) * count / 8))]);
  try {
    const first = await isEnglish(picks, textOf);
    current.english = first === true;
    if (first === false) file.english = false;
    if (first === false) return;
  } catch (e) {
    console.error(e);
    return;
  }
  const stale = () => open !== current;
  isEnglish(all, textOf, stale).then(async (result) => {
    if (result === null || stale()) return;
    file.english = result;
    await store.save(file);
    if (current.english === result) return;
    current.english = result;
    const reader = current.reader;
    const pos = reader && reading() && !reader.original && view.fontEn ? reader.anchor() : null;
    applySettings();
    if (pos) await relayout(pos); // 글꼴이 바뀌면 줄이 달라진다.
  }).catch((e) => { if (!stale()) console.error(e); });
}

// 암호가 걸린 PDF는 암호를 물어 연다. 창을 그냥 닫으면 null.
function askPassword(wrong) {
  const dialog = $('password'), input = $('password-text');
  $('password-note').textContent = wrong ? '암호가 맞지 않습니다. 다시 입력해 주세요.' : '';
  input.value = '';
  return new Promise((resolve) => {
    let word = null;
    $('password-form').onsubmit = () => { word = input.value; };
    dialog.addEventListener('close', () => resolve(word), { once: true });
    dialog.showModal();
    input.focus();
  });
}

async function loadPdf(blob) {
  const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), ...PDF, fontExtraProperties: true });
  let gaveUp = false; // 라이브러리가 오류를 새로 감싸므로 그만둔 것은 따로 적어 둔다.
  task.onPassword = (answer, why) => {
    askPassword(why === pdfjs.PasswordResponses.INCORRECT_PASSWORD).then((word) => {
      gaveUp = word === null;
      answer(gaveUp ? new Error('cancelled') : word);
    });
  };
  try {
    return await task.promise;
  } catch (e) {
    await task.destroy().catch(console.error);
    throw gaveUp ? Object.assign(new Error('cancelled'), { name: 'Cancelled' }) : e;
  }
}

async function openFile(id) {
  const mine = ++turn;
  status('여는 중…');
  loading++;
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
        await checkLanguage(open);
        if (mine !== turn) return 'superseded';
      } else {
        const pdf = await loadPdf(blob);
        const doc = new ReflowDocument(pdf, pdfjs);
        if (mine !== turn) {
          await pdf.loadingTask.destroy();
          return 'superseded';
        }
        file.kind = 'pdf'; // 이름이 .epub인 PDF도 제 칸에 둔다.
        file.pages = pdf.numPages;
        file.fingerprint = pdf.fingerprints[0];
        open = { file, doc };
        notes.useFile(file, saveNotes);
        await checkLanguage(open);
        if (mine !== turn) return 'superseded';
      }
    }
    open.file.opened = Date.now();
    await store.save(open.file).catch(console.error); // 저장 공간이 꽉 차도 문서는 연다.
    setApp({ libFilter: open.book ? 'epub' : 'pdf' }); // 서재로 돌아가면 이 문서의 칸을 보인다.
    status('');
    localStorage.setItem(READING, String(id));
    if (!history.state?.reading) history.pushState({ reading: true }, '');
    await showReader(open.file.pos, open.file.pos?.original ?? true);
    return 'ok';
  } catch (e) {
    if (mine !== turn) return 'superseded';
    fail(e);
    return 'failed';
  } finally {
    loading--;
  }
}

async function showReader(pos, original) {
  const current = open, mine = ++shows;
  const stale = () => mine !== shows || open !== current;
  current.reader?.hold(false);
  const away = !reading(); // 서재에서 들어오는 길. 열어 둔 문서를 다시 여는 것도 여기 든다.
  screen(true);
  // 문서는 막대를 숨긴 채로 연다. 화면 가운데를 누르면 나온다.
  if (away || !current.reader) chrome.setBars(false);
  const book = current.book;
  $('title-name').textContent = titleOf(current);
  $('title-where').textContent = '';
  loadSections(current);
  if (book) original = false;
  const mode = (o) => (book ? 'epub' : o ? 'pdf' : 'reflow');
  chrome.set({ mode: mode(current.reader ? current.reader.original : original), ready: false });
  // 리플로우는 문서 분석이 필요하다. 원본은 분석 없이 바로 보여준다.
  if (!original && !book) {
    if (!current.prepared) toast('리플로우를 준비하는 중…', 0);
    current.reader?.hold(true); // 곧 버릴 원본을 더 그리지 않는다. 폰에서는 글자층만으로도 몇 초가 걸린다.
    try {
      await (current.ready ??= current.doc.prepare());
      current.prepared = true;
      toast('');
    } catch (e) {
      current.ready = null;
      if (stale()) return;
      current.reader?.hold(false);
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
  moving = true;
  // 서재에서 열 때는 첫 화면이 다 그려진 뒤에 서서히 보인다. 오래 걸리면 기다리지 않고 보인다.
  const opening = away || !current.reader;
  const appear = () => {
    if (!$('content').style.opacity) return;
    $('content').style.opacity = '';
    fadeIn($('content'), 150);
  };
  if (opening) {
    $('content').style.opacity = '0';
    setTimeout(appear, 500);
  }
  // 화면을 바꾸는 일. 같은 문서 안에서 바꿀 때는 앞 화면에서 서서히 넘어간다.
  const swap = async () => {
    // 그 사이 다른 화면으로 갔으면 그만둔다. 앞 화면은 뒤의 일이 치운다.
    if (stale() || !reading()) return;
    const old = current.reader;
    current.reader = null;
    chrome.set({ mode: mode(original), bookmarked: false });
    $('content').classList.toggle('pages', original);
    $('content').classList.toggle('fit-page', original && app.fit === 'page');
    $('content').classList.toggle('invert', original && app.invert);
    applySettings();
    const isPdf = original && !book;
    pdfView(isPdf);
    // 가로에서는 여백을 잘라 글자를 키운다.
    const view = original ? { trim: app.trim || sideNow(), column: isPdf && current.file.view?.column ? current.file.columns || 0 : 0 } : viewsheet.current();
    $('offer').hidden = true;
    $('content').classList.toggle('book', !!book);
    lockScreen(isPdf && wantsLandscape(current.file) ? 'landscape' : current.upright ? 'portrait' : null);
    paintTools(current);
    // PDF 리플로우는 스크롤만 한다.
    paging.set(original ? app.flip === 'page' : !!book && view.flip === 'page');
    if (!original) current.doc?.setShowMargins(!view.hideMargins);
    // 화면은 바로 비워진다. 글자 인식처럼 오래 걸리는 일이 끝나길 기다리지 않는다.
    old?.destroy();
    await (original ? null : readingFont()); // 원본 화면은 PDF에 든 글꼴을 쓴다.
    if (stale()) return;
    const drawn = () => {
      if (current.doc) figures.mark(current.doc, $('content'));
      notes.repaint();
    };
    const reader = await createReader({ root: $('content'), doc: current.doc, book, original, view, top, landing, stale, drawn: original ? null : drawn });
    if (!reader) return;
    current.reader = reader;
    // 본문의 '그림 3' 따위를 누를 수 있게 문서의 설명을 찾아 둔다.
    if (!original && current.doc) figures.watch(current.doc, () => open !== current, () => figures.mark(current.doc, $('content')));
    // 글자를 인식하는 동안에도 원본으로 돌아갈 수 있게 버튼을 먼저 켠다.
    chrome.set({ ready: true });
    chrome.jumped();
    await reader.goTo(pos, !away);
    appear();
    if (stale()) return;
    moving = false;
    showPageNumber();
    poke();
    if (isPdf) inspect(current).catch((e) => { if (open === current) console.error(e); });
  };
  // 리플로우와 원본을 오갈 때만 넘긴다. 같은 화면을 다시 만들 때(회전, 설정)는 바로 바꾼다.
  // 가로로 보는 문서는 오갈 때 화면 방향이 함께 바뀌므로 폰의 회전에 맡긴다.
  const fades = current.reader && current.reader.original !== original && !(!book && wantsLandscape(current.file));
  await (fades ? crossfade(swap) : swap());
}

// ── 단 맞춤과 가로 보기 (PDF 원본) ──
// 문서마다 기억한다. 예전의 '가로 고정'을 켜 둔 사람은 그 값에서 시작한다.
const wantsLandscape = (file) => file.view?.landscape ?? app.landscape;
function pdfView(on) {
  root.classList.toggle('pdf-view', on);
  root.classList.toggle('side', on && SIDE.matches);
}
function paintTools(current = open) {
  const pdf = current?.doc && root.classList.contains('pdf-view');
  chrome.set({
    side: sideNow(),
    column: pdf && current.file.columns ? !!current.file.view?.column : null,
    turn: pdf ? (viewLying() ? 'portrait' : 'landscape') : null,
    fixed,
  });
}
function setView(current, patch) {
  current.file.view = { ...current.file.view, ...patch };
  store.save(current.file).catch(console.error);
}

// 처음 여는 문서는 2단인지, 가로로 긴 쪽인지 알아보고 아래에서 권한다.
async function inspect(current) {
  if (current.file.columns === undefined && !current.inspecting) {
    current.inspecting = true;
    const gone = () => open !== current;
    const found = await columns.detect(current.doc.pdf, gone);
    const first = gone() ? null : (await current.doc.pdf.getPage(1)).getViewport({ scale: 1 });
    current.inspecting = false;
    if (found === null || gone()) return;
    current.file.columns = found;
    current.file.wide = first.width > first.height * 1.2;
    await store.save(current.file);
  }
  if (open !== current || !reading() || !root.classList.contains('pdf-view')) return;
  paintTools();
  suggest();
}
let offered = null;
function suggest() {
  const file = open.file, view = file.view ?? {};
  offered = null;
  if (!view.offered) {
    if (file.columns && view.column === undefined) offered = { text: '2단 문서입니다', go: '단 맞춤', run: toggleColumn };
    else if (file.wide && !wantsLandscape(file) && view.landscape === undefined && !viewLying()) {
      offered = { text: '가로로 긴 문서입니다', go: '가로 보기', run: toggleLandscape };
    }
  }
  $('offer').hidden = !offered;
  if (!offered) return;
  $('offer').classList.add('fresh'); // 읽기 시작하면 막대와 함께 숨는다.
  $('offer-text').textContent = offered.text;
  $('offer-go').textContent = offered.go;
}
$('offer-go').addEventListener('click', () => offered?.run());
for (const type of ['pointerdown', 'wheel']) $('content').addEventListener(type, () => $('offer').classList.remove('fresh'), { passive: true });
$('offer-close').addEventListener('click', () => {
  $('offer').hidden = true;
  if (open) setView(open, { offered: true });
});

async function toggleColumn() {
  if (!open?.reader?.original) return;
  const current = open, on = !current.file.view?.column;
  let pos = current.reader.anchor();
  // 껐다가 그 자리에서 다시 켜면 읽던 단으로 돌아간다.
  const spot = current.columnSpot;
  if (on && spot?.page === pos.page && Math.abs(spot.at - pos.at) < 0.15) pos = spot;
  current.columnSpot = on ? null : pos;
  setView(current, { column: on, offered: true });
  await showReader(pos, true).catch(fail);
}
// 지금 화면과 반대쪽으로 돌린다. 세로 보기는 폰을 옆으로 들고 있어도 세로로 잡고, 문서를 닫으면 풀린다.
async function toggleLandscape() {
  if (!open?.reader?.original) return;
  const current = open, on = !viewLying();
  if (!await lockScreen(on ? 'landscape' : 'portrait')) {
    fixed = true;
    paintTools();
    return toast(`여기서는 화면을 ${on ? '가로로' : '세로로'} 돌릴 수 없습니다.`);
  }
  if (open !== current) return;
  current.upright = !on;
  setView(current, { landscape: on, offered: true });
  $('offer').hidden = true;
  paintTools();
}

// 단 맞춤에서 막대를 숨기면 지금 어느 단인지 작게 알린다.
function paintColumn(page) {
  const boxes = root.classList.contains('pdf-view') ? [...open.reader.section(page).querySelectorAll('.original[data-side]')] : [];
  const line = top() + window.innerHeight * 0.3;
  const side = boxes.find((b) => b.getBoundingClientRect().bottom > line)?.dataset.side;
  $('column-mark').textContent = side === 'left' ? '왼쪽 단 1/2' : side === 'right' ? '오른쪽 단 2/2' : '';
}

// failed는 저장 공간이 없어 넣지 못했을 때 부른다. 앱이 죽은 것이 아니라 시도로 세지 않는다.
async function addFile(blob, name, stored, failed) {
  let added;
  try {
    added = await store.add(blob, name);
  } catch (e) {
    if (e.name === 'QuotaExceededError') await Promise.resolve(failed?.()).catch(console.error);
    return fail(e.name === 'QuotaExceededError' ? new Error('저장 공간이 부족합니다.') : e);
  }
  await stored?.();
  navigator.storage?.persist?.();
  const result = await openFile(added.id);
  // 열지 못한 새 파일은 남기지 않는다.
  if (added.fresh && result === 'failed') await store.remove(added.id).then(() => library.render());
  else if (added.fresh) covers.need([added.id]);
}

// 오류를 우리말로. 앱이 낸 오류는 그대로 쓰고, 라이브러리의 영어 문장은 보이지 않는다.
const reason = (e) => (e.name === 'InvalidPDFException' ? '파일이 깨졌거나 PDF가 아닙니다.'
  : e.name === 'QuotaExceededError' ? '저장 공간이 부족합니다.'
    : /[가-힣]/.test(e.message ?? '') ? e.message : '');

function fail(e) {
  console.error(e);
  localStorage.removeItem(READING);
  if (!$('home').hidden) library.keepScroll(); // 서재에서 실패하면 보던 자리에 그대로 둔다.
  closeFile();
  screen(false);
  applySettings();
  poke();
  library.show();
  // 암호 창을 닫은 것은 알릴 일이 아니다.
  toast(e.name === 'Cancelled' ? '' : e.name === 'DrmError' ? e.message : `열 수 없습니다. ${reason(e)}`.trim());
}

// ── 읽던 위치 ──
let timer = 0;
// 마지막 쪽(장)의 끝이 화면에 들어왔으면 다 읽은 것이다. 긴 마지막 쪽이나 화면보다 짧은 문서는 쪽 번호로는 알 수 없다.
function atEnd() {
  if (open?.reader?.pages) return reading() && open.reader.pages.atEnd();
  const last = open?.reader && reading() ? open.reader.section(open.file.pages) : null;
  // 아직 그리지 않은 쪽은 자리만 잡혀 있어 재지 않는다.
  return !!last?.childElementCount && !last.style.minHeight && last.getBoundingClientRect().bottom <= window.innerHeight + 1;
}
function showPageNumber() {
  if (!open?.reader || !reading()) return;
  if (visit && !atNote()) visit = null;
  const pos = open.reader.anchor();
  if (open.book) {
    const r = open.reader.section(pos.page).getBoundingClientRect();
    const read = open.reader.pages ? open.reader.pages.progress() : (top() - r.top) / Math.max(1, r.height - window.innerHeight + top());
    pos.percent = open.book.percent(pos.page, Math.min(1, Math.max(0, read)));
  }
  if (atEnd()) {
    pos.end = true;
    if (open.book) pos.percent = 100;
  }
  // 손으로 '다 읽음'을 표시한 문서는 다른 곳으로 옮겨 읽으면 표시를 지운다.
  const before = open.file.pos;
  if (open.file.status && before && (before.page !== pos.page || (open.book && Math.abs((before.percent ?? 0) - pos.percent) > 1))) delete open.file.status;
  open.file.pos = pos;
  paintPosition();
  paintColumn(pos.page);
  clearTimeout(timer);
  // 마지막 쪽이 늦게 그려질 수 있어 저장할 때 한 번 더 본다.
  timer = setTimeout(() => (!moving && !open?.file.pos?.end && atEnd() ? showPageNumber() : savePosition()), 400);
}
const pageLabel = (n) => (open.book ? `${n}%` : `${open.reader?.original ? '' : '원본 '}${n}쪽`);
function paintPosition() {
  const pos = open.file.pos, book = open.book;
  const value = book ? pos.percent : pos.page, max = book ? 100 : open.file.pages;
  chrome.setPosition({ value, min: book ? 0 : 1, max, from: pageLabel(value), to: book ? '100%' : `${max}쪽` });
  chrome.set({ bookmarked: marksHere().length > 0 });
  paintWhere();
}
// 지금 있는 장의 이름. 같은 쪽(장)의 제목은 화면에서 지나온 것까지를 본다.
function sectionName(pos) {
  const list = open.sections ?? [];
  const before = list.findLast((s) => s.at < pos.page), here = list.filter((s) => s.at === pos.page);
  if (!here.length) return before?.title ?? '';
  if (!open.reader || open.reader.original) return here[0].title;
  const section = open.reader.section(pos.page);
  const pages = open.reader.pages;
  const above = (node) => (pages ? pages.reached(node) : node.getBoundingClientRect().top < window.innerHeight * 0.4);
  if (open.book) { // 한 장에 제목이 여럿이면 지나온 자리까지를 본다.
    const nodes = [...section.querySelectorAll('[data-anchor]')];
    const reached = (s, i) => {
      const node = nodes.find((n) => n.dataset.anchor === s.anchor);
      return node ? above(node) : !s.anchor || i === 0; // <body>의 id처럼 화면에 없는 자리는 장의 처음이다.
    };
    return (here.findLast(reached) ?? before ?? here[0]).title;
  }
  const compact = (s) => s.replace(/\s/g, '');
  const passed = [...section.querySelectorAll('h2, h3, h4')].filter(above).map((h) => compact(h.textContent)).filter(Boolean);
  const found = here.findLast((s) => passed.some((t) => t.includes(compact(s.title)) || compact(s.title).includes(t)));
  return (found ?? before ?? here[0]).title;
}
// 위 막대의 둘째 줄: 지금 있는 장의 이름과 남은 분량.
function paintWhere() {
  const pos = open.file.pos;
  if (!pos) return;
  const name = sectionName(pos);
  const left = open.book
    ? (pos.percent >= 100 ? '끝' : `${100 - (pos.percent ?? 0)}% 남음`)
    : (open.file.pages > pos.page ? `${open.file.pages - pos.page}쪽 남음` : '마지막 쪽');
  $('title-where').replaceChildren(...(name ? [el('span', 'chapter', name), el('span', null, `· ${left}`)] : [el('span', null, left)]));
}
function loadSections(current) {
  toc.sections(current).then((list) => {
    current.sections = list;
    if (open === current && current.reader) paintWhere();
  }).catch((e) => console.error(e));
}
const savePosition = () => { if (open) store.save(atNote() ? { ...open.file, pos: visit.pos } : open.file).catch(console.error); };
const saveNotes = (id, mutate) => store.editNotes(id, mutate).catch((e) => { console.error(e); toast('주석을 저장하지 못했습니다.'); });

window.addEventListener('scroll', () => { if (!moving) showPageNumber(); }, { passive: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) savePosition(); });

function showList() {
  search.end(); // 문서를 나가면 검색 결과 막대도 끝낸다.
  leaveVisit();
  notes.useFile(open?.file ?? null, saveNotes);
  savePosition();
  localStorage.removeItem(READING);
  screen(false);
  applySettings();
  window.scrollTo(0, 0);
  library.show();
  poke();
}
$('back').addEventListener('click', () => history.back());
window.addEventListener('popstate', () => {
  if (history.state?.reading && open) showReader(open.file.pos, open.file.pos?.original ?? true).catch(fail);
  else if (reading()) {
    // 뒤로 가기와 겹쳐 방금 뜬 창이 서재 위에 남지 않게 모두 닫는다. 검색 창은 찾던 일도 그만둔다.
    if ($('find').open) $('find-close').click();
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    showList();
  }
  else library.leaveSearch();
});

async function toggleMode() {
  if (!open?.reader || open.book) return;
  const original = !open.reader.original;
  await showReader(undefined, original).catch(fail);
  if (open?.reader?.original === original) toast(original ? '원본으로 보는 중' : '리플로우로 보는 중', 1500);
}

// 폰을 돌리면 접을 표가 달라진다. 주소창이 숨겨질 때도 resize가 오므로 폭이 바뀔 때만 한다.
let width = root.clientWidth, lying = viewLying();
window.addEventListener('resize', () => {
  if (root.clientWidth === width) return;
  width = root.clientWidth;
  const turned = lying !== viewLying();
  lying = viewLying();
  find.clear();
  // 화면을 새로 짓는 중에 돌아가도 가로 배치는 맞춰 둔다.
  if (open && !open.book && root.classList.contains('pdf-view')) {
    pdfView(true);
    paintTools();
  }
  if (!open?.reader || !reading()) return;
  const pos = open.file.pos;
  if (open.reader.original && !open.book && turned) {
    const goal = aimed && performance.now() < aimed.until ? aimed.note : null;
    return void rebuild(pos).then(() => goal && scrollToNote(goal));
  }
  open.reader.refold();
  open.reader.goTo(pos, true).then(() => { if (open?.reader?.pages) showPageNumber(); });
});

// 시스템 메뉴나 단축키로 복사할 때도 낱말 단위로 넓히고 줄바꿈 표시는 뺀다.
document.addEventListener('copy', (e) => {
  const selection = window.getSelection(), text = unmark(wordText(selection));
  if (text === selection.toString()) return;
  e.clipboardData.setData('text/plain', text);
  e.preventDefault();
});

// ── 보기 설정 ──
const applySettings = () => viewsheet.apply();
// 읽는 글꼴만 기다린다. 글꼴 목록을 열면 다른 글꼴도 읽기 시작해서, document.fonts.ready는 큰 글꼴까지 다 기다린다.
function readingFont() {
  const { fontFamily, fontWeight } = getComputedStyle($('content'));
  const heading = getComputedStyle(document.documentElement).getPropertyValue('--wh').trim();
  return Promise.all([fontWeight, heading].map((w) => document.fonts.load(`${w} 16px ${fontFamily}`, '가나다 Aa').catch(() => {})));
}
// 화면 모양을 바꿔도 읽던 곳이 그대로 보이게 한다.
async function relayout(pos) {
  find.clear();
  void $('content').offsetHeight;
  await readingFont();
  open?.reader?.refold();
  chrome.jumped(); // 설정을 바꿔 생긴 움직임은 손으로 넘긴 것이 아니다.
  await open?.reader?.goTo(pos, true);
  chrome.jumped();
  if (open?.reader?.pages) showPageNumber(); // EPUB 쪽 넘김은 스크롤 신호가 없다.
  paging.refresh(0);
}
// 본문을 새로 만들어야 하는 설정(표 표시, 머리말 숨김, 여백 자르기 따위)
const rebuild = (pos) => showReader(pos, open.reader?.original ?? false).catch(fail);

// ── 이동: 쪽, 목차, 주석 ──
const jump = async (page) => {
  chrome.jumped();
  await open?.reader?.show(Math.min(Math.max(1, page), open.file.pages));
  clearStart();
  showPageNumber();
};
// 문서 맨 처음으로 옮겨 가면 첫 줄이 위 막대에 가린다. 막대를 숨긴다.
function clearStart() {
  if (window.scrollY || chrome.face() !== 'base') return;
  chrome.setBars(false);
  dropUnder();
}
// 쪽 넘김에서 막대 자리를 비워 둔 화면이면 다시 전체를 쓴다.
function dropUnder() {
  if (!under) return;
  under = false;
  paging.refresh(0);
}
// 문서 맨 처음의 검색 결과는 더 내릴 수 없어 위 막대에 가린다. 그때만 위 막대를 비킨다.
function uncover(rect) {
  const hidden = !!rect && !sideNow() && chrome.barsShown() && rect.top < $('bar').offsetHeight;
  chrome.yieldBar(hidden);
  if (hidden) dropUnder();
}
// 옮기기 전 자리를 기억해 '이전 위치로'를 보인다. keep이면 닫을 때까지 남긴다.
function remember(keep) {
  const current = open;
  visit = null;
  if (!current?.reader) return;
  const pos = current.reader.anchor();
  chrome.offerReturn(async () => {
    if (open !== current) return;
    visit = null;
    chrome.jumped();
    await current.reader?.goTo(pos);
    clearStart();
    showPageNumber();
  }, keep);
}
// 각주를 보러 간 동안에는 읽던 자리를 저장한다. 거기서 화면 반 넘게 움직이면 그곳을 읽는 것으로 본다.
// 위쪽 장이 늦게 그려지면 스크롤 값이 크게 바뀌므로, 도착한 글이 화면에서 움직인 거리로 잰다.
let visit = null;
const atNote = () => !!visit && open?.file === visit.file && reading() && visit.node.isConnected
  && (open.reader?.pages ? open.reader.pages.visible(visit.node) // 쪽 넘김에서는 그 쪽을 벗어나면
    : Math.abs(visit.node.getBoundingClientRect().top - visit.top) < window.innerHeight / 2);
function leaveVisit() {
  if (atNote()) {
    clearTimeout(timer);
    open.file.pos = visit.pos;
    visit = null;
    savePosition();
  }
  visit = null;
}
// 자리를 눌러 놓는 메모는 원본 화면에서 다룬다.
const toOriginal = async () => { if (open?.reader && !open.reader.original) await showReader(undefined, true); };

function openGoto() {
  if (!open) return;
  if (open.book) return toc.show(); // EPUB은 쪽 번호가 없다.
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
  const section = current.reader.section(chapter);
  const node = anchor ? [...section.querySelectorAll('[data-anchor]')].find((e) => e.dataset.anchor === anchor) : null;
  if (node) {
    if (current.reader.pages) current.reader.pages.reveal(node);
    else window.scrollBy(0, node.getBoundingClientRect().top - landing() - 8);
  }
  clearStart();
  showPageNumber();
  return node ?? section; // 도착한 곳
}

// 링크가 가리키는 곳으로 옮긴다.
async function travel(link) {
  const [chapter, ...anchor] = link.dataset.go.split('#');
  // 각주 안에서 또 눌러도 처음 읽던 자리를 남긴다.
  const current = open, from = atNote() ? visit.pos : current.file.pos && { ...current.file.pos };
  // 검색 결과를 넘기는 중이면 검색 전 자리를 '이전 위치로'에 그대로 둔다.
  if (!search.active()) remember(true); // 각주 같은 글 속 링크는 누르거나 닫을 때까지 남긴다.
  visit = null;
  const node = await goChapter(Number(chapter), anchor.join('#'));
  if (open === current && from && node && 'note' in link.dataset) visit = { file: current.file, pos: from, node, top: node.getBoundingClientRect().top };
}
// 각주 번호를 누르면 읽던 자리에서 내용을 보이고, 원하면 그 자리로 간다(PDF의 참고문헌 미리보기와 같은 모양).
function showNote(marker, parts, link) {
  const li = el('li'), b = el('button');
  b.type = 'button';
  b.append(...parts.map((t) => el('span', 'quote', t)), el('small', null, '각주 위치로 이동'));
  b.addEventListener('click', () => { $('list').close(); travel(link).catch(console.error); });
  li.append(b);
  openList(marker ? `각주 ${marker}` : '각주', [li]);
}
// 주석을 읽는 동안 다시 눌린 것은 버린다. 겹치면 '이전 위치로'가 주석 자리를 가리키게 된다.
let followPending = false;
const follow = async (e, link = e.target.closest?.('[data-go]')) => {
  if (!link || !open?.book || followPending) return;
  followPending = true;
  try {
    await followLink(link);
  } finally {
    followPending = false;
  }
};
async function followLink(link) {
  if ('note' in link.dataset) {
    const current = open, [chapter, ...anchor] = link.dataset.go.split('#');
    const text = link.textContent.normalize('NFKC').trim().replace(/^[\[(]+|[\])]+$/g, '').replace(/^(각?주|註)\s*/, '').trim();
    const marker = text.length <= 6 ? text : '';
    const parts = await current.book.note(Number(chapter), anchor.join('#'), marker, link.dataset.note === 'ref')
      .catch((err) => { console.error(err); return null; });
    if (open !== current || !reading() || document.querySelector('dialog[open]')) return;
    if (parts) return showNote(marker, parts, link);
  }
  await travel(link);
}
$('content').addEventListener('click', follow);
$('content').addEventListener('keydown', (e) => { if (e.key === 'Enter') follow(e); });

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
    if (reader.pages) return !!node && reader.pages.visible(node);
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

// PDF 쪽의 소제목, 없으면 첫 줄. 스캔한 쪽은 글자 인식을 시작하지 않고 비워 둔다.
async function pageLead(current, num) {
  await (current.ready ??= current.doc.prepare().catch((e) => { current.ready = null; throw e; }));
  if ((await current.doc.raw(num, false)).scan) return '';
  const blocks = await current.doc.page(num);
  const pick = blocks.find((b) => b.type === 'heading') ?? blocks.find((b) => b.type === 'p' && !b.small);
  return unmark(pick?.runs.map((r) => r.text).join('') ?? '').replace(/\s+/g, ' ').trim().slice(0, 50);
}

// 주석 자리를 화면 위에서 조금 내려온 곳에 보인다.
const showRange = (range) => (open.reader.pages ? open.reader.pages.reveal(range)
  : window.scrollBy(0, range.getBoundingClientRect().top - landing() - window.innerHeight * 0.25));
async function goNote(n) {
  const current = open;
  if (!current?.reader) return;
  chrome.jumped();
  if (current.book) {
    await current.reader.show(n.page);
    if (open !== current) return;
    const range = notes.rangeOf(n);
    if (range) showRange(range);
    clearStart();
    return showPageNumber();
  }
  // 리플로우에서 그 자리를 보여 줄 수 있으면 화면을 바꾸지 않는다.
  if (!current.reader.original && (n.kind !== 'memo' || n.at)) {
    await current.reader.show(n.at?.page ?? n.page);
    const range = notes.rangeOf(n);
    if (range) {
      showRange(range);
      clearStart();
      return showPageNumber();
    }
  }
  await toOriginal();
  await jump(n.page);
  aimed = { note: n, until: performance.now() + 3000 };
  scrollToNote(n);
}

// 쪽 안에서 주석이 있는 높이로 옮긴다. 단 맞춤에서는 주석이 보이는 영역의 종이를 고른다.
let aimed = null; // 방금 옮겨 간 주석. 곧이어 화면이 돌아가면 다시 맞춘다.
function scrollToNote(n) {
  for (const paper of open?.reader?.section(n.page)?.querySelectorAll('.paper') ?? []) {
    const at = paper.querySelector('.mark') && notes.showing(paper, n);
    if (!at) continue;
    window.scrollBy(0, paper.getBoundingClientRect().top + at.top * paper.clientHeight - landing() - window.innerHeight * 0.25);
    return paging.reveal(paper.getBoundingClientRect().top + at.top * paper.clientHeight);
  }
}

function openList(title, rows, empty) {
  $('list-title').textContent = title;
  $('list-items').replaceChildren(...(rows.length ? rows : [el('p', 'hint', empty)]));
  $('list').showModal();
}
const openNotes = () => openList('주석', notes.notes().map((n) => toc.noteRow(n, `${n.page}쪽`, () => {
  $('list').close();
  remember();
  goNote(n).catch(console.error);
})), '아직 주석이 없습니다. 글자를 길게 눌러 선택해 보세요.');

// 내보내기 창: 만드는 동안 진행을 보이고, 끝나면 저장과 보내기 버튼을 내놓는다.
let exported = null, making = 0;
// more.size(blob)는 파일 크기를 보일 때, more.used()는 보내거나 저장했을 때 부른다.
async function offer(name, make, more = {}) {
  const mine = ++making;
  const stopped = () => mine !== making || !$('export').open;
  const say = (text) => { if (!stopped()) $('export-name').textContent = text; };
  $('export-share').hidden = $('export-save').hidden = true;
  $('export-size').textContent = '';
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
    $('export-size').textContent = more.size?.(made) ?? '';
    $('export-save').hidden = false;
    $('export-share').hidden = !(android || navigator.canShare?.({ files: [made] }));
    // 창이 열려 있으면 아래 알림이 가려져 창 안에 적는다.
    const size = $('export-size').textContent;
    const tell = (text) => { if (mine === making) $('export-size').textContent = text; };
    const failed = (e) => {
      if (e.name === 'AbortError') return;
      console.error(e);
      tell('내보내지 못했습니다. 저장 공간을 확인하세요.');
    };
    const hand = async (share) => {
      if (made.size > 3e7) tell('파일을 준비하는 중…');
      if (await exportFile(made, share, more.used)) tell(size);
      else tell('파일을 준비하는 중…');
    };
    $('export-share').onclick = () => (android ? hand(true) : navigator.share({ files: [made] }).then(() => more.used?.())).catch(failed);
    // APK의 WebView는 링크 내려받기를 지원하지 않아 저장 창을 직접 연다.
    $('export-save').onclick = android ? (e) => { e.preventDefault(); hand(false).catch(failed); } : () => more.used?.();
  } catch (e) {
    console.error(e);
    say(e.name === 'PasswordException' || /encrypted|password/i.test(e.message) ? '암호가 걸린 PDF에는 주석을 넣을 수 없습니다.' : `내보낼 수 없습니다. ${reason(e)}`.trim());
  }
}

// 인용한 글과 메모를 글 파일로. EPUB은 장 이름, PDF는 쪽 번호를 적는다.
function exportText() {
  const current = open;
  if (!current.file.notes?.length) return openList('내보내기', [], '내보낼 주석이 없습니다.');
  const title = titleOf(current);
  return offer(`${baseName(current.file)}_주석.txt`, async () => {
    const body = notes.asText((n) => (current.book ? current.book.label(n.page) : `${n.page}쪽`));
    return new Blob([`${title}\n주석 ${notes.notes().length}개, ${new Date().toLocaleDateString('ko-KR')}\n\n${body}\n`], { type: 'text/plain;charset=utf-8' });
  });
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
  ocr.reask(current.doc.pdf);
  return offer(`${baseName(current.file)}.epub`, async (say, stopped) => {
    say('문서를 분석하는 중…');
    await (current.ready ??= current.doc.prepare().catch((e) => { current.ready = null; throw e; }));
    return makeEpub(current.doc, baseName(current.file),
      (num) => say(`EPUB을 만드는 중… ${num} / ${current.file.pages}쪽 (닫으면 그만둡니다)`),
      () => stopped() || open !== current);
  });
}

// ── 더보기 ──
async function openMore() {
  const current = open;
  if (!current) return;
  const book = current.book, original = current.reader?.original ?? true;
  $('info-name').textContent = book ? '책 정보' : '문서 정보';
  $('info-text').textContent = book ? [titleOf(current), book.creator].filter(Boolean).join(', ') : `${titleOf(current)}, ${current.file.pages}쪽`;
  $('m-invert').hidden = Boolean(book) || !original;
  $('m-awake').hidden = !book;
  setSwitch($('invert'), app.invert);
  setSwitch($('awake'), app.awake);
  // EPUB은 원형 버튼이 책갈피이고, 쪽 번호와 PDF 주석이 없다.
  for (const id of ['m-mark', 'm-memo', 'm-notes', 'm-export', 'm-epub']) $(id).hidden = Boolean(book);
  const marked = marksHere().length > 0;
  $('mark-name').textContent = marked ? '책갈피 해제' : original ? '이 쪽에 책갈피 추가' : '이 위치에 책갈피 추가';
  $('mark-icon').setAttribute('href', marked ? '#i-bookmark-on' : '#i-bookmark');
  $('m-ocr').hidden = true;
  $('more').showModal();
  const num = current.reader?.anchor().page;
  if (!current.reader?.original) return;
  const scan = await ocr.isScan(current.doc.pdf, pdfjs, num).catch(() => false);
  if (scan && open === current) $('m-ocr').hidden = Boolean(await ocr.cached(current.doc.pdf, num));
}

// 원래 파일을 다른 앱으로 보낸다. 보낼 수 없는 브라우저에서는 저장 창을 연다.
async function share() {
  const current = open;
  const blob = await store.data(current.file.id);
  const file = new File([blob], current.file.name, { type: current.book ? 'application/epub+zip' : 'application/pdf' });
  if (android) return exportFile(file, true).then((started) => { if (!started) toast('파일을 준비하는 중…'); });
  if (!navigator.canShare?.({ files: [file] })) return offer(file.name, async () => file);
  await navigator.share({ files: [file] }).catch((e) => { if (e.name !== 'AbortError') throw e; });
}

const fromMenu = (id, action) => $(id).addEventListener('click', () => { $('more').close(); if (open) action(); });
fromMenu('m-share', () => share().catch((e) => { console.error(e); toast('공유하지 못했습니다.'); }));
fromMenu('m-mark', toggleBookmark);
fromMenu('m-memo', () => notes.setPlacing(true));
fromMenu('m-notes', openNotes);
fromMenu('m-export', exportNotes);
fromMenu('m-text', exportText);
fromMenu('m-epub', exportEpub);
// 원본 화면에서 스캔한 쪽의 글자를 고를 수 있게 인식한다.
fromMenu('m-ocr', () => {
  const current = open;
  ocr.permit(current.doc.pdf);
  ocr.read(current.doc.pdf, current.reader.anchor().page).catch((e) => {
    if (e.message === 'cancelled') return;
    console.error(e);
    if (open === current) toast('글자를 인식하지 못했습니다. 인터넷 연결을 확인하세요.');
  });
});
$('invert').addEventListener('click', () => {
  setApp({ invert: !isOn($('invert')) });
  setSwitch($('invert'), app.invert);
  $('content').classList.toggle('invert', app.invert && !!open?.reader?.original);
});
$('awake').addEventListener('click', () => {
  setApp({ awake: !isOn($('awake')) });
  setSwitch($('awake'), app.awake);
  poke();
});

// ── 화면 맞춤 (PDF 원본) ──
// 화면 방향 잡기('landscape', 'portrait', 풀기는 null). 할 수 없는 곳(설치하지 않은 브라우저 등)에서는 false를 돌려준다.
async function lockScreen(way) {
  if (android) {
    if (way === 'portrait') android.portrait?.();
    else android.landscape?.(way === 'landscape');
    return true;
  }
  if (!way) {
    window.screen.orientation?.unlock?.();
    return true;
  }
  try {
    await window.screen.orientation.lock(`${way}-primary`);
    return true;
  } catch {
    return false;
  }
}
function paintFit() {
  setSwitch($('trim'), app.trim);
  // 가로 화면과 단 맞춤은 늘 여백을 자르고 폭에 맞춘다. 그동안에는 고를 것이 없다.
  const column = !!open?.file.view?.column && root.classList.contains('pdf-view');
  $('trim').closest('.row').hidden = column || sideNow();
  $('fit-mode').closest('.row').hidden = column;
  for (const b of $('flip-original').children) b.setAttribute('aria-pressed', String(b.dataset.value === app.flip));
  for (const b of $('fit-mode').children) b.setAttribute('aria-pressed', String(b.dataset.value === app.fit));
}
$('trim').addEventListener('click', () => {
  const pos = open?.reader?.anchor();
  setApp({ trim: !isOn($('trim')) });
  paintFit();
  if (pos) rebuild(pos);
});
$('flip-original').addEventListener('click', (e) => {
  const value = e.target.dataset.value;
  if (!value || value === app.flip) return;
  setApp({ flip: value });
  viewsheet.paintControls();
  paintFit();
  paging.set(value === 'page');
});
$('fit-mode').addEventListener('click', (e) => {
  const value = e.target.dataset.value;
  if (!value || value === app.fit) return;
  const pos = open?.reader?.anchor();
  setApp({ fit: value });
  paintFit();
  $('content').classList.toggle('fit-page', value === 'page');
  if (pos) relayout(pos);
});

// 표시를 누르는 처리는 chrome보다 먼저 등록한다. 눌렀으면 쪽을 넘기지 않는다.
initPress();
notes.initNotes(() => open?.doc?.pdf, (state) => {
  if (state) chrome.setFace(state);
  else if (search.active()) search.restore(); // 검색 결과를 보던 중이면 그 막대로 돌아간다.
  else chrome.setFace('base');
});

// ── 참고문헌 미리보기 ──
// 항목으로 옮겨 간다. 같은 글로 시작하는 문단을 화면 위쪽에 둔다.
async function goReference(found) {
  remember();
  await jump(found.page);
  const head = found.text.slice(0, 30);
  const node = [...open.reader?.section(found.page).querySelectorAll('p') ?? []].find((p) => unmark(p.textContent).replace(/\s+/g, ' ').includes(head));
  if (node) showRange(node);
  showPageNumber();
}
async function showReferences(cite) {
  const current = open;
  const slow = setTimeout(() => toast('참고문헌을 찾는 중…', 0), 300);
  let found;
  try {
    found = await refs.find(current.doc, cite);
  } finally {
    clearTimeout(slow);
    if ($('toast').textContent === '참고문헌을 찾는 중…') toast('');
  }
  if (open !== current || !reading() || !current.reader || current.reader.original || document.querySelector('dialog[open]')) return;
  openList(`참고문헌 ${cite}`, found.map((f) => {
    const li = el('li'), b = el('button');
    b.type = 'button';
    b.append(el('span', 'quote', f.text), el('small', null, `${f.page}쪽 · 누르면 그 자리로`));
    b.addEventListener('click', () => { $('list').close(); goReference(f).catch(console.error); });
    li.append(b);
    return li;
  }), '참고문헌 목록에서 이 번호를 찾지 못했습니다.');
}
$('content').addEventListener('click', (e) => {
  const cite = e.target.closest?.('.cite');
  if (!cite || e.defaultPrevented || !open?.doc || !window.getSelection().isCollapsed) return;
  e.preventDefault(); // 막대를 바꾸거나 쪽을 넘기지 않는다.
  showReferences(cite.textContent).catch(console.error);
});

// ── 본문의 '그림 3', 'Table 2' ──
let asked = 0;
$('content').addEventListener('click', (e) => {
  const ref = e.target.closest?.('.figref.on');
  if (!ref || e.defaultPrevented || !open?.doc || !window.getSelection().isCollapsed) return;
  e.preventDefault(); // 막대를 바꾸거나 쪽을 넘기지 않는다.
  showFigure(ref.textContent).catch((err) => {
    console.error(err);
    toast('그림을 보이지 못했습니다.');
  });
});
async function showFigure(ref) {
  const current = open, mine = ++asked;
  const gone = () => mine !== asked || open !== current || !reading() || !current.reader || current.reader.original;
  const slow = setTimeout(() => toast('그림을 찾는 중…', 0), 300);
  const urls = [];
  let found, node;
  try {
    found = await figures.find(current.doc, ref);
    if (found && !gone()) node = await previewNode(current.doc, found.page, found.block, urls, view);
  } finally {
    clearTimeout(slow);
    if ($('toast').textContent === '그림을 찾는 중…') toast('');
  }
  const free = () => urls.forEach((u) => URL.revokeObjectURL(u));
  if (!node || gone() || document.querySelector('dialog[open]')) return free();
  $('figure-title').textContent = ref;
  $('figure-body').replaceChildren(node);
  $('figure-caption').textContent = found.block ? found.caption : `${found.caption}${found.caption ? ' ' : ''}(설명이 있는 쪽 전체입니다.)`;
  $('figure-go').textContent = `${found.page}쪽으로 이동`;
  // 표는 제 것의 '표 전체 보기'와 겹치지 않게 '크게 보기' 하나만 둔다.
  $('figure-big').onclick = () => (node.matches('img') ? zoomable(node) : openViewer(node.querySelector('table').cloneNode(true), true));
  $('figure-go').onclick = () => {
    $('figure').close();
    goReference({ page: found.page, text: found.caption || ref }).catch(console.error);
  };
  $('figure').showModal();
  $('figure').addEventListener('close', free, { once: true });
}
// ── 원본 쪽을 두 번 두드려 크게 보기 (슬라이드의 작은 글씨) ──
let tapped = null;
$('content').addEventListener('click', (e) => {
  const paper = e.target.closest?.('.paper'), before = tapped;
  tapped = null;
  if (!paper || e.defaultPrevented || !open?.doc || e.pointerType === 'mouse' || !window.getSelection().isCollapsed) return;
  // 쪽 넘김의 좌우는 넘기는 자리다.
  if (paging.paged() && (e.clientX < window.innerWidth * 0.3 || e.clientX > window.innerWidth * 0.7)) return;
  if (!before || before.paper !== paper || e.timeStamp - before.time > 350 || Math.hypot(e.clientX - before.x, e.clientY - before.y) > 32) {
    tapped = { paper, time: e.timeStamp, x: e.clientX, y: e.clientY, bars: chrome.barsShown() };
    return;
  }
  e.preventDefault();
  chrome.setBars(before.bars); // 첫 번째 누르기가 바꾼 막대를 되돌린다.
  enlargePaper(open.doc.pdf, paper, e.clientX, e.clientY).catch(console.error);
});

paging.init({
  top,
  pages: () => open?.reader?.pages,
  jumped: chrome.jumped,
  // EPUB은 넘겨도 스크롤이 생기지 않아 여기서 화면을 켜 둔다.
  turned: () => { chrome.setBars(false); showPageNumber(); poke(); },
  turning: () => { under = false; },
  light: {
    // 브라우저의 원본 화면은 밝기를 바꾸지 않는다.
    enabled: () => app.swipeLight && (!!android || !$('content').matches('.pages')),
    range: viewsheet.lightRange,
    set: viewsheet.lightTo,
  },
});

// 각주 번호는 작아서, 번호 둘레(가로세로 32px)의 누름도 번호로 받는다. 링크, 표시, 그림처럼
// 다른 것이 받는 누름은 건드리지 않게 본문의 누르기 처리 가운데 마지막에 둔다.
const NOTE_REACH = 32;
let chosen = false; // 누르기 전에 고른 글이 있었는가. 그 누름은 고르기를 푸는 것이다.
$('content').addEventListener('pointerdown', () => { chosen = !window.getSelection().isCollapsed; });
$('content').addEventListener('click', (e) => {
  if (!open?.book || e.defaultPrevented || e.turns || !e.clientX || chosen || !window.getSelection().isCollapsed) return;
  if (e.target.closest('a, button, input, textarea, figure, img, svg, .shrunk, [data-go]')) return;
  let link = null, best = Infinity;
  for (const note of (e.target.closest('section') ?? $('content')).querySelectorAll('[data-note]')) {
    // 줄이 바뀐 링크는 줄마다 따로 잰다. 전체를 감싼 네모에는 본문 글자도 들어간다.
    for (const r of note.getClientRects()) {
      const dx = Math.abs(e.clientX - (r.left + r.right) / 2), dy = Math.abs(e.clientY - (r.top + r.bottom) / 2);
      if (dx > Math.max(r.width, NOTE_REACH) / 2 || dy > Math.max(r.height, NOTE_REACH) / 2) continue;
      // 번호가 붙어 있으면 누른 곳에 더 가까운 것
      const gap = Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right), Math.max(r.top - e.clientY, 0, e.clientY - r.bottom));
      if (gap < best) [link, best] = [note, gap];
    }
  }
  if (!link) return;
  e.preventDefault(); // 막대를 바꾸거나 쪽을 넘기지 않는다.
  follow(e, link);
});
chrome.init({
  column: toggleColumn,
  landscape: toggleLandscape,
  toc: () => toc.show().catch(console.error),
  search: () => search.show(),
  view: viewsheet.show,
  fit: () => { paintFit(); viewsheet.paintControls(); $('fit').showModal(); },
  more: () => openMore().catch(console.error),
  toggle: toggleMode,
  // '둘 다 다음'이면 왼쪽을 눌러도 다음 쪽이다.
  turn: (d) => paging.turn(app.tap === 'next' ? 1 : d),
  turnable: () => paging.turnable(),
  bookmark: toggleBookmark,
  previous: () => search.step(-1),
  next: () => search.step(1),
  endSearch: search.end,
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
    if (open.reader?.pages) open.reader.pages.seek(fraction); // 막대는 두어 이어서 옮길 수 있게 한다.
    else {
      const r = open.reader?.section(chapter).getBoundingClientRect();
      if (r) window.scrollBy(0, r.top + fraction * Math.max(0, r.height - window.innerHeight + top()) - landing());
      clearStart();
    }
    showPageNumber();
  },
});
ocr.onProgress((state) => {
  ocrPage = state?.page ?? null;
  if (state) ocrText.textContent = `${state.page}쪽 글자를 읽는 중…`;
  placeProgress();
});
const ocrLine = el('span', 'ocr-line'), ocrText = el('span'), ocrStop = el('button', null, '그만두기');
ocrStop.type = 'button';
ocrStop.addEventListener('click', () => ocr.halt());
ocrLine.append(ocrText, ocrStop);
let ocrPage = null;
// 모달 시트 뒤의 표시는 눌리지 않는다. 검색이나 내보내기 시트가 열려 있으면 그 안에 보인다.
function placeProgress() {
  if (ocrPage === null) return ocrLine.remove();
  const inside = [$('find-status'), $('export-name')].find((n) => n.closest('dialog').open);
  const home = inside ?? $('busy');
  ocrStop.className = inside ? 'chip' : '';
  if (ocrLine.parentNode !== home) home.append(ocrLine);
}
// 시트를 열고 닫거나 시트의 글이 바뀌면 다시 놓는다.
const sheets = new MutationObserver(placeProgress);
for (const id of ['find', 'export']) sheets.observe($(id), { attributes: true, attributeFilter: ['open'], childList: true, subtree: true });
// 원본으로 둔 쪽의 글자를 뒤늦게 읽으면 리플로우를 다시 만든다.
ocr.onResult((pdf, num) => {
  if (open?.doc?.pdf !== pdf) return;
  fulltext.forget(open.file.id).catch(console.error); // 서재 검색의 글을 다시 뽑게 한다.
  if (open.reader && !open.reader.original) open.reader.redraw(num);
});
// 글자 인식은 시작하기 전에 묻는다.
ocr.onAsk(() => new Promise((resolve) => {
  if (!reading()) return resolve(null); // 이미 문서를 나갔다. 다음에 다시 묻는다.
  const box = $('ocr-ask');
  $('ocr-ask-note').textContent = `이 기기 안에서만 처리하고, 쪽마다 시간이 걸립니다.${android ? '' : ' 처음에는 인식 파일 약 50MB를 받습니다.'}`;
  box.returnValue = '';
  box.addEventListener('close', () => resolve(box.returnValue === 'yes'), { once: true });
  if (!box.open) box.showModal();
}));
$('goto-form').addEventListener('submit', () => { remember(); jump(Number($('goto-page').value) || 1); });
$('zoom-close').addEventListener('click', () => $('zoom').close());
$('zoom-color').addEventListener('click', () => $('zoom-color').setAttribute('aria-pressed', String($('zoom').classList.toggle('true-color'))));
for (const id of ['more', 'fit', 'list', 'goto', 'note', 'export', 'ocr-ask', 'figure', 'password']) sheet($(id));
// 볼륨키로 넘기기. 스크롤 방식에서는 한 화면쯤 옮긴다.
function turnKey(direction) {
  if (!reading() || !open?.reader || document.querySelector('dialog[open]')) return;
  $('offer').classList.remove('fresh');
  if (paging.turn(direction) || paging.paged()) return;
  chrome.jumped();
  chrome.setBars(false);
  window.scrollBy(0, direction * window.innerHeight * 0.85);
}
viewsheet.init({ open: () => open, reading, relayout, rebuild, turnKey });
search.init({ open: () => open, pdfjs, top: landing, jump, reveal: paging.reveal, uncover, position: showPageNumber, remember });
toc.init({
  pdfjs,
  open: () => open,
  sections: (current, list) => { current.sections = list; if (open === current && current.reader) paintWhere(); },
  jump: (page) => { remember(); jump(page); },
  chapter: (chapter, anchor) => { remember(); goChapter(chapter, anchor); },
  async bookmark(b) {
    const current = open;
    remember();
    chrome.jumped();
    await current.reader?.goTo(b);
    if (open !== current) return;
    clearStart();
    showPageNumber();
  },
  add: () => { addBookmark(open); paintPosition(); },
  lead: (num) => pageLead(open, num),
  remove: (b) => { editBookmarks(open, (all) => all.filter((x) => x.id !== b.id)); paintPosition(); },
  note: (n) => { remember(); goNote(n).catch(console.error); },
});
applySettings();
onSystemTheme(applySettings);
initAwake(() => reading() && !(open?.book && !app.awake));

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

covers.init(PDF, library.covered);
fulltext.init(PDF);
library.init({
  // find가 있으면 연 뒤에 그 말을 찾는다(서재의 본문 검색에서 열 때).
  async open(id, find) {
    if (await openFile(id) === 'ok' && find && reading() && open?.file.id === id) search.show(find);
  },
  changed: applySettings,
  offer,
  release: closeFile,
  busy: () => loading > 0,
  // 서재에서 고친 것은 열어 둔 문서에도 반영해야 나중의 저장이 되돌리지 않는다.
  async edit(id, patch) {
    // 읽던 곳을 지웠으면 열어 둔 화면도 닫는다. 그러지 않으면 그 화면의 자리에서 다시 열린다.
    if (open?.file.id === id && 'pos' in patch) await closeFile();
    if (open?.file.id === id) {
      Object.assign(open.file, patch);
      for (const key of Object.keys(patch)) if (patch[key] === undefined) delete open.file[key];
    }
    await store.edit(id, patch);
  },
  async remove(file) {
    turn++; // 여는 중이던 것은 그만둔다.
    status('');
    if (open?.file.id === file.id) await closeFile();
    await store.remove(file.id);
    if (file.fingerprint) await ocr.forget(file.fingerprint);
  },
});

// 웹에서는 브라우저가 자료를 지울 수 있다. 보존을 허락받지 못한 채 한 달 넘게 백업하지 않았으면 백업을 권한다.
const MONTH = 30 * 24 * 3600 * 1000;
async function remindBackup() {
  if (android || !navigator.storage?.persisted || await navigator.storage.persisted()) return;
  if (!(await store.list()).some((f) => f.notes?.length || f.bookmarks?.length)) return;
  const since = Math.max(app.backedUp, app.reminded);
  if (since && Date.now() - since < MONTH) return;
  setApp({ reminded: Date.now() }); // 백업한 적이 없으면 지금부터 센다.
  if (since) toast('브라우저가 이 앱의 자료를 지울 수 있습니다. 설정에서 백업을 만들어 두세요.', 8000);
}

async function start() {
  history.scrollRestoration = 'manual';
  history.replaceState(null, '', location.pathname);
  // 마지막으로 읽은 문서의 칸에서 시작한다.
  const [last] = await store.list();
  setApp({ libFilter: last && library.isEpub(last) ? 'epub' : 'pdf' });
  await library.show('home');
  // 안드로이드가 앱을 내렸다가 다시 만든 것이면 읽던 문서를 다시 연다.
  const again = android?.restored?.() ? Number(localStorage.getItem(READING)) : 0;
  if (again && await store.get(again)) await openFile(again);
  const skipped = [];
  for (const s of await store.inbox()) {
    if (s.tries >= 2) {
      await store.removeInbox(s.key);
      skipped.push(s.name);
      continue;
    }
    await store.tryInbox(s.key).catch(console.error);
    await addFile(s.blob, s.name, () => store.removeInbox(s.key), () => store.untryInbox(s.key));
  }
  await onIncoming(addFile, (name) => skipped.push(name));
  if (skipped.length) toast(`두 번 열지 못해 건너뛰었습니다. 파일이 너무 클 수 있습니다: ${skipped.join(', ')}`, 8000);
  else await remindBackup();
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
