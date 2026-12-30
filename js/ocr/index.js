// 스캔한 쪽의 글자 인식. 기기 안에서만 처리하고 결과를 IndexedDB에 남긴다.
// 결과의 좌표는 쪽 화면 좌표(왼쪽 위가 원점, 단위 pt)다.
import { extractPage } from '../reflow/extract.js';
import { fallbackReason } from '../reflow/layout.js';
import { addSpaces, textIn } from './merge.js';
import { findRegions } from './regions.js';
import { buildTable } from './table.js';

const VERSION = 5;
const listeners = { progress: () => {}, result: [] };
export const onProgress = (fn) => { listeners.progress = fn; };
export const onResult = (fn) => { listeners.result.push(fn); };

// ── 시작 전 확인 ──
let ask = async () => true; // 앱이 정한다.
export const onAsk = (fn) => { ask = fn; };
const answers = new WeakMap(); // pdf → 약속(참/거짓)
const YES = 'ocr-ok'; // 읽어도 된다고 한 문서. 다시 열 때는 묻지 않는다.
const agreed = () => {
  try { return JSON.parse(localStorage.getItem(YES)) ?? []; } catch (e) { console.error(e); return []; }
};
const note = (pdf, yes) => {
  const id = pdf.fingerprints[0];
  localStorage.setItem(YES, JSON.stringify([...(yes ? [id] : []), ...agreed().filter((x) => x !== id)].slice(0, 100)));
};
// 메뉴에서 직접 고른 것은 다시 묻지 않는다.
export function permit(pdf) {
  note(pdf, true);
  answers.set(pdf, Promise.resolve(true));
}
function allowed(pdf) {
  if (!answers.has(pdf)) {
    answers.set(pdf, agreed().includes(pdf.fingerprints[0]) ? Promise.resolve(true) : ask().then((yes) => {
      if (yes === null) answers.delete(pdf); // 묻지 못했다. 다음에 다시 묻는다.
      else if (yes) note(pdf, true);
      return !!yes;
    }));
  }
  return answers.get(pdf);
}

// 읽지 않기로 한 문서라도 글이 꼭 필요한 일(EPUB 저장)을 시키면 다시 묻는다.
export function reask(pdf) {
  if (!agreed().includes(pdf.fingerprints[0])) answers.delete(pdf);
}

// ── 저장 ──
let opening;
const db = () => (opening ??= new Promise((resolve, reject) => {
  const req = indexedDB.open('pdf-reflow-ocr', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('pages');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => { opening = null; reject(req.error); };
}));
async function store(mode, work) {
  const t = (await db()).transaction('pages', mode);
  const req = work(t.objectStore('pages'));
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(req.result);
    t.onerror = t.onabort = () => reject(t.error);
  });
}
// 앞의 지문은 다시 저장해도 남으므로, 바뀐 지문과 쪽 수도 넣는다.
const keyOf = (pdf, num) => `${pdf.fingerprints[0]}:${pdf.fingerprints[1] ?? ''}:${pdf.numPages}:${num}`;
export async function cached(pdf, num) {
  try {
    const found = await store('readonly', (s) => s.get(keyOf(pdf, num)));
    return found?.v === VERSION ? found : null;
  } catch (e) {
    console.error(e);
    return null;
  }
}
// 인식해 둔 쪽이 하나라도 있는지. 백업에는 들어가지 않아 만들 때 알려 준다.
export const any = () => store('readonly', (s) => s.count()).then((n) => n > 0, (e) => { console.error(e); return false; });
export const forget = (fingerprint) => store('readwrite', (s) => s.delete(IDBKeyRange.bound(`${fingerprint}:`, `${fingerprint}:\uffff`))).catch(console.error);

// ── 스캔한 쪽인지 ──
const scans = new WeakMap(); // pdf → 쪽 번호 → 참/거짓
export async function isScan(pdf, pdfjs, num) {
  if (!scans.has(pdf)) scans.set(pdf, new Map());
  const known = scans.get(pdf);
  if (!known.has(num)) {
    const page = await pdf.getPage(num);
    const text = (await page.getTextContent()).items.reduce((n, i) => n + i.str.replace(/\s/g, '').length, 0);
    known.set(num, text < 40 && fallbackReason(await extractPage(page, pdfjs)) === '스캔한 쪽');
    page.cleanup(); // 그림을 푼 메모리를 돌려준다.
  }
  return known.get(num);
}

