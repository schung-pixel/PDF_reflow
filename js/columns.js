// 2단 문서의 '단 맞춤': 한 쪽을 읽는 순서대로 화면 폭에 맞출 영역들로 나눈다.
// 두 단에 걸친 제목, 그림, 표는 잘리지 않게 따로 전체 폭 영역으로 둔다.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { extractPage } from './reflow/extract.js';
import { columnLayout, TITLED } from './reflow/layout.js';

const SAMPLE = 6; // 2단 문서인지 가릴 때 보는 쪽 수
const PAD = 5; // 영역 둘레에 남기는 여백(pt)
const PAGE_NUMBER = /^[\s\-–—·•|[\]()]*(\d{1,4}|[ivxl]{1,7})[\s\-–—·•|[\]().]*$/i;
const textOf = (chunk) => chunk.runs.map((r) => r.text).join('').trim();
// 목록의 글머리표나 번호. 표의 칸으로 세지 않는다.
const LABEL = /^([•·▪‣–-]|\(?\d{1,3}[.)\]]|\[\d{1,3}\]|\(?[a-z][.)])$/i;

const pages = new WeakMap(); // pdf → 쪽 번호 → 뽑아낸 것
function read(pdf, num) {
  if (!pages.has(pdf)) pages.set(pdf, new Map());
  const made = pages.get(pdf);
  if (!made.has(num)) {
    made.set(num, pdf.getPage(num).then((page) => extractPage(page, pdfjs)).then((data) => ({ data, ...columnLayout(data) })));
  }
  return made.get(num);
}

// 처음 몇 쪽을 보고 2단 문서이면 단 사이의 자리(쪽 폭에 대한 비율)를, 아니면 false를 돌려준다.
export async function detect(pdf, stopped = () => false) {
  const found = [];
  let counted = 0;
  for (let n = 1; n <= Math.min(SAMPLE, pdf.numPages); n++) {
    if (stopped()) return null;
    const { data, chunks, gutter } = await read(pdf, n);
    if (chunks.length < 20) continue; // 표지나 그림만 있는 쪽
    counted++;
    if (gutter != null) found.push(gutter / data.width);
  }
  if (!found.length || found.length < Math.ceil(counted / 2)) return false;
  found.sort((a, b) => a - b);
  return found[found.length >> 1];
}

const join = (list, key, pick) => pick(...list.map((e) => e[key]));
const extent = (list) => ({ x0: join(list, 'x0', Math.min), y0: join(list, 'y0', Math.min), x1: join(list, 'x1', Math.max), y1: join(list, 'y1', Math.max) });

// 한 쪽의 영역들: [{ side: 'full' | 'left' | 'right', x, y, w, h }] (쪽 크기에 대한 비율).
// 단이 없는 쪽이면 null (여백만 잘라 통째로 보인다).
export async function regions(pdf, num, common) {
  const { data, chunks, boxes, gutter: own } = await read(pdf, num);
  return split(data, chunks, boxes, own ?? borrow(data, chunks, common));
}

// 왼쪽 단만 있는 마지막 쪽처럼 스스로는 알 수 없는 쪽에는 문서의 단 자리를 쓴다.
function borrow(data, chunks, common) {
  if (!common) return null;
  const x = common * data.width;
  const narrow = chunks.filter((c) => c.x1 - c.x0 < data.width * 0.55);
  const crossing = chunks.filter((c) => c.x0 < x - 4 && c.x1 > x + 4);
  return narrow.filter((c) => c.x1 - c.x0 > data.width * 0.28).length >= 6 && crossing.length <= chunks.length * 0.1 ? x : null;
}

