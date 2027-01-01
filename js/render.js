// 블록 목록을 화면 요소로 바꾼다. PDF에서 온 글은 textContent로만 넣는다.
import { placeCells, pinsSecondColumn } from './reflow/pin.js';
import { createPaper, createParts } from './page.js';
import { tone } from './tone.js';
import { fallbackReason } from './reflow/layout.js';
import { REF, isCaption } from './figures.js';
import * as ocr from './ocr/index.js';
import { toast } from './ui.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// 참고문헌 번호: [3], [2, 5], [7–9]
const CITE = /(\[\d{1,3}(?:\s*[,–—-]\s*\d{1,3})*\])/;

// '그림 3'처럼 가리키는 말을 감싼다. 설명이 있는 번호만 나중에 누를 수 있게 표시한다(figures.js).
const figureRefs = (text) => text.split(REF).map((s, i) => (i % 2 ? el('span', 'figref', s) : document.createTextNode(s)));

// cite면 [n]을 눌러 참고문헌을, refs면 '그림 3'을 눌러 그림을 볼 수 있게 감싼다. 글자는 그대로라 주석 위치는 달라지지 않는다.
function fillRuns(node, runs, cite = false, refs = false) {
  for (const r of runs) {
    const plain = (s) => (refs ? figureRefs(s) : [document.createTextNode(s)]);
    const parts = r.sup ? [el('sup', null, r.text.trim())] : r.sub ? [el('sub', null, r.text.trim())]
      : (cite ? r.text.split(CITE) : [r.text]).flatMap((s, i) => (i % 2 ? [el('span', 'cite', s)] : plain(s))).filter((n) => n.textContent);
    if (r.bold && r.text.trim()) {
      const strong = el('b');
      strong.append(...parts);
      node.append(strong);
    } else node.append(...parts);
  }
  return node;
}

export async function renderPage(pdf, num, targetWidth) {
  const page = await pdf.getPage(num);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(4, targetWidth / base.width);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  // 'print' 방식은 화면이 가려져 있어도 멈추지 않고 그린다.
  await page.render({ canvas, viewport, intent: 'print' }).promise;
  page.cleanup();
  return { canvas, scale };
}

// 그림 주소는 urls에 모아 두었다가 그 쪽을 화면에서 내릴 때 함께 버린다.
const toUrl = (canvas, urls) => new Promise((res, rej) => canvas.toBlob((b) => {
  if (!b) return rej(new Error('그림을 만들지 못했습니다.')); // 메모리가 모자랄 때
  const url = URL.createObjectURL(b);
  urls.push(url);
  res(url);
}, 'image/png'));

// 확대 창에서 내용의 크기. 그림은 창 폭의 몇 배인지, 표는 zoom 값이다.
const scaleOf = (node) => (node.matches('img') ? node.offsetWidth / document.getElementById('zoom-body').clientWidth : Number(node.style.zoom) || 1);
function resize(node, k) {
  if (node.matches('img')) node.style.width = `${k * 100}%`;
  else node.style.zoom = k;
}

// 두 손가락 확대는 화면이 아니라 내용만 키운다. 화면을 키우면 닫기 단추가 함께 밀려난다.
const MOST = 6;
function pinch(dialog, body) {
  let from = null; // { node, distance, k, fx, fy }
  const fingers = ([a, b]) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) });
  dialog.addEventListener('touchstart', (e) => {
    const node = body.firstElementChild;
    if (!node || e.touches.length !== 2) return void (from = null);
    const now = fingers(e.touches), r = node.getBoundingClientRect();
    from = { node, distance: now.distance || 1, k: scaleOf(node), fx: (now.x - r.left) / r.width, fy: (now.y - r.top) / r.height };
  }, { passive: true });
  dialog.addEventListener('touchmove', (e) => {
    if (!from || e.touches.length !== 2) return;
    e.preventDefault();
    const now = fingers(e.touches);
    resize(from.node, Math.min(MOST, Math.max(1, (from.k * now.distance) / from.distance)));
    // 처음 손가락 사이에 있던 곳이 손가락을 따라가게 민다.
    const r = from.node.getBoundingClientRect();
    body.scrollBy(r.left + from.fx * r.width - now.x, r.top + from.fy * r.height - now.y);
  }, { passive: false });
  for (const type of ['touchend', 'touchcancel']) dialog.addEventListener(type, () => { from = null; });
  for (const type of ['resize', 'scroll']) window.visualViewport?.addEventListener(type, () => { if (dialog.open) fitScreen(dialog); });
}

