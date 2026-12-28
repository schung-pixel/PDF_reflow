// 서재에 보이는 첫 쪽 그림(PDF)과 표지(EPUB). 문서마다 한 번 만들어 저장해 두고, 하나씩 차례로 만든다.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import * as store from './store.js';
import { openBook } from './epub/read.js';

const WIDTH = 520; // 두 칸 격자에서 가장 크게 보이는 너비에 맞춘다.
const MAX_HEIGHT = 1600; // 아주 긴 쪽

let options = {};
let made = () => {};
export function init(pdfOptions, onMade) {
  options = pdfOptions;
  made = onMade;
}

const canvasOf = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
};
const jpeg = (canvas) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('그림을 만들지 못했습니다.'))), 'image/jpeg', 0.85));

// 첫 쪽에서 가장 큰 글자 묶음을 제목으로 본다. 그 위아래를 쪽 높이의 비율로 돌려주고, 글자 정보가 없으면 null.
function titleBand(items, view) {
  const texts = [];
  for (const item of items) {
    const chars = item.str?.replace(/\s/g, '').length;
    if (!chars) continue;
    const [a, b, c, d, , y] = pdfjs.Util.transform(view.transform, item.transform);
    // 옆으로 눕힌 글자(arXiv 번호 같은 것)는 제목이 아니다.
    if (a <= 0 || Math.abs(b) > a * 0.1 || y < 0 || y > view.height) continue;
    texts.push({ size: Math.hypot(c, d), y, chars });
  }
  // 첫 글자만 키운 장식이나 쪽 번호는 넘긴다: 네 글자 이상 모이는 가장 큰 크기.
  for (const size of [...new Set(texts.map((t) => t.size))].sort((a, b) => b - a)) {
    const same = texts.filter((t) => t.size <= size && t.size > size * 0.92).sort((a, b) => a.y - b.y);
    if (same.reduce((n, t) => n + t.chars, 0) < 4) continue;
    let end = same[0].y;
    for (const t of same) {
      if (t.y - end > size * 2) break; // 떨어진 곳의 같은 크기 글자는 다른 묶음이다.
      end = t.y;
    }
    return { top: Math.max(0, same[0].y - size) / view.height, bottom: Math.min(view.height, end + size * 0.3) / view.height };
  }
  return null;
}

async function fromPdf(blob) {
  const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), ...options });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const { info } = await pdf.getMetadata().catch(() => ({}));
    const author = String(info?.Author ?? '').trim().normalize('NFC');
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: WIDTH / base.width });
    // 아주 긴 쪽은 너비를 줄이지 않고 위쪽만 그린다.
    const canvas = canvasOf(viewport.width, Math.min(viewport.height, MAX_HEIGHT));
    await page.render({ canvas, viewport, intent: 'print' }).promise;
    const drawn = canvas.height / viewport.height; // 쪽에서 그린 만큼
    const found = titleBand((await page.getTextContent()).items, base);
    const band = found && found.bottom <= drawn ? { top: found.top / drawn, bottom: found.bottom / drawn } : null;
    return { image: await jpeg(canvas), ratio: canvas.height / canvas.width, band, author };
  } finally {
    await task.destroy();
  }
}

async function picture(source) {
  const url = URL.createObjectURL(source);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) return null;
    const ratio = img.naturalHeight / img.naturalWidth;
    const width = Math.min(WIDTH, img.naturalWidth, MAX_HEIGHT / ratio);
    const canvas = canvasOf(width, width * ratio);
    const g = canvas.getContext('2d');
    g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--paper'); // 투명한 표지
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    return { image: await jpeg(canvas), ratio };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function fromEpub(blob) {
  const book = await openBook(blob);
  let cover = null;
  try {
    const source = await book.cover();
    if (source) cover = await picture(source);
  } catch (e) {
    console.error(e); // 표지를 못 읽어도 제목과 저자로 만든 표지를 보인다.
  }
  return { kind: 'epub', image: null, ratio: 1.5, ...cover, title: book.title, author: book.creator };
}

const queue = new Set();
const failed = new Set(); // 만들지 못한 것은 앱을 다시 열 때까지 두 번 해 보지 않는다.
let current = null;

export function need(ids) {
  for (const id of ids) if (id !== current && !failed.has(id)) queue.add(id);
  if (current === null) run();
}

async function run() {
  for (const id of queue) {
    queue.delete(id);
    current = id;
    try {
      const blob = await store.data(id);
      if (!blob) continue;
      // 내용으로 가린다. EPUB은 ZIP이라 'PK'로 시작한다.
      const epub = new Uint8Array(await blob.slice(0, 2).arrayBuffer()).join() === '80,75';
      const cover = { id, ...await (epub ? fromEpub : fromPdf)(blob) };
      await store.saveCover(cover);
      made(cover);
    } catch (e) {
      console.error(e);
      failed.add(id);
    }
  }
  current = null;
}
