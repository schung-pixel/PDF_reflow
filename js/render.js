// 블록 목록을 화면 요소로 바꾼다. PDF에서 온 글은 textContent로만 넣는다.
import { placeCells, pinsSecondColumn } from './reflow/pin.js';
import { createPaper } from './page.js';
import { tone } from './tone.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

function fillRuns(node, runs) {
  for (const r of runs) {
    const part = r.sup ? el('sup', null, r.text.trim()) : r.sub ? el('sub', null, r.text.trim()) : document.createTextNode(r.text);
    if (r.bold && r.text.trim()) {
      const strong = el('b');
      strong.append(part);
      node.append(strong);
    } else node.append(part);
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

function zoomable(img) {
  const dialog = document.getElementById('zoom');
  const big = el('img');
  big.src = img.src;
  big.alt = img.alt;
  if (img.dataset.tone) big.dataset.tone = img.dataset.tone;
  big.addEventListener('click', () => big.classList.toggle('big'));
  openViewer(big);
}

// 그림 확대와 표 전체 보기가 함께 쓰는 전체 화면 창.
export function openViewer(node, sheet = false) {
  const dialog = document.getElementById('zoom');
  const body = document.getElementById('zoom-body');
  dialog.classList.toggle('sheet', sheet);
  dialog.classList.remove('true-color');
  document.getElementById('zoom-color').setAttribute('aria-pressed', 'false');
  body.replaceChildren(node);
  dialog.showModal();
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
      if (r < headRows) td.classList.add('r0');
      if (col === 0 && cs * 2 <= columns) td.classList.add('c0');
      if (second && col === 1 && cs === 1) td.classList.add('c1');
      tr.append(td);
    }
    table.append(tr);
  });
  scroll.append(table);

  const more = el('button', 'table-more', '표 전체 보기');
  more.type = 'button';
  more.hidden = true;
  more.setAttribute('aria-label', `${page}쪽의 표 전체 보기`);
  more.addEventListener('click', () => openViewer(table.cloneNode(true), true));
  box.append(scroll, more);
  return box;
}

// 화면 높이의 절반을 넘는 표는 접는다. 화면에 붙인 뒤에 불러야 높이를 잴 수 있다.
export function foldTables(root) {
  for (const box of root.querySelectorAll('.table-box')) {
    const long = box.querySelector('table').offsetHeight > window.innerHeight * 0.5;
    box.classList.toggle('folded', long);
    box.querySelector('.table-more').hidden = !long;
  }
}

// trim이면 쪽 둘레의 빈 곳을 화면 밖으로 내보낸다. data-top, data-span은 보이는 높이가 쪽의 어디부터 얼마인지다.
export async function renderOriginal(pdf, num, urls, reason, trim = false) {
  const box = el('div', 'original');
  box.dataset.at = 0;
  if (reason) box.append(el('div', 'note', `${reason}이라 원본을 표시합니다.`));
  const paper = await createPaper(pdf, num, trim);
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
        const rendered = await renderPage(pdf, num, 1800);
        const part = cropOf(rendered, b);
        rendered.canvas.width = rendered.canvas.height = 0;
        const made = el('img');
        tone(part, made);
        made.src = await toUrl(part, urls);
        made.alt = `${num}쪽의 원본 표`;
        img = made;
      }
      zoomable(img);
    } catch (e) { console.error(e); }
  });
  return button;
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
    else if (b.type === 'p') node = fillRuns(el('p', [b.small && 'small', b.bullet && 'bullet'].filter(Boolean).join(' ')), b.runs);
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
      button.addEventListener('click', () => zoomable(img));
      button.append(img);
      node.append(button);
    } else {
      node = await renderOriginal(doc.pdf, num, urls, b.reason);
    }
    node.dataset.at = (b.y ?? 0) / page.height;
    nodes.push(node);
  }
  if (rendered) rendered.canvas.width = rendered.canvas.height = 0;
  return nodes;
}