// 문서 대부분이 스캔이면 스캔본으로 본다. 글자 PDF의 사진 표지 같은 쪽은 저절로 인식하지 않는다.
const documents = new WeakMap(); // pdf → 약속
export function isScanDoc(pdf, pdfjs) {
  if (!documents.has(pdf)) {
    documents.set(pdf, (async () => {
      const n = pdf.numPages;
      const picks = new Set();
      for (let i = 1; i <= Math.min(n, 3); i++) picks.add(i);
      for (let k = 0; k < 4; k++) picks.add(1 + Math.floor((k + 0.5) * n / 4));
      let scanned = 0;
      for (const i of picks) scanned += await isScan(pdf, pdfjs, i);
      return scanned * 2 >= picks.size;
    })());
  }
  return documents.get(pdf);
}

// ── 인식기 ──
let paddle = null, tess = null, rest = 0, nextId = 0;
const waiting = new Map();

function runPaddle(image, kind) {
  if (!paddle) {
    paddle = new Worker(new URL('./paddle-worker.js', import.meta.url), { type: 'module' });
    paddle.onmessage = ({ data }) => {
      const job = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) job?.reject(new Error(data.error));
      else job?.resolve(data.result);
    };
    paddle.onerror = (e) => {
      for (const job of waiting.values()) job.reject(new Error(e.message || '글자 인식 작업을 시작하지 못했습니다.'));
      waiting.clear();
      paddle.terminate();
      paddle = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, { resolve, reject });
    paddle.postMessage({ id, image, kind }, [image]);
  });
}

let reading = null; // 테서랙트가 읽고 있는 일
async function runTesseract(canvas) {
  tess ??= (async () => {
    const { default: Tesseract } = await import('../../vendor/ocr/tesseract/tesseract.esm.min.js');
    const dir = new URL('../../vendor/ocr/tesseract/', import.meta.url).href;
    // 파일을 받지 못하면 createWorker가 끝나지 않으므로 오류를 따로 받는다.
    return new Promise((resolve, reject) => {
      Tesseract.createWorker(['kor', 'eng'], 1, {
        workerPath: `${dir}worker.min.js`, corePath: `${dir}core`, langPath: `${dir}lang`,
        workerBlobURL: false, gzip: false, cacheMethod: 'none', errorHandler: (e) => reject(new Error(String(e))),
      }).then(resolve, reject);
    });
  })().catch((e) => { tess = null; throw e; });
  const job = (await tess).recognize(canvas, {}, { blocks: true, text: false });
  reading = job.catch(() => {});
  const { data } = await job;
  return (data.blocks ?? []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines)
    .map((l) => ({ text: l.text, ...l.bbox }));
}

// 한동안 쓰지 않으면 인식기를 내려 메모리를 돌려준다.
function stop() {
  paddle?.terminate();
  paddle = null;
  waiting.clear();
  // 읽는 도중에 내리면 라이브러리가 오류를 낸다. 그 쪽을 다 읽은 뒤에 내린다.
  tess?.then(async (w) => {
    await reading;
    await w.terminate();
  }).catch(() => {});
  tess = null;
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;

// 줄여 볼 때 칸마다 가장 어두운 점을 남겨, 옅고 가는 표의 선이 사라지지 않게 한다.
function darkest(canvas, target) {
  const step = Math.max(1, Math.round(canvas.width / target));
  const width = Math.floor(canvas.width / step), height = Math.floor(canvas.height / step);
  const rgba = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const gray = new Uint8Array(width * height).fill(255);
  for (let y = 0; y < height * step; y++) {
    for (let x = 0; x < width * step; x++) {
      const i = (y * canvas.width + x) * 4, at = Math.floor(y / step) * width + Math.floor(x / step);
      const v = (rgba[i] * 3 + rgba[i + 1] * 6 + rgba[i + 2]) / 10;
      if (v < gray[at]) gray[at] = v;
    }
  }
  return { gray, width, height, k: 1 / step };
}

// 글자층의 차례가 곧 선택과 복사의 차례다. 줄로 묶고, 2단이면 왼쪽 단을 먼저 읽는다.
function rowOrder(items) {
  const rows = [];
  for (const it of [...items].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && it.y - row[0].y < Math.min(it.h, row[0].h) * 0.6) row.push(it);
    else rows.push([it]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x));
}