export function split(data, chunks, boxes, gutter) {
  if (gutter == null) return null;
  const { width, height } = data;
  // 원고의 여백에 붙은 줄 번호는 뺀다.
  const numbering = chunks.filter((c) => /^\d{1,4}$/.test(textOf(c)) && (c.x1 < width * 0.12 || c.x0 > width * 0.88));
  const lineNumbers = new Set(numbering.length >= 10 ? numbering : []);
  // 위아래 여백의 쪽 번호는 뺀다. 문단에 이어지는 짧은 줄("2019." 따위)은 남긴다.
  const follows = (c) => chunks.some((p) => p !== c && c.y - p.y > 0 && c.y - p.y < c.size * 1.6 && Math.abs(p.x0 - c.x0) < c.size * 3);
  const lines = chunks
    .filter((c) => !lineNumbers.has(c) && !((c.y < height * 0.09 || c.y > height * 0.9) && PAGE_NUMBER.test(textOf(c)) && !follows(c)))
    .map((c) => ({ x0: c.x0, x1: c.x1, y0: c.y - c.size, y1: c.y + c.size * 0.25, size: c.size, text: textOf(c) }));
  if (!lines.length) return null;
  const size = lines.map((l) => l.size).sort((a, b) => a - b)[lines.length >> 1];
  const all = [...lines, ...boxes.map((b) => ({ x0: Math.max(0, b.x0), y0: Math.max(0, b.y0), x1: Math.min(width, b.x1), y1: Math.min(height, b.y1) }))];

  // 두 단에 걸친 것이 있는 높이
  const wide = all.filter((e) => e.x0 < gutter - 6 && e.x1 > gutter + 6).sort((a, b) => a.y0 - b.y0);
  let full = [];
  for (const { y0, y1 } of wide) {
    const last = full.at(-1);
    if (last && y0 - last[1] < size * 2) last[1] = Math.max(last[1], y1);
    else full.push([y0, y1]);
  }
  // 설명 위아래에 나란히 놓인 그림 두 칸은 하나의 넓은 그림이다. 함께 전체 폭에 둔다.
  const sideOf = (e) => ((e.x0 + e.x1) / 2 < gutter ? 'left' : 'right');
  const panels = boxes.filter((b) => b.y1 - b.y0 > size * 3);
  const captions = lines.filter((l) => TITLED.test(l.text) && l.x0 < gutter - 6 && l.x1 > gutter + 6);
  for (const band of full) {
    if (!captions.some((l) => l.y0 >= band[0] - 1 && l.y1 <= band[1] + 1)) continue; // 두 단에 걸친 설명이 있을 때만
    for (const near of [(b) => b.y1 <= band[0] + size && b.y1 > band[0] - size * 3, (b) => b.y0 >= band[1] - size && b.y0 < band[1] + size * 3]) {
      const touching = panels.filter(near);
      const [left, right] = ['left', 'right'].map((side) => touching.filter((b) => sideOf(b) === side));
      if (!left.some((a) => right.some((b) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > size * 2))) continue;
      band[0] = Math.min(band[0], ...touching.map((b) => b.y0));
      band[1] = Math.max(band[1], ...touching.map((b) => b.y1));
    }
  }
  // 괘선 없는 넓은 표: 양쪽에 칸이 둘 이상인 줄이 잇달으면 단으로 나누지 않는다.
  const rows = [];
  for (const l of [...lines].sort((a, b) => a.y1 - b.y1)) {
    if (rows.length && l.y1 - rows.at(-1)[0].y1 < size * 0.4) rows.at(-1).push(l);
    else rows.push([l]);
  }
  let run = [];
  for (const row of [...rows, []]) {
    const tabular = ['left', 'right'].every((side) => row.filter((e) => sideOf(e) === side && !LABEL.test(e.text)).length >= 2);
    if (tabular && (!run.length || row[0].y1 - run.at(-1)[0].y1 < size * 3)) { run.push(row); continue; }
    if (run.length >= 3) full.push([Math.min(...run.flat().map((e) => e.y0)), Math.max(...run.flat().map((e) => e.y1))]);
    run = tabular ? [row] : [];
  }
  full = full.sort((a, b) => a[0] - b[0]).reduce((made, [y0, y1]) => {
    const last = made.at(-1);
    if (last && y0 <= last[1] + size * 0.5) last[1] = Math.max(last[1], y1);
    else made.push([y0, y1]);
    return made;
  }, []);

  const rest = all.filter((e) => !full.some(([y0, y1]) => (e.y0 + e.y1) / 2 >= y0 - 1 && (e.y0 + e.y1) / 2 <= y1 + 1));

  // 전체 폭 사이사이의 단 부분. 몇 줄 안 되면 전체 폭에 붙인다.
  const bands = [];
  let from = -Infinity;
  for (const [y0, y1] of [...full, [Infinity, Infinity]]) {
    const between = rest.filter((e) => (e.y0 + e.y1) / 2 > from && (e.y0 + e.y1) / 2 < y0);
    if (between.length) {
      const box = extent(between);
      if (box.y1 - box.y0 < size * 4) bands.push({ full: between });
      else bands.push({ left: between.filter((e) => sideOf(e) === 'left'), right: between.filter((e) => sideOf(e) === 'right') });
    }
    const inside = all.filter((e) => (e.y0 + e.y1) / 2 >= y0 - 1 && (e.y0 + e.y1) / 2 <= y1 + 1);
    if (inside.length) bands.push({ full: inside });
    from = y1;
  }
  if (!bands.some((b) => b.left)) return null;

  // 두 단은 같은 배율로 보이게 폭을 맞춘다.
  const column = (side) => bands.flatMap((b) => b[side] ?? []);
  const [left, right] = ['left', 'right'].map((side) => (column(side).length ? extent(column(side)) : null));
  const span = Math.max(left ? left.x1 - left.x0 : 0, right ? right.x1 - right.x0 : 0);
  const content = extent(all);
  const region = (side, list, x0, x1) => {
    const { y0, y1 } = extent(list);
    const a = Math.max(0, x0 - PAD), b = Math.min(width, x1 + PAD);
    const top = Math.max(0, y0 - PAD), bottom = Math.min(height, y1 + PAD);
    return { side, x: a / width, y: top / height, w: (b - a) / width, h: (bottom - top) / height };
  };
  const made = [];
  let last = null;
  for (const b of bands) {
    if (b.full) {
      // 이어지는 전체 폭 부분은 하나로 합친다.
      if (last) last.push(...b.full);
      else made.push({ side: 'full', list: (last = [...b.full]) });
      continue;
    }
    last = null;
    if (b.left.length) made.push({ side: 'left', list: b.left });
    if (b.right.length) made.push({ side: 'right', list: b.right });
  }
  return made.map(({ side, list }) => {
    if (side === 'full') return region(side, list, content.x0, content.x1);
    const x0 = (side === 'left' ? left : right).x0;
    return region(side, list, x0, x0 + span);
  });
}