// 읽는 화면을 키운 채로 열면 창과 닫기 단추가 화면 밖에 놓인다. 지금 보이는 곳에 맞춘다.
function fitScreen(dialog) {
  const v = window.visualViewport, s = v?.scale ?? 1;
  Object.assign(dialog.style, s > 1.01
    ? { left: `${v.offsetLeft}px`, top: `${v.offsetTop}px`, width: `${v.width * s}px`, height: `${v.height * s}px`, transformOrigin: '0 0', transform: `scale(${1 / s})` }
    : { left: '', top: '', width: '', height: '', transformOrigin: '', transform: '' });
}

// 확대 창의 그림을 화면 폭의 k배와 1배 사이에서 누를 때마다 바꾼다. 화면보다 낮으면 가운데에 놓인다(css).
// k는 그림이 화면 높이를 채우는 배율을 받아 정한다.
function enlarged(img, scale) {
  const body = document.getElementById('zoom-body');
  const k = scale(img.naturalWidth ? (body.clientHeight * img.naturalWidth) / (body.clientWidth * img.naturalHeight) : 1);
  const large = `${Math.round(k * 100)}%`;
  img.style.width = large;
  img.addEventListener('click', () => { img.style.width = img.style.width === '100%' ? large : '100%'; });
}

// fill이면 화면 높이를 채우도록 키워서 연다(원본 표).
export function zoomable(img, fill = false) {
  const big = el('img');
  big.src = img.src;
  big.alt = img.alt;
  if (img.dataset.tone) big.dataset.tone = img.dataset.tone;
  openViewer(big);
  if (fill) enlarged(big, (k) => Math.max(1.6, Math.min(3, k)));
  else big.addEventListener('click', () => resize(big, scaleOf(big) > 1.01 ? 1 : 2.5));
}

// 원본 쪽을 크게 다시 그려, 누른 자리가 가운데에 오게 연다.
export async function enlargePaper(pdf, paper, x, y) {
  const r = paper.getBoundingClientRect();
  const fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
  // 화면의 쪽이 뒤집혀(색 반전, 어두운 본문) 있으면 크게 본 것도 같게 한다.
  const inverted = getComputedStyle(paper.querySelector('canvas')).filter !== 'none';
  const { canvas } = await renderPage(pdf, Number(paper.dataset.page), 2600);
  const urls = [];
  const img = el('img');
  img.alt = `원본 ${paper.dataset.page}쪽`;
  if (inverted) tone(canvas, img);
  img.src = await toUrl(canvas, urls);
  canvas.width = canvas.height = 0;
  await img.decode().catch(() => {});
  // 그사이 문서를 나갔으면 띄우지 않는다.
  if (!paper.getClientRects().length) return urls.forEach((u) => URL.revokeObjectURL(u));
  openViewer(img);
  enlarged(img, (k) => Math.max(2, Math.min(3, k)));
  const body = document.getElementById('zoom-body');
  body.scrollTo(fx * img.clientWidth - body.clientWidth / 2, fy * img.clientHeight + img.offsetTop - body.offsetTop - body.clientHeight / 2);
  document.getElementById('zoom').addEventListener('close', () => urls.forEach((u) => URL.revokeObjectURL(u)), { once: true });
}