export function inOrder(items, width) {
  const mid = width / 2;
  const side = (it) => (it.x + it.w <= mid + width * 0.03 ? 'left' : it.x >= mid - width * 0.03 ? 'right' : 'full');
  const wide = (name) => items.filter((it) => side(it) === name && it.w > width * 0.28).length;
  if (wide('left') < 6 || wide('right') < 6) return rowOrder(items);
  // 전체 폭 줄을 경계로, 그 사이에서는 왼쪽 단 다음에 오른쪽 단.
  const out = [];
  let left = [], right = [];
  const flush = () => { out.push(...rowOrder(left), ...rowOrder(right)); left = []; right = []; };
  for (const it of [...items].sort((a, b) => a.y - b.y)) {
    if (side(it) === 'full') { flush(); out.push(it); }
    else (side(it) === 'left' ? left : right).push(it);
  }
  flush();
  return out;
}

async function recognize(pdf, num, alive) {
  const page = await pdf.getPage(num);
  const base = page.getViewport({ scale: 1 });
  const scale = 2300 / Math.max(base.width, base.height);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, viewport, intent: 'print' }).promise;
  alive(); // 그만둔 뒤에 인식기를 다시 띄우지 않는다.

  const [boxes, lines] = await Promise.all([createImageBitmap(canvas).then(runPaddle), runTesseract(canvas)]);

  const { gray, width, height, k } = darkest(canvas, 800);
  const textBoxes = boxes.map((b) => ({ x0: (b.x - b.w / 2) * k, x1: (b.x + b.w / 2) * k, y0: (b.y - b.h / 2) * k, y1: (b.y + b.h / 2) * k }));
  const regions = findRegions(gray, width, height, textBoxes)
    .map((r) => ({ kind: r.kind, x0: r.x0 / k / scale, y0: r.y0 / k / scale, x1: r.x1 / k / scale, y1: r.y1 / k / scale }));

  // 글자 크기는 본문 줄 높이에 견준 비율로 둔다. 줄마다 조금씩 다른 높이는 본문으로 맞춘다.
  const long = boxes.filter((b) => b.w > viewport.width * 0.3);
  const usual = median((long.length ? long : boxes).map((b) => b.h)) || 1;
  const items = boxes.map((b) => {
    const ratio = b.h / usual;
    const pad = b.pad * 0.6;
    return {
      str: addSpaces(b.text, textIn(b, lines)),
      x: (b.x - b.w / 2 + pad) / scale, y: (b.y + b.h * 0.22) / scale, w: Math.max(1, b.w - pad * 2) / scale,
      h: b.h * 0.62 / scale, rel: ratio > 0.8 && ratio < 1.2 ? 1 : ratio,
    };
  });
  // 표는 칸 구조를 알아낸다. 알아내지 못하면 그림으로 남는다.
  for (const region of regions.filter((r) => r.kind === 'table')) {
    alive();
    try {
      const x = region.x0 * scale, y = region.y0 * scale;
      const found = await runPaddle(await createImageBitmap(canvas, x, y, (region.x1 - region.x0) * scale, (region.y1 - region.y0) * scale), 'table');
      const cells = found.cells.map((c) => ({
        ...c, x0: region.x0 + c.x0 / scale, x1: region.x0 + c.x1 / scale, y0: region.y0 + c.y0 / scale, y1: region.y0 + c.y1 / scale,
      }));
      const inside = items.filter((it) => {
        const cx = it.x + it.w / 2, cy = it.y - it.h * 0.4;
        return cx > region.x0 - 2 && cx < region.x1 + 2 && cy > region.y0 - 2 && cy < region.y1 + 2;
      });
      const rows = buildTable({ cells, sure: found.sure }, inside);
      if (rows) region.rows = rows;
    } catch (e) {
      console.error(e);
    }
  }
  canvas.width = canvas.height = 0;
  const chars = boxes.reduce((n, b) => n + b.text.length, 0);
  const sure = boxes.reduce((n, b) => n + b.conf * b.text.length, 0) / (chars || 1);
  return { v: VERSION, width: base.width, height: base.height, items: inOrder(items, base.width), regions, bad: chars < 10 || sure < 0.6 };
}

