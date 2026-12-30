// 원본 한 쪽: 그림(캔버스) 위에 선택할 수 있는 투명 글자층과 주석 표시를 얹는다.
import { extractPage, textKey } from './reflow/extract.js';
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import * as ocr from './ocr/index.js';
import { tone } from './tone.js';
import { readableContent } from './marks.js';
import { named } from './symbols.js';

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
// 한 영역만 가로 wide 픽셀로 그린다. 너무 긴 영역은 메모리를 생각해 줄인다.
const MOST = 7e6; // 영역 하나의 픽셀 수 상한
async function paintPart(page, canvas, part, wide) {
  const base = page.getViewport({ scale: 1 });
  const width = part.w * base.width, height = part.h * base.height;
  const scale = Math.min(wide / width, Math.sqrt(MOST / (width * height)));
  const viewport = page.getViewport({ scale, offsetX: -part.x * base.width * scale, offsetY: -part.y * base.height * scale });
  const next = document.createElement('canvas');
  next.width = Math.ceil(width * scale);
  next.height = Math.ceil(height * scale);
  await page.render({ canvas: next, viewport, intent: 'print' }).promise;
  canvas.width = next.width;
  canvas.height = next.height;
  canvas.getContext('2d').drawImage(next, 0, 0);
  tone(canvas);
  next.width = next.height = 0;
}

// 가로로 든 화면은 더 넓어 그만큼 더 또렷하게 그린다.
const screenWidth = () => Math.min(window.innerWidth > window.innerHeight ? 1920 : 1440, window.innerWidth * window.devicePixelRatio);
// 쪽 폭이 바뀌면 글자층도 같은 비율로 맞춘다.
const resize = new ResizeObserver((entries) => {
  for (const { target, contentRect } of entries) {
    if (contentRect.width) target.style.setProperty('--total-scale-factor', contentRect.width / target.viewport.width);
  }
});

// 글자층 만들기는 화면을 오래 붙잡는다. 리플로우를 준비하는 동안에는 미루고, 버린 쪽에는 만들지 않는다.
let gate = null, openGate = null;
export function holdText(on) {
  if (on) gate ??= new Promise((resolve) => { openGate = resolve; });
  else {
    openGate?.();
    gate = openGate = null;
  }
}
export function dropPapers(nodes) {
  for (const node of nodes) for (const paper of node.matches?.('.paper') ? [node] : node.querySelectorAll?.('.paper') ?? []) paper.dropped = true;
}

// 글자층은 글 조각마다 폭을 재어, 느린 폰에서는 한 쪽에 몇백 ms가 걸린다.
// 나눠서 넘겨 그 사이에 누름과 넘김이 먹히게 한다. 버렸거나 다시 만드는 중이면 그만둔다.
const PIECE = 20;
const breathe = () => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel(); // setTimeout은 가려진 화면에서 1초씩 늦춘다.
  port1.onmessage = () => { port1.close(); resolve(); };
  port2.postMessage(0);
});
function inPieces(content, wait, stale) {
  let at = 0;
  return new ReadableStream({
    async pull(controller) {
      await breathe();
      await wait(); // 만들던 것도 리플로우를 준비하는 동안에는 멈춘다.
      if (stale() || (at && at >= content.items.length)) return controller.close();
      controller.enqueue({ ...content, items: content.items.slice(at, at += PIECE) });
    },
  });
}

// 글자층을 채운다. 인식해 둔 스캔 쪽은 인식한 글자를 쓴다.
// 쪽마다 안 보이는 글 조각. 그리기 명령을 다 읽어야 해서 한 번 구하면 기억해 둔다.
const unseenByDoc = new WeakMap();
function unseenText(pdf, page) {
  if (!unseenByDoc.has(pdf)) unseenByDoc.set(pdf, new Map());
  const pages = unseenByDoc.get(pdf);
  if (!pages.has(page.pageNumber)) pages.set(page.pageNumber, extractPage(page, pdfjs).then((d) => d.unseen));
  return pages.get(page.pageNumber);
}

// 글 조각의 가운데가 영역 안에 있는지
function within({ x, y, w, h }, viewport, it) {
  const t = pdfjs.Util.transform(viewport.transform, it.transform);
  const cx = (t[4] + it.width / 2) / viewport.width, cy = (t[5] - Math.hypot(t[2], t[3]) / 2) / viewport.height;
  return cx >= x && cx <= x + w && cy >= y && cy <= y + h;
}