// 그림 확대와 표 전체 보기가 함께 쓰는 전체 화면 창.
export function openViewer(node, sheet = false) {
  const dialog = document.getElementById('zoom');
  const body = document.getElementById('zoom-body');
  dialog.classList.toggle('sheet', sheet);
  dialog.classList.remove('true-color');
  document.getElementById('zoom-color').setAttribute('aria-pressed', 'false');
  body.replaceChildren(node);
  if (!dialog.dataset.ready) {
    dialog.dataset.ready = '1';
    dialog.tabIndex = -1;
    pinch(dialog, body);
  }
  dialog.showModal();
  dialog.focus({ preventScroll: true }); // 닫기 단추에 초점 테두리가 생기지 않게 창이 초점을 받는다.
  fitScreen(dialog);
  body.scrollTo(0, 0);
  // 머리행이 여러 줄이면 앞 줄 높이만큼 내려서 고정한다. 창이 열려 있어야 높이를 잴 수 있다.
  const head = node.querySelector('.r0')?.parentElement.offsetTop; // 표 제목이 있으면 그 높이는 뺀다.
  for (const td of node.querySelectorAll('.r0')) td.style.top = `${td.parentElement.offsetTop - head}px`;
  pinSecondColumn(node, body.clientWidth);
}

// 둘째 열은 첫 열 바로 옆에 고정한다. 두 열이 화면을 너무 가리면 첫 열만 남긴다.
function pinSecondColumn(table, width) {
  const first = table.querySelector('.c0'), second = table.querySelectorAll('.c1');
  if (!first || !second.length) return;
  const wide = first.offsetWidth + Math.max(...[...second].map((td) => td.offsetWidth)) > width * 0.65;
  for (const td of second) {
    if (wide) td.classList.remove('c1');
    else td.style.left = `${first.offsetWidth}px`;
  }
}

// 글이 긴 칸일수록 넓게 잡아 표가 아래로 길어지지 않게 한다.
const cellWidth = (n) => (n > 60 ? '16em' : n > 30 ? '12em' : n > 12 ? '8.5em' : n > 4 ? '5.5em' : '3em');

function renderTable(rows, page) {
  const box = el('div', 'table-box');
  const scroll = el('div', 'table-scroll');
  const table = el('table');
  const columns = Math.max(...rows.map((r) => r.reduce((n, c) => n + (c.cs || 1), 0)));
  // 첫 줄의 칸이 아래로 합쳐져 있으면 그만큼이 머리행이다. 너무 크면 첫 줄만 고정한다.
  const span = Math.max(1, ...rows[0].map((c) => c.rs || 1));
  const headRows = span <= 3 && span < rows.length ? span : 1;
  const placed = placeCells(rows);
  const second = pinsSecondColumn(placed, headRows);
  placed.forEach((row, r) => {
    const tr = el('tr');
    for (const { cell, col, cs, rs } of row) {
      const td = fillRuns(el('td'), cell.runs);
      if (rs > 1) td.rowSpan = rs;
      if (cs > 1) td.colSpan = cs;
      else td.style.minWidth = cellWidth(td.textContent.length);
      // 빈칸 없는 짧은 값(계정명, 날짜, 단위)은 낱말 중간에서 줄을 바꾸지 않는다.
      if (/^\S{1,14}$/.test(td.textContent.trim())) td.classList.add('whole');
      if (r < headRows) td.classList.add('r0');
      if (col === 0 && cs * 2 <= columns) td.classList.add('c0');
      if (second && col === 1 && cs === 1) td.classList.add('c1');
      tr.append(td);
    }
    table.append(tr);
  });
  scroll.append(table);

  const more = el('button', 'chip table-more', '표 전체 보기');
  more.type = 'button';
  more.hidden = true;
  more.setAttribute('aria-label', `${page}쪽의 표 전체 보기`);
  more.addEventListener('click', () => openViewer(table.cloneNode(true), true));
  box.append(scroll, more);
  return box;
}

// 옆으로 넘치는 표는 첫 열을 고정한다. 첫 열이 화면을 너무 가리면 고정하지 않는다. 넘치는지를 돌려준다.
function pinColumn(scroll) {
  scroll.classList.remove('pinned');
  const wide = scroll.scrollWidth > scroll.clientWidth + 1;
  const first = wide && scroll.querySelector('.c0');
  if (first) {
    scroll.classList.add('pinned');
    if (first.offsetWidth > scroll.clientWidth * 0.45) scroll.classList.remove('pinned');
  }
  return wide;
}