// ── 차례로 처리하기: 읽고 있는 쪽(1)이 검색(0)보다 먼저다 ──
const jobs = new Map(); // 열쇠 → 작업
const closed = new WeakSet(); // 닫은 문서
let working = false;
let current = null; // 지금 읽는 작업

async function pump() {
  if (working) return;
  working = true;
  clearTimeout(rest);
  while (jobs.size) {
    const job = [...jobs.values()].sort((a, b) => b.priority - a.priority)[0];
    listeners.progress({ page: job.num });
    current = job;
    let halted = false;
    const stopped = new Promise((_, reject) => { job.abort = () => { halted = true; reject(new Error('cancelled')); }; });
    const alive = () => { if (halted) throw new Error('cancelled'); };
    try {
      const result = await Promise.race([recognize(job.pdf, job.num, alive), stopped]);
      // 그사이 닫았거나 지운 파일의 글은 남기지 않는다.
      if (!closed.has(job.pdf)) await store('readwrite', (s) => s.put(result, job.key)).catch(console.error);
      job.resolve(result);
      listeners.result.forEach((fn) => fn(job.pdf, job.num));
    } catch (e) {
      if (!closed.has(job.pdf) && !halted) console.error(e);
      stop();
      job.reject(e);
    }
    // 같은 열쇠로 새 작업이 들어왔으면 남겨 둔다.
    if (jobs.get(job.key) === job) jobs.delete(job.key);
  }
  current = null;
  listeners.progress(null);
  working = false;
  rest = setTimeout(stop, 60000);
}

export async function read(pdf, num, priority = 1) {
  const found = await cached(pdf, num);
  if (found) return found;
  if (!await allowed(pdf) || closed.has(pdf)) throw new Error('cancelled');
  const key = keyOf(pdf, num);
  let job = jobs.get(key);
  if (!job || job.pdf !== pdf) {
    job = { pdf, num, key, priority };
    job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    jobs.set(key, job);
  }
  job.priority = Math.max(job.priority, priority);
  pump();
  return job.promise;
}

// '그만두기': 읽던 문서의 일을 모두 그만둔다. 다시 열면 다시 묻는다.
export function halt() {
  if (!current) return;
  const job = current, { pdf } = job;
  answers.set(pdf, Promise.resolve(false));
  note(pdf, false);
  for (const [key, other] of jobs) {
    if (other.pdf !== pdf || other === job) continue;
    jobs.delete(key);
    other.reject(new Error('cancelled'));
  }
  job.abort();
}

// 파일을 닫을 때: 기다리는 일을 모두 그만둔다.
export function cancel(pdf) {
  closed.add(pdf);
  for (const [key, job] of jobs) {
    if (job.pdf !== pdf) continue;
    jobs.delete(key);
    job.reject(new Error('cancelled'));
  }
}

// pdf.js의 글자 목록과 같은 모양. 검색과 원본 화면의 글자층이 함께 쓴다.
export function asTextContent(result, page, Util) {
  const viewport = page.getViewport({ scale: 1 });
  const [a, b, c, d, e, f] = viewport.transform;
  const det = a * d - b * c;
  const inverse = [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
  const items = result.items.map((it) => ({
    str: it.str, dir: 'ltr', width: it.w, height: it.h, fontName: 'ocr', hasEOL: true,
    transform: Util.transform(inverse, [it.h, 0, 0, -it.h, it.x, it.y]),
  }));
  return { items, styles: { ocr: { fontFamily: 'sans-serif', ascent: 0.85, descent: -0.15, vertical: false } }, lang: null };
}
