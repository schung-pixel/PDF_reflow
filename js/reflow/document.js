import { findTables, inside } from './graphics.js';
// 문서 전체를 보고 정해야 하는 것: 본문 글자 크기, 반복되는 머리말과 꼬리말, 낱말 목록.
import { extractPage } from './extract.js';
import { layoutPage, stitch, fallbackReason } from './layout.js';
import * as ocr from '../ocr/index.js';
import { Spacing } from './spacing.js';

const PAGE_NUMBER = /^[-–—\s|]*(?:page\s*)?(?:\d{1,4}|[ivxl]{1,6})(?:\s*(?:\/|of)\s*\d{1,4})?[-–—\s|]*(?:쪽|페이지)?$/i;
// 반복 문구는 넓은 여백에서 찾고(반복될 때만 숨긴다), 홀로 있는 쪽 번호는 좁은 여백에서만 숨긴다.
const inMargin = (page, y) => y < page.height * 0.13 || y > page.height * 0.91;
const atEdge = (page, y) => y < page.height * 0.09 || y > page.height * 0.91;
const normalize = (s) => s.replace(/\s+/g, '').replace(/\d+/g, '#').toLowerCase();

// 여백에 있는 글자를 높이별 한 줄로 묶는다.
function marginRows(page) {
  const rows = new Map();
  for (const it of page.items) {
    if (!inMargin(page, it.y) || !it.str.trim()) continue;
    const key = Math.round(it.y / 4);
    const row = rows.get(key) ?? rows.get(key - 1) ?? rows.get(key + 1) ?? [];
    if (!row.length) rows.set(key, row);
    row.push(it);
  }
  return [...rows.values()].map((items) => {
    items.sort((a, b) => a.x - b.x);
    return { items, text: items.map((i) => i.str).join('').trim() };
  });
}

// 같은 높이의 글자를 이은 줄 목록 (위에서 아래 순)
function textRows(page) {
  const rows = new Map();
  for (const it of page.items) {
    const key = Math.round(it.y);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(it);
  }
  return [...rows].sort((a, b) => a[0] - b[0]).map(([y, items]) => {
    items.sort((a, b) => a.x - b.x);
    let text = '', right = null;
    for (const it of items) {
      if (right != null && it.x - right > it.size * 0.18) text += ' ';
      text += it.str;
      right = it.x + it.w;
    }
    const last = items[items.length - 1];
    const runs = [];
    let run = null;
    for (const it of items) {
      if (!it.str.trim()) continue;
      if (!run || it.x - run.right > it.size * 1.5) runs.push(run = { left: it.x, right: it.x, size: it.size, chars: 0 });
      run.y = it.y;
      run.right = Math.max(run.right, it.x + it.w);
      run.width = run.right - run.left;
      run.chars += it.str.trim().length;
    }
    return { y, text, left: items[0].x, right, size: last.size, last, runs };
  });
}

// 분석 결과는 문서별로 저장해 두고 다시 쓴다. 분석하는 코드나 pdf.js가 바뀌면 다시 분석한다.
const SOURCES = ['./document.js', './extract.js', './layout.js', './spacing.js', './graphics.js', '../symbols.js'];
let code;
const codeStamp = () => (code ??= Promise.all(SOURCES.map(async (file) => {
  const res = await fetch(new URL(file, import.meta.url));
  if (!res.ok) throw new Error(`${file} ${res.status}`);
  return res.text();
})).then(async (texts) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texts.join('\0')))).join('.'))
  .catch((e) => { code = null; throw e; }));

export class ReflowDocument {
  // release: 글만 뽑고 그리지 않는 곳에서 쓴다. pdf.js가 쪽을 읽으며 풀어 둔 그림을 바로 비운다.
  // memo: 이 문서의 분석 결과를 두는 곳 { load(), save(value) }. 없으면 늘 새로 분석한다.
  constructor(pdf, pdfjs, { release = false, memo = null } = {}) {
    this.pdf = pdf;
    this.pdfjs = pdfjs;
    this.release = release;
    this.memo = memo;
    this.learned = new Set(); // 띄어쓰기 습관을 센 쪽
    this.counted = new Set(); // 저장해 둔 결과에 이미 세어진 쪽. 처음 읽을 때는 다시 세지 않는다.
    this.cache = new Map();
    this.done = new Map();
    this.spacing = new Spacing();
    this.showMargins = false;
  }

  // 머리말과 쪽 번호를 숨길지. 바꾸면 만들어 둔 블록을 버린다.
  setShowMargins(show) {
    if (show === this.showMargins) return;
    this.showMargins = show;
    this.done.clear();
  }