// 화면 높이의 절반을 넘는 표는 접는다. 접혔거나 옆으로 넘치는 표에는 크게 보는 단추를 둔다.
// 화면에 붙인 뒤에 불러야 크기를 잴 수 있다.
export function foldTables(root) {
  for (const box of root.querySelectorAll('.table-box')) {
    const long = box.querySelector('table').offsetHeight > window.innerHeight * 0.5;
    box.classList.toggle('folded', long);
    const wide = pinColumn(box.querySelector('.table-scroll'));
    const more = box.querySelector('.table-more');
    more.hidden = !long && !wide;
    more.textContent = long ? '표 전체 보기' : '표 크게 보기';
  }
  for (const scroll of root.querySelectorAll('.book-table')) pinColumn(scroll);
}

// 건너뛰기로 한 쪽에서 마음을 바꿀 때.
function readButton(pdf, num) {
  const button = el('button', 'chip', '글자 인식');
  button.type = 'button';
  button.addEventListener('click', () => {
    ocr.permit(pdf);
    ocr.read(pdf, num).catch((e) => {
      if (e.message === 'cancelled') return;
      console.error(e);
      toast('글자를 인식하지 못했습니다. 인터넷 연결을 확인하세요.');
    });
  });
  return button;
}

// trim이면 쪽 둘레의 빈 곳을 화면 밖으로 내보낸다. data-top, data-span은 보이는 높이가 쪽의 어디부터 얼마인지다.
// 쪽에서 잘라 낸 부분만 화면 폭에 맞춘다.
function framed(paper) {
  const box = el('div', 'original');
  box.dataset.at = 0;
  const { width, height } = paper.viewport;
  const c = paper.crop;
  if (c) {
    box.dataset.crop = '';
    box.dataset.top = c.y;
    box.dataset.span = c.h;
    const tall = (c.w * width) / height; // 화면 폭을 1로 했을 때의 높이를 재는 값
    paper.style.width = `${100 / c.w}%`;
    paper.style.margin = `${(-c.y / tall) * 100}% 0 ${(-(1 - c.y - c.h) / tall) * 100}% ${(-c.x / c.w) * 100}%`;
  }
  box.style.setProperty('--ratio', c ? (c.w * width) / (c.h * height) : width / height);
  box.append(paper);
  return box;
}

export async function renderOriginal(pdf, num, urls, reason, trim = false) {
  const box = framed(await createPaper(pdf, num, trim));
  if (reason) box.prepend(el('div', 'note', `${reason}이라 원본을 표시합니다.`));
  return box;
}

// 단 맞춤: 영역마다 상자 하나. 읽는 순서대로 놓는다.
export async function renderParts(pdf, num, parts) {
  return (await createParts(pdf, num, parts)).map((paper) => {
    const box = framed(paper);
    box.dataset.side = paper.region.side;
    box.dataset.x = paper.region.x + paper.region.w / 2;
    return box;
  });
}

