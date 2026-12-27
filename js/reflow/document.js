import { findTables, inside } from './graphics.js';
// 문서 전체를 보고 정해야 하는 것: 본문 글자 크기, 반복되는 머리말과 꼬리말, 낱말 목록.
import { extractPage } from './extract.js';
import { layoutPage, stitch } from './layout.js';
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

export class ReflowDocument {
  constructor(pdf, pdfjs) {
    this.pdf = pdf;
    this.pdfjs = pdfjs;
    this.cache = new Map();
    this.done = new Map();
    this.spacing = new Spacing();
  }

  async raw(num) {
    if (!this.cache.has(num)) {
      const page = await this.pdf.getPage(num);
      const data = await extractPage(page, this.pdfjs);
      this.cache.set(num, data);
      this.#learn(data);
      // 오래된 것부터 버려 수백 쪽 문서에서도 메모리를 일정하게 둔다.
      if (this.cache.size > 24) this.cache.delete(this.cache.keys().next().value);
    }
    return this.cache.get(num);
  }

  #learn(page) {
    for (const { text, right, last } of textRows(page)) {
      this.spacing.learnRow(text);
      const spaced = /\s$/.test(text) || page.spaces.some((s) => Math.abs(s.y - last.y) < last.size * 0.35 &&
        s.x > right - last.size * 0.25 && s.x < right + last.size * 1.2);
      this.spacing.ends[spaced ? 1 : 0]++;
    }
  }

  // 문서 전체에 고르게 흩어진 쪽을 표본으로 삼는다. 앞쪽의 목차만 보고 판단하지 않게 한다.
  async prepare() {
    const n = this.pdf.numPages;
    const sample = [];
    const picks = new Set();
    for (let i = 1; i <= Math.min(n, 5); i++) picks.add(i);
    for (let k = 0; k < 16; k++) picks.add(1 + Math.floor((k + 0.5) * n / 16));
    for (const i of [...picks].sort((a, b) => a - b)) sample.push(await this.raw(i));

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
      for (const key of new Set(marginRows(await this.raw(num + d)).map((r) => normalize(r.text)))) {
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
    const hidden = this.#hidden(page, await this.#nearby(num));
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
    for (let i = Math.max(1, num - 1); i <= Math.min(this.pdf.numPages, num + 2); i++) {
      if (!this.done.has(i)) {
        this.done.set(i, await this.blocks(i));
        if (this.done.size > 40) this.done.delete(this.done.keys().next().value);
      }
      all.push(...this.done.get(i));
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