  // 스캔한 쪽은 recognize가 참일 때만 글자를 인식해 채운다.
  async raw(num, recognize = true) {
    if (!this.cache.has(num)) {
      const page = await this.pdf.getPage(num);
      const data = await extractPage(page, this.pdfjs);
      // 그리는 중인 쪽은 pdf.js가 비우지 않는다.
      if (this.release) page.cleanup();
      data.scan = fallbackReason(data) === '스캔한 쪽';
      this.cache.set(num, data);
      if (!this.counted.delete(num)) this.#learn(data);
      // 오래된 것부터 버려 수백 쪽 문서에서도 메모리를 일정하게 둔다.
      if (this.cache.size > 24) this.cache.delete(this.cache.keys().next().value);
    }
    const data = this.cache.get(num);
    if (!recognize || !data.scan || data.scanned) return data;
    // 글자 PDF에 섞인 그림 쪽은 직접 인식해 둔 것이 있을 때만 쓴다.
    if (!await ocr.cached(this.pdf, num) && !await ocr.isScanDoc(this.pdf, this.pdfjs)) return data;
    let result;
    try {
      result = await ocr.read(this.pdf, num);
    } catch (e) {
      // 다음에 다시 해볼 수 있게 저장하지 않는다.
      return { ...data, failed: e.message === 'cancelled' ? 'declined' : true };
    }
    const size = this.bodySize ?? 10;
    const read = {
      num, width: data.width, height: data.height, scan: true, scanned: true, bad: result.bad, regions: result.regions,
      items: result.items.map((it) => ({ str: it.str, x: it.x, y: it.y, w: it.w, size: size * it.rel, bold: false })),
      images: [], paths: [], spaces: [],
    };
    this.cache.set(num, read);
    this.#learn(read);
    return read;
  }

