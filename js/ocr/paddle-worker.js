// PaddleOCR: 그림에서 글자 줄의 자리를 찾아 읽고(PP-OCRv5), 표의 칸 구조를 알아낸다(SLANet_plus).
// 별도 작업자에서 돈다.
import * as ort from '../../vendor/ocr/ort/ort.wasm.min.mjs';

const base = new URL('../../vendor/ocr/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';
ort.env.wasm.wasmPaths = `${base}ort/`;

let loading = null;
const get = async (path) => {
  const r = await fetch(base + path);
  if (!r.ok) throw new Error(`${path} ${r.status}`);
  return r;
};
const load = () => (loading ??= (async () => {
  const model = async (path) => ort.InferenceSession.create(new Uint8Array(await (await get(path)).arrayBuffer()), { logSeverityLevel: 3 });
  const det = await model('paddle/det.onnx'), rec = await model('paddle/rec.onnx');
  const table = await model('table/slanet.onnx');
  const json = async (path) => (await get(path)).json();
  return { det, rec, table, dict: await json('paddle/dict.json'), tokens: await json('table/dict.json') };
})().catch((e) => { loading = null; throw e; }));

const canvas = (w, h) => new OffscreenCanvas(w, h);

function tensor(c, mean, std) { // BGR, CHW
  const { width: w, height: h } = c;
  const d = c.getContext('2d').getImageData(0, 0, w, h).data, out = new Float32Array(3 * w * h);
  for (let i = 0; i < w * h; i++) for (let k = 0; k < 3; k++) out[k * w * h + i] = (d[i * 4 + 2 - k] / 255 - mean[k]) / std[k];
  return new ort.Tensor('float32', out, [1, 3, h, w]);
}

async function boxes(det, img) {
  const k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const w = Math.max(32, Math.round(img.width * k / 32) * 32), h = Math.max(32, Math.round(img.height * k / 32) * 32);
  const c = canvas(w, h);
  c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, w, h);
  const out = await det.run({ [det.inputNames[0]]: tensor(c, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]) });
  const p = out[det.outputNames[0]].data, seen = new Uint8Array(w * h), found = [], stack = [];
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || p[s] <= 0.3) continue;
    const pts = [];
    let sum = 0;
    stack.push(s);
    seen[s] = 1;
    while (stack.length) {
      const i = stack.pop();
      pts.push(i);
      sum += p[i];
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < w * h && !seen[j] && p[j] > 0.3) { seen[j] = 1; stack.push(j); }
      }
    }
    if (pts.length < 20 || sum / pts.length < 0.6) continue;
    let mx = 0, my = 0;
    for (const i of pts) { mx += i % w; my += Math.floor(i / w); }
    mx /= pts.length; my /= pts.length;
    let xx = 0, yy = 0, xy = 0;
    for (const i of pts) { const dx = i % w - mx, dy = Math.floor(i / w) - my; xx += dx * dx; yy += dy * dy; xy += dx * dy; }
    // 긴 줄만 기울기를 바로잡는다.
    let a = 0.5 * Math.atan2(2 * xy, xx - yy);
    if (Math.abs(a) > 0.26 || xx < 4 * yy) a = 0;
    const cos = Math.cos(a), sin = Math.sin(a);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const i of pts) {
      const dx = i % w - mx, dy = Math.floor(i / w) - my, u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const bw = u1 - u0 + 1, bh = v1 - v0 + 1, grow = bw * bh * 1.5 / (2 * (bw + bh));
    if (bh < 4) continue;
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, sx = img.width / w, sy = img.height / h;
    found.push({ x: (mx + cu * cos - cv * sin) * sx, y: (my + cu * sin + cv * cos) * sy, w: (bw + 2 * grow) * sx, h: (bh + 2 * grow) * sy, pad: grow * sx, a });
  }
  return found;
}

async function read(rec, dict, img, b) {
  const W = Math.max(16, Math.min(3200, Math.round(48 * b.w / b.h)));
  const c = canvas(W, 48), g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, 48);
  g.scale(W / b.w, 48 / b.h);
  g.translate(b.w / 2, b.h / 2);
  g.rotate(-b.a);
  g.translate(-b.x, -b.y);
  g.drawImage(img, 0, 0);
  const out = await rec.run({ [rec.inputNames[0]]: tensor(c, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]) });
  const t = out[rec.outputNames[0]], [, T, C] = t.dims;
  if (C !== dict.length + 2) throw new Error(`글자 목록 크기 ${C}`);
  let prev = 0, text = '', sure = 0, count = 0;
  for (let s = 0; s < T; s++) {
    const at = s * C;
    let best = 0;
    for (let i = 1; i < C; i++) if (t.data[at + i] > t.data[at + best]) best = i;
    if (best && best !== prev) { text += best === C - 1 ? ' ' : dict[best - 1]; sure += t.data[at + best]; count++; }
    prev = best;
  }
  return { text: text.trim(), conf: count ? sure / count : 0 };
}

// 잘라낸 표 그림 → 칸 목록(몇째 행, 합친 칸 수, 칸 안 글의 자리)
async function cells(session, tokens, img) {
  const ratio = 488 / Math.max(img.width, img.height);
  const w = Math.round(img.width * ratio), h = Math.round(img.height * ratio);
  const c = canvas(488, 488), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  const input = tensor(c, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
  // 그림이 없는 여백은 0으로 둔다.
  for (let k = 0; k < 3; k++) {
    for (let y = 0; y < 488; y++) input.data.fill(0, k * 488 * 488 + y * 488 + (y < h ? w : 0), k * 488 * 488 + (y + 1) * 488);
  }
  const out = Object.values(await session.run({ [session.inputNames[0]]: input }));
  const loc = out.find((t) => t.dims[2] === 8), prob = out.find((t) => t.dims[2] !== 8);
  const [, T, V] = prob.dims;
  if (V !== tokens.length) throw new Error(`표 기호 목록 크기 ${V}`);
  const found = [];
  let row = -1, cell = null, sure = 0, count = 0;
  for (let s = 0; s < T; s++) {
    let best = 0;
    for (let i = 1; i < V; i++) if (prob.data[s * V + i] > prob.data[s * V + best]) best = i;
    const token = tokens[best];
    if (token === 'eos') break;
    sure += prob.data[s * V + best];
    count++;
    if (token === '<tr>') row++;
    if (token === '<td></td>' || token === '<td') {
      const b = Array.from(loc.data.subarray(s * 8, s * 8 + 8), (v) => v * 488 / ratio);
      const xs = [b[0], b[2], b[4], b[6]], ys = [b[1], b[3], b[5], b[7]];
      cell = { row, rs: 1, cs: 1, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      found.push(cell);
    }
    const span = token.match(/(rowspan|colspan)="(\d+)"/);
    if (span && cell) cell[span[1] === 'rowspan' ? 'rs' : 'cs'] = Number(span[2]);
  }
  return { cells: found, sure: count ? sure / count : 0 };
}

self.onmessage = async ({ data: { id, image, kind } }) => {
  try {
    const { det, rec, dict, table, tokens } = await load();
    if (kind === 'table') {
      self.postMessage({ id, result: await cells(table, tokens, image) });
      return;
    }
    const found = await boxes(det, image);
    for (const b of found) Object.assign(b, await read(rec, dict, image, b));
    self.postMessage({ id, result: found.filter((b) => b.text) });
  } catch (e) {
    self.postMessage({ id, error: String(e?.message ?? e) });
  } finally {
    image.close();
  }
};
