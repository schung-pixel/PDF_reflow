// 원본 한 쪽: 그림(캔버스) 위에 선택할 수 있는 투명 글자층과 주석 표시를 얹는다.
import { extractPage, textKey } from './reflow/extract.js';
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import * as ocr from './ocr/index.js';
import { tone } from './tone.js';

const hooks = { draw: () => {} };
export const onDraw = (fn) => { hooks.draw = fn; };

async function paint(page, canvas, targetWidth) {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(4, targetWidth / base.width) });
  const next = document.createElement('canvas');
  next.width = Math.ceil(viewport.width);
  next.height = Math.ceil(viewport.height);
  // 'print' 방식은 화면이 가려져 있어도 멈추지 않고 그린다.
  await page.render({ canvas: next, viewport, intent: 'print' }).promise;
  canvas.width = next.width;
  canvas.height = next.height;
  canvas.getContext('2d').drawImage(next, 0, 0);
  tone(canvas);
  next.width = next.height = 0;
}

const screenWidth = () => Math.min(1440, window.innerWidth * window.devicePixelRatio);
// 쪽 폭이 바뀌면 글자층도 같은 비율로 맞춘다.
const resize = new ResizeObserver((entries) => {
  for (const { target, contentRect } of entries) {
    if (contentRect.width) target.style.setProperty('--total-scale-factor', contentRect.width / target.viewport.width);
  }
});

// 글자층을 채운다. 인식해 둔 스캔 쪽은 인식한 글자를 쓴다.
// 쪽마다 안 보이는 글 조각. 그리기 명령을 다 읽어야 해서 한 번 구하면 기억해 둔다.
const unseenByDoc = new WeakMap();
function unseenText(pdf, page) {
  if (!unseenByDoc.has(pdf)) unseenByDoc.set(pdf, new Map());
  const pages = unseenByDoc.get(pdf);
  if (!pages.has(page.pageNumber)) pages.set(page.pageNumber, extractPage(page, pdfjs).then((d) => d.unseen));
  return pages.get(page.pageNumber);
}

async function fillText(pdf, num, paper, visibleOnly) {
  const text = paper.querySelector('.textLayer');
  try {
    const page = await pdf.getPage(num);
    let read = await ocr.cached(pdf, num);
    if (read && !await ocr.isScan(pdf, pdfjs, num)) read = null;
    let source = read ? ocr.asTextContent(read, page, pdfjs.Util) : null;
    if (visibleOnly && !source) {
      const unseen = await unseenText(pdf, page);
      if (unseen.size) {
        source = await page.getTextContent();
        source.items = source.items.map((it) => (it.transform && unseen.has(textKey(it)) ? { ...it, str: '' } : it));
      }
    }
    // 만들어 놓고 읽지 않은 글 흐름이 남으면 문서가 닫히지 않으므로, 쓸 때만 만든다.
    source ??= page.streamTextContent();
    text.replaceChildren();
    await new pdfjs.TextLayer({ textContentSource: source, container: text, viewport: paper.viewport }).render();
    const end = document.createElement('div');
    end.className = 'endOfContent';
    text.append(end);
  } catch (e) {
    console.error(e);
  }
}
ocr.onResult((pdf, num) => {
  for (const paper of document.querySelectorAll(`.paper[data-page="${num}"]`)) {
    if (paper.pdf === pdf) paper.textReady = fillText(pdf, num, paper);
  }
});

// 화면 밖에 두는 원본 쪽의 글자층. 리플로우에서 고른 글자의 원본 위치를 재는 데 쓴다.
export async function probe(pdf, num) {
  const page = await pdf.getPage(num);
  const box = document.createElement('div');
  box.className = 'probe';
  box.dataset.page = num;
  box.viewport = page.getViewport({ scale: 1 });
  box.style.width = `${box.viewport.width}px`;
  box.style.height = `${box.viewport.height}px`;
  const text = document.createElement('div');
  text.className = 'textLayer';
  box.append(text);
  document.body.append(box);
  // 화면에 안 보이는 글은 주석 자리를 찾을 때도 뺀다.
  await fillText(pdf, num, box, true);
  return box;
}

export async function createPaper(pdf, num) {
  const page = await pdf.getPage(num);
  const paper = document.createElement('div');
  paper.className = 'paper';
  paper.dataset.page = num;
  paper.viewport = page.getViewport({ scale: 1 });
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `원본 ${num}쪽`);
  await paint(page, canvas, screenWidth());
  const text = document.createElement('div');
  text.className = 'textLayer';
  const marks = document.createElement('div');
  marks.className = 'marks';
  paper.append(canvas, text, marks);
  resize.observe(paper);
  paper.pdf = pdf;
  paper.textReady = fillText(pdf, num, paper);
  paper.sharpen = async (scale) => {
    const width = Math.min(2600, paper.clientWidth * window.devicePixelRatio * scale);
    if (width > canvas.width * 1.15) await paint(await pdf.getPage(num), canvas, width);
  };
  hooks.draw(paper);
  sharpenVisible();
  return paper;
}

// 두 손가락으로 확대하면 보이는 쪽만 더 또렷하게 다시 그린다. 확대한 채 움직여도 같다.
let timer = 0;
function sharpenVisible() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const view = window.visualViewport;
    if (!view || view.scale < 1.3) return;
    for (const paper of document.querySelectorAll('.paper')) {
      const r = paper.getBoundingClientRect();
      if (r.bottom > view.offsetTop && r.top < view.offsetTop + view.height) paper.sharpen(view.scale).catch(console.error);
    }
  }, 300);
}
window.visualViewport?.addEventListener('resize', sharpenVisible);
window.visualViewport?.addEventListener('scroll', sharpenVisible);
window.addEventListener('scroll', sharpenVisible, { passive: true });

// 선택 손잡이를 줄 사이나 여백으로 끌 때 쪽 끝까지 튀지 않게 한다.
// 선택 끝 바로 뒤에 빈 칸막이(endOfContent)를 옮겨 놓는 pdf.js 뷰어(Apache 2.0)의 방법이다.
let previous = null;
const release = () => {
  for (const layer of document.querySelectorAll('.textLayer.selecting')) {
    layer.classList.remove('selecting');
    layer.append(layer.querySelector('.endOfContent'));
  }
};
document.addEventListener('pointerup', release);
document.addEventListener('pointercancel', release);
document.addEventListener('selectionchange', () => {
  const selection = document.getSelection();
  if (!selection.rangeCount || selection.isCollapsed) { previous = null; return release(); }
  const range = selection.getRangeAt(0);
  const atStart = previous && (range.compareBoundaryPoints(Range.END_TO_END, previous) === 0
    || range.compareBoundaryPoints(Range.START_TO_END, previous) === 0);
  previous = range.cloneRange();
  let anchor = atStart ? range.startContainer : range.endContainer;
  if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
  if (anchor.classList?.contains('endOfContent')) return;
  if (!atStart && range.endOffset === 0) {
    do {
      while (anchor && !anchor.previousSibling) anchor = anchor.parentNode;
      anchor = anchor?.previousSibling;
    } while (anchor && !anchor.childNodes.length);
  }
  const layer = anchor?.parentElement?.closest('.textLayer');
  if (!layer) return;
  layer.classList.add('selecting');
  anchor.parentElement.insertBefore(layer.querySelector('.endOfContent'), atStart ? anchor : anchor.nextSibling);
});