  #learn(page) {
    this.learned.add(page.num);
    // 인식한 글에는 줄 끝 빈칸이 없으므로 그 습관을 세지 않는다.
    for (const { text, right, last } of textRows(page)) {
      this.spacing.learnRow(text);
      const spaced = /\s$/.test(text) || page.spaces.some((s) => Math.abs(s.y - last.y) < last.size * 0.35 &&
        s.x > right - last.size * 0.25 && s.x < right + last.size * 1.2);
      if (!page.scanned) this.spacing.ends[spaced ? 1 : 0]++;
    }
  }

  // 저장해 둔 분석 결과가 있으면 그대로 쓰고, 없으면 분석해 저장한다.
  async prepare() {
    // 분석 전에 읽은 쪽이 있으면 저장해 둔 것과 섞지 않는다.
    const stamp = this.memo && !this.learned.size
      ? await codeStamp().then((hash) => `${this.pdfjs.version} ${hash}`, (e) => console.error(e)) : null;
    if (stamp) {
      const saved = await this.memo.load().catch((e) => console.error(e));
      if (saved?.stamp === stamp && saved.pages === this.pdf.numPages) {
        this.bodySize = saved.bodySize;
        this.repeated = saved.repeated;
        Object.assign(this.spacing, saved.spacing);
        this.counted = new Set(saved.learned);
        return;
      }
    }
    await this.#analyze();
    if (!stamp) return;
    // 이어서 읽는 쪽이 섞이지 않게 지금 상태를 베껴 둔다. 저장하지 못해도 여는 데는 지장이 없다.
    const value = structuredClone({ stamp, pages: this.pdf.numPages, bodySize: this.bodySize, repeated: this.repeated, spacing: { ...this.spacing }, learned: [...this.learned] });
    this.memo.save(value).catch((e) => console.error(e));
  }

  // 문서 전체에 고르게 흩어진 쪽을 표본으로 삼는다. 앞쪽의 목차만 보고 판단하지 않게 한다.
  async #analyze() {
    const n = this.pdf.numPages;
    const sample = [];
    const picks = new Set();
    for (let i = 1; i <= Math.min(n, 5); i++) picks.add(i);
    let scans = 0;
    for (const i of picks) scans += (await this.raw(i, false)).scan;
    // 모두 스캔한 문서라면 더 볼 것이 없다.
    if (scans < picks.size) for (let k = 0; k < 16; k++) picks.add(1 + Math.floor((k + 0.5) * n / 16));
    for (const i of [...picks].sort((a, b) => a - b)) {
      const page = await this.raw(i, false);
      if (!page.scan) sample.push(page);
    }

    // 본문 크기는 긴 줄에서만 센다. 표와 각주의 잔글씨가 많아도 흔들리지 않는다.
    // 본문 크기는 표 바깥의 긴 줄에서 센다. 표, 각주, 참고문헌의 잔글씨에 흔들리지 않게,
    // 긴 줄이 가장 많은 크기의 1/4 이상 쓰인 크기 중에서는 큰 쪽을 본문으로 본다.
    const sizes = new Map();
    const lines = sample.map((p) => ({ page: p, rows: textRows(p) }));
    for (const { page, rows } of lines) {
      const tables = findTables(page);
      // 표의 칸들이 한 줄로 이어지지 않게, 넓은 틈에서 끊은 조각의 길이를 본다.
      for (const r of rows.flatMap((row) => row.runs)) {
        if (r.width <= page.width * 0.3 || tables.some((t) => inside(t, [(r.left + r.right) / 2, r.y], 2))) continue;
        const k = Math.round(r.size * 2) / 2;
        sizes.set(k, (sizes.get(k) || 0) + r.chars);
      }
    }
    this.spacing.detectWordWrap(lines.map((l) => l.rows));
    const most = Math.max(0, ...sizes.values());
    // 제목 크기가 본문으로 뽑히지 않게 상한을 둔다.
    const usual = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
    this.bodySize = Math.max(usual, ...[...sizes].filter(([k, n]) => n >= most / 4 && k <= usual * 1.5).map(([k]) => k));

    const seen = new Map();
    for (const p of sample) {
      for (const key of new Set(marginRows(p).map((r) => normalize(r.text)))) seen.set(key, (seen.get(key) || 0) + 1);
    }
    const need = Math.max(2, Math.ceil(sample.length * 0.4));
    this.repeated = new Set([...seen].filter(([, c]) => c >= need).map(([k]) => k));
  }

  // 장마다 바뀌는 머리말은 앞뒤 쪽과 견주어 찾는다.
  async #nearby(num) {
    const seen = new Map();
    for (const d of [-4, -2, -1, 1, 2, 4]) {
      if (num + d < 1 || num + d > this.pdf.numPages) continue;
      for (const key of new Set(marginRows(await this.raw(num + d, false)).map((r) => normalize(r.text)))) {
        seen.set(key, (seen.get(key) || 0) + 1);
      }
    }
    return new Set([...seen].filter(([, c]) => c >= 2).map(([k]) => k));
  }

  #hidden(page, nearby) {
    const set = new Set();
    for (const row of marginRows(page)) {
      const key = normalize(row.text);
      if (this.repeated.has(key) || nearby.has(key) || (PAGE_NUMBER.test(row.text) && atEdge(page, row.items[0].y))) row.items.forEach((i) => set.add(i));
    }
    return set;
  }

  async blocks(num) {
    const page = await this.raw(num);
    if (page.failed) return [{ type: 'original', reason: page.failed === 'declined' ? '글자를 인식하지 않은 쪽' : '글자를 인식하지 못한 쪽', page: num, y: 0, retry: true }];
    const hidden = this.showMargins ? new Set() : this.#hidden(page, await this.#nearby(num));
    return layoutPage(page, {
      bodySize: this.bodySize,
      spacing: this.spacing,
      isRepeated: (_, it) => hidden.has(it),
    });
  }

  // 한 쪽 분량의 블록. 앞뒤 쪽과 이어 붙인 뒤 이 쪽에서 시작하는 것만 남긴다.
  // 뒤로 두 쪽까지 보아 세 쪽에 걸친 문단도 끊기지 않는다.
  async page(num) {
    const all = [];
    // 스캔한 쪽은 인식에 시간이 걸려 그 쪽만 처리하고, 앞뒤 쪽과 잇지 않는다.
    const alone = (await this.raw(num, false)).scan;
    for (let i = Math.max(1, num - 1); i <= Math.min(this.pdf.numPages, num + 2); i++) {
      if (i !== num && (alone || (await this.raw(i, false)).scan)) continue;
      let blocks = this.done.get(i);
      if (!blocks) {
        blocks = await this.blocks(i);
        if (!blocks[0]?.retry) this.done.set(i, blocks);
        if (this.done.size > 40) this.done.delete(this.done.keys().next().value);
      }
      all.push(...blocks);
    }
    return stitch(all, this.spacing).filter((b) => b.page === num);
  }

  // 여러 쪽을 이어서 처리한다.
  async range(nums) {
    const all = [];
    for (const num of nums) all.push(...await this.blocks(num));
    return stitch(all, this.spacing);
  }
}