async function fillText(pdf, num, paper, visibleOnly) {
  const text = paper.querySelector('.textLayer');
  const run = (paper.textRun = (paper.textRun ?? 0) + 1);
  const stale = () => paper.dropped || paper.textRun !== run;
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
    source ??= await page.getTextContent();
    if (paper.region) {
      source = { ...source, items: source.items.map((it) => (it.transform && !within(paper.region, paper.viewport, it) ? { ...it, str: '' } : it)) };
    }
    source = await named(page, source);
    const wait = () => (visibleOnly ? null : gate); // visibleOnly는 리플로우가 자리를 재려고 부르는 것이라 미루지 않는다.
    await wait();
    if (stale()) return;
    text.replaceChildren();
    // 만드는 동안 감춰 둔다. 덜 만든 층의 자리를 묶음마다 다시 계산하면 넘김이 느려진다.
    text.style.display = 'none';
    // 고른 글을 복사할 때 빈칸이 빠지지 않게 바꿔 놓는다.
    await new pdfjs.TextLayer({ textContentSource: inPieces(readableContent(source), wait, stale), container: text, viewport: paper.viewport }).render();
    if (stale()) return;
    text.style.display = '';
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

// 그려 둔 쪽에서 글이나 그림이 있는 영역을 비율로 잰다. 잘라낼 것이 적으면 null.
function content(canvas) {
  const width = 240, height = Math.max(1, Math.round((width * canvas.height) / canvas.width));
  const small = document.createElement('canvas');
  small.width = width;
  small.height = height;
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  // 가장자리의 색을 바탕색으로 본다. 누런 스캔 쪽도 잘린다.
  const at = (x, y) => (y * width + x) * 4;
  const base = at(2, 2);
  const inked = (i) => Math.abs(data[i] - data[base]) + Math.abs(data[i + 1] - data[base + 1]) + Math.abs(data[i + 2] - data[base + 2]) > 60;
  let x0 = width, y0 = height, x1 = 0, y1 = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (!inked(at(x, y))) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
    }
  }
  if (x1 <= x0) return null;
  const pad = width * 0.025;
  const x = Math.max(0, x0 - pad) / width, y = Math.max(0, y0 - pad) / height;
  const w = Math.min(width, x1 + pad) / width - x, h = Math.min(height, y1 + pad) / height - y;
  // 쪽 번호 하나만 남은 쪽처럼 너무 작으면 그대로 둔다.
  return w > 0.94 || w < 0.3 ? null : { x, y, w, h };
}

// canvas만 있는 빈 쪽에 글자층과 주석 층을 얹는다.
function finish(pdf, num, paper, canvas, sharpen) {
  const text = document.createElement('div');
  text.className = 'textLayer';
  const marks = document.createElement('div');
  marks.className = 'marks';
  paper.append(canvas, text, marks);
  resize.observe(paper);
  paper.pdf = pdf;
  paper.textReady = fillText(pdf, num, paper);
  paper.sharpen = sharpen;
  hooks.draw(paper);
  sharpenVisible();
  return paper;
}
function blank(page, num) {
  const paper = document.createElement('div');
  paper.className = 'paper';
  paper.dataset.page = num;
  paper.viewport = page.getViewport({ scale: 1 });
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `원본 ${num}쪽`);
  return [paper, canvas];
}

export async function createPaper(pdf, num, trim = false) {
  const page = await pdf.getPage(num);
  const [paper, canvas] = blank(page, num);
  await paint(page, canvas, screenWidth());
  if (trim) {
    paper.crop = content(canvas);
    // 잘라낸 만큼 크게 보이므로 그만큼 또렷하게 다시 그린다.
    if (paper.crop && paper.crop.w < 0.85) await paint(page, canvas, Math.min(2600, screenWidth() / paper.crop.w));
  }
  return finish(pdf, num, paper, canvas, async (scale) => {
    const width = Math.min(2600, paper.clientWidth * window.devicePixelRatio * scale);
    if (width > canvas.width * 1.15) await paint(await pdf.getPage(num), canvas, width);
  });
}

// 한 쪽을 영역마다 나눠 만든다(단 맞춤). canvas는 영역만 담는다.
// 쪽의 좌표는 그대로라 주석과 검색은 통째로 볼 때와 같이 동작한다.
export async function createParts(pdf, num, parts) {
  const page = await pdf.getPage(num);
  const made = [];
  for (const part of parts) {
    const [paper, canvas] = blank(page, num);
    paper.classList.add('part');
    paper.crop = paper.region = part; // part는 DOM의 내장 속성이라 쓰지 않는다.
    // 같은 단에서 더 위나 아래에 다른 영역이 없으면 쪽의 위아래 여백도 이 영역의 몫이다.
    const beside = parts.filter((o) => o !== part && (o.side === 'full' || part.side === 'full' || o.side === part.side));
    paper.edge = { top: !beside.some((o) => o.y < part.y), bottom: !beside.some((o) => o.y > part.y) };
    await paintPart(page, canvas, part, screenWidth());
    Object.assign(canvas.style, { left: `${part.x * 100}%`, top: `${part.y * 100}%`, width: `${part.w * 100}%`, height: `${part.h * 100}%` });
    paper.style.aspectRatio = `${paper.viewport.width} / ${paper.viewport.height}`;
    made.push(finish(pdf, num, paper, canvas, async (scale) => {
      const wide = Math.min(2600, paper.clientWidth * part.w * window.devicePixelRatio * scale);
      if (wide > canvas.width * 1.15) await paintPart(await pdf.getPage(num), canvas, part, wide);
    }));
  }
  return made;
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