// 그려 둔 쪽에서 블록 자리만 잘라낸다.
export function cropOf({ canvas, scale }, b) {
  const x = Math.max(0, b.x0 * scale), y = Math.max(0, b.y0 * scale);
  const crop = document.createElement('canvas');
  crop.width = Math.max(1, Math.min(canvas.width - x, (b.x1 - b.x0) * scale));
  crop.height = Math.max(1, Math.min(canvas.height - y, (b.y1 - b.y0) * scale));
  crop.getContext('2d').drawImage(canvas, x, y, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return crop;
}

// '원본 표 보기': 누를 때 그 표 자리만 원본에서 잘라 크게 보인다.
function originalTable(pdf, num, b, urls) {
  const button = el('button', 'table-original', '원본 표 보기');
  button.type = 'button';
  let img = null;
  button.addEventListener('click', async () => {
    try {
      if (!img) {
        const rendered = await renderPage(pdf, num, 2600);
        const part = cropOf(rendered, b);
        rendered.canvas.width = rendered.canvas.height = 0;
        const made = el('img');
        tone(part, made);
        made.src = await toUrl(part, urls);
        made.alt = `${num}쪽의 원본 표`;
        await made.decode().catch(() => {});
        img = made;
      }
      zoomable(img, true);
    } catch (e) { console.error(e); }
  });
  return button;
}

// 시트에 띄울 그림이나 표. block이 없으면 그 쪽 전체를 그린다.
export async function previewNode(doc, num, block, urls, view = {}) {
  if (block?.type === 'table' && view.tables !== 'image') return renderTable(block.rows, num);
  const rendered = await renderPage(doc.pdf, num, block ? 1800 : 1200);
  const made = block ? cropOf(rendered, block) : rendered.canvas;
  const img = el('img');
  tone(made, img);
  img.src = await toUrl(made, urls);
  img.alt = block ? `${num}쪽의 ${block.type === 'table' || block.kind === 'table' ? '표' : '그림'}` : `원본 ${num}쪽`;
  rendered.canvas.width = rendered.canvas.height = 0;
  await img.decode().catch(() => {});
  return img;
}

// 한 쪽의 블록을 화면 요소 목록으로 만든다.
export async function renderBlocks(doc, num, urls, view = {}) {
  const blocks = await doc.page(num);
  const page = await doc.raw(num, false); // 쪽 크기만 쓴다
  const mark = el('div', 'page-mark', `${num}쪽`);
  mark.dataset.at = 0;
  const nodes = [mark];
  let rendered = null;

  for (const b of blocks) {
    let node;
    if (b.type === 'heading') node = fillRuns(el(`h${b.level}`), b.runs);
    else if (b.type === 'p') {
      node = fillRuns(el('p', [b.small && 'small', b.bullet && 'bullet'].filter(Boolean).join(' ')), b.runs, true, true);
      // 설명 문단 앞머리의 자기 번호는 누르는 말이 아니다.
      const text = node.textContent.trim(), own = node.querySelector('.figref'), titled = isCaption(text);
      if (titled && text.length < 160) node.classList.add('caption');
      if (own && titled && text.replace(/^[<〈\[［【(]\s*/, '').startsWith(own.textContent)) own.replaceWith(own.textContent);
    }
    else if (b.type === 'table' && view.tables !== 'image') {
      node = renderTable(b.rows, num);
      node.prepend(originalTable(doc.pdf, num, b, urls));
    } else if (b.type === 'footnotes') {
      node = el('aside', 'footnotes');
      for (const n of b.notes) node.append(fillRuns(el('p'), n.runs));
    } else if (b.type === 'figure' || b.type === 'table') {
      rendered ??= await renderPage(doc.pdf, num, 1800);
      const crop = cropOf(rendered, b);
      node = el('figure');
      const img = el('img');
      tone(crop, img);
      img.src = await toUrl(crop, urls);
      img.alt = `${num}쪽의 ${b.type === 'table' || b.kind === 'table' ? '표' : '그림'}`;
      img.className = 'crop';
      img.style.setProperty('--w', `${Math.min(100, ((b.x1 - b.x0) / page.width) * 130)}%`);
      await img.decode().catch(() => {});
      const button = el('button');
      button.type = 'button';
      button.setAttribute('aria-label', `${img.alt} 확대`);
      button.addEventListener('click', (e) => { if (!e.turns) zoomable(img); });
      button.append(img);
      node.append(button);
    } else {
      // 슬라이드가 이어지면 까닭은 처음 한 번만 적는다.
      const before = b.reason === '슬라이드 형식' && num > 1 ? await doc.raw(num - 1, false) : null;
      const said = before && !before.failed && fallbackReason(before) === b.reason;
      node = await renderOriginal(doc.pdf, num, urls, said ? null : b.reason);
      if (b.reason === '글자를 인식하지 않은 쪽') node.querySelector('.note').append(readButton(doc.pdf, num));
    }
    node.dataset.at = (b.y ?? 0) / page.height;
    node.dataset.x = ((b.x0 ?? 0) + page.width * 0.1) / page.width; // 단 맞춤 원본으로 갈 때 어느 단인지
    nodes.push(node);
  }
  if (rendered) rendered.canvas.width = rendered.canvas.height = 0;
  return nodes;
}
