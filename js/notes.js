// 주석: 형광펜, 밑줄, 취소선, 메모. 원본 쪽 위에 표시하고 파일 기록에 저장한다.
// 리플로우에서 남긴 것도 원본 좌표를 찾아 저장한다(js/locate.js). 좌표는 PDF 좌표라 화면 크기가 달라져도 제자리에 있고, PDF로 내보낼 때 그대로 쓴다.
import { unmark } from './split.js';
import { wordRange, wordText } from './words.js';
import { initPick, showPick, hidePick } from './pick.js';
import { holding } from './press.js';
import { onDraw } from './page.js';
import { textRects, mergeLines, letters } from './marks.js';
import * as book from './booknotes.js';
import * as reflow from './locate.js';
import { toast } from './ui.js';
import { app, setApp } from './settings.js';

export const KINDS = { highlight: '형광펜', underline: '밑줄', strike: '취소선', memo: '메모' };
// 형광펜 색. 노랑은 따로 적지 않는다. 값은 PDF로 내보낼 때의 색.
const COLORS = { yellow: ['노랑', [255, 222, 33]], green: ['초록', [123, 227, 107]], blue: ['파랑', [110, 193, 255]], pink: ['분홍', [255, 143, 192]] };
const colored = (color) => (color && color !== 'yellow' && COLORS[color] ? { color } : {});
const $ = (id) => document.getElementById(id);
let file = null;
let persist = () => {};
let pending = null; // 지금 선택한 글자
let placing = false;
let pdfOf = () => null;
let onState = () => {}; // 'place' | null
let draft = null; // 열린 주석 창에 쓴 글을 저장하는 함수

export function useFile(next, save) {
  file = next;
  persist = save;
  setPlacing(false);
  hideBar();
  repaint();
}

const isBook = () => file?.kind === 'epub';
// 강조를 그리지 못하는 오래된 브라우저에서는 EPUB에 표시 버튼을 내놓지 않는다.
export const canMark = () => !(isBook() && !globalThis.CSS?.highlights);
const isReflow = () => !!file && !isBook() && !$('content').classList.contains('pages');
export const repaint = () => (isReflow() ? book.paint(reflow.inReflow(list()), reflow.SKIP) : book.paint(isBook() ? list() : []));
export const rangeOf = (note) => {
  if (isBook()) return book.rangeOf(note);
  const [found] = reflow.inReflow([note]);
  if (!found) return null;
  const section = document.querySelector(`#content section[data-page="${found.page}"]`);
  const { at } = letters(section, reflow.SKIP);
  const range = document.createRange();
  range.setStart(...at[found.start]);
  range.setEnd(at[found.end - 1][0], at[found.end - 1][1] + 1);
  return range;
};

const list = () => (file?.notes ?? []);
// 한 번에 남긴 주석이 두 쪽에 걸치면 group이 같다. 목록에는 하나만 보인다.
export const notes = () => list().filter((n, i, all) => !n.group || all.findIndex((m) => m.group === n.group) === i).sort((a, b) => a.page - b.page || (a.start != null ? a.start - b.start : b.rects[0][3] - a.rects[0][3]));

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// PDF 좌표 사각형 → 쪽 안 비율
function place(paper, [x1, y1, x2, y2]) {
  const vp = paper.viewport;
  const [a, b] = vp.convertToViewportPoint(x1, y1), [c, d] = vp.convertToViewportPoint(x2, y2);
  return { left: Math.min(a, c) / vp.width, top: Math.min(b, d) / vp.height, width: Math.abs(c - a) / vp.width, height: Math.abs(d - b) / vp.height };
}

// 여백을 자른 쪽이나 단 맞춤에서는 바깥 여백에 놓인 메모가 화면 밖이 된다. 보이는 곳의 가장자리로 옮겨 보인다.
export function shown(paper, note, rect) {
  const p = place(paper, rect), c = paper.crop;
  if (!c || note.kind !== 'memo') return p;
  const x = p.left + p.width / 2, y = p.top + p.height / 2;
  const side = paper.region?.side, edge = paper.edge ?? { top: true, bottom: true };
  if ((side === 'left' && x > 0.5) || (side === 'right' && x < 0.5)) return p; // 다른 단의 것이다.
  if ((y < c.y && !edge.top) || (y > c.y + c.h && !edge.bottom)) return p; // 다른 영역의 것이다.
  const within = (v, from, to) => Math.min(Math.max(v, from), to);
  return { ...p, left: within(p.left, c.x, c.x + c.w - p.width), top: within(p.top, c.y, c.y + c.h - p.height) };
}
// 그 주석이 이 종이의 보이는 곳에 있는가
export function showing(paper, note) {
  if (!note.rects?.[0]) return null;
  const p = shown(paper, note, note.rects[0]), c = paper.region;
  if (!c) return p;
  const x = p.left + p.width / 2, y = p.top + p.height / 2;
  return x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h ? p : null;
}

// 화면 사각형 → PDF 좌표 사각형
function toPdf(paper, box) {
  const vp = paper.viewport, r = paper.getBoundingClientRect();
  const point = (x, y) => vp.convertToPdfPoint((x - r.left) / r.width * vp.width, (y - r.top) / r.height * vp.height);
  const [ax, ay] = point(box.left, box.top), [bx, by] = point(box.right, box.bottom);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)].map((n) => Math.round(n * 100) / 100);
}

function draw(paper) {
  const layer = paper.querySelector('.marks');
  const nodes = [];
  for (const note of list().filter((n) => n.page === Number(paper.dataset.page))) {
    for (const rect of note.rects) {
      const p = shown(paper, note, rect);
      const mark = document.createElement('div');
      mark.className = `mark ${note.kind}${note.comment && note.kind !== 'memo' ? ' noted' : ''}`;
      if (note.color) mark.dataset.color = note.color;
      for (const k of ['left', 'top', 'width', 'height']) mark.style[k] = `${p[k] * 100}%`;
      nodes.push(mark);
    }
  }
  layer.replaceChildren(...nodes);
}
onDraw(draw);
const redraw = () => {
  document.querySelectorAll('.paper').forEach(draw);
  repaint();
};

function change(mutate) {
  if (!file) return;
  file.notes = mutate(list());
  persist(file.id, mutate);
  redraw();
}

// ── 글자를 선택하면 곁에 팝업이 뜬다 ──
function hideBar() {
  pending = null;
  hidePick();
}
function unselect() {
  window.getSelection().removeAllRanges();
  hideBar();
}
// 팝업의 단추. 메모는 형광펜에 글을 붙인 것이다.
async function act(name, color) {
  if (!pending) return;
  if (name === 'copy') {
    await navigator.clipboard.writeText(pending.copy).catch(console.error);
    return unselect();
  }
  if (color) setApp({ hlColor: color }); // 다음 형광펜(메모)도 이 색
  const note = await mark(name === 'underline' ? 'underline' : 'highlight');
  if (name === 'memo' && note) edit(note);
}

function readSelection() {
  if (holding()) return; // 길게 누른 낱말이 문장으로 넓어진 뒤에 읽는다.
  const sel = window.getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return hideBar();
  // 낱말 중간에서 끊어 골라도 낱말 전체를 쓴다.
  const range = wordRange(sel.getRangeAt(0));
  if (isBook()) {
    const found = book.selected(range);
    if (!found.length) return hideBar();
    pending = { text: unmark(wordText(sel)).replace(/\s+/g, ' ').trim(), copy: unmark(wordText(sel)), pages: found };
    showPick(range, canMark());
    return;
  }
  const byPage = new Map();
  for (const { node, rect } of textRects(range)) {
    const paper = node.parentElement?.closest('.textLayer')?.parentElement;
    if (!paper) continue;
    if (!byPage.has(paper)) byPage.set(paper, []);
    // 높이는 글자 조각의 상자를 쓴다. 선택 사각형은 글자보다 위로 잡힌다.
    const { top, bottom, height } = node.parentElement.getBoundingClientRect();
    byPage.get(paper).push({ left: rect.left, right: rect.right, top, bottom, height });
  }
  const text = unmark(wordText(sel)).replace(/\s+/g, ' ').trim();
  if (byPage.size) {
    // 단 맞춤에서는 한 쪽이 여러 장으로 나뉘어 있다. 단을 넘겨 고른 것도 쪽마다 주석 하나다.
    const pages = new Map();
    for (const [paper, rects] of byPage) {
      const page = Number(paper.dataset.page);
      if (!pages.has(page)) pages.set(page, { page, rotate: paper.viewport.rotation, rects: [] });
      pages.get(page).rects.push(...mergeLines(rects).map((r) => toPdf(paper, r)));
    }
    pending = { text, pages: [...pages.values()] };
  } else {
    const found = isReflow() ? reflow.selected(range) : [];
    if (!found.length) return hideBar();
    pending = { text, reflow: found };
  }
  pending.copy = unmark(wordText(sel));
  showPick(range, true);
}

// 리플로우에서 고른 글자를 원본 쪽의 좌표로. 못 찾으면 빈 목록.
async function originalPlaces(pdf, sel) {
  const { parts, done } = await reflow.inOriginal(pdf, sel);
  try {
    const byPage = new Map();
    for (const { box, range } of parts) {
      const rects = textRects(range).map(({ node, rect }) => {
        const { top, bottom, height } = node.parentElement.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top, bottom, height };
      });
      if (!byPage.has(box)) byPage.set(box, []);
      byPage.get(box).push(...mergeLines(rects).map((r) => toPdf(box, r)));
    }
    return [...byPage].filter(([, rects]) => rects.length).map(([box, rects]) => ({ page: Number(box.dataset.page), rotate: box.viewport.rotation, rects }));
  } finally {
    done();
  }
}

async function mark(kind) {
  if (!pending) return null;
  const chosen = pending, target = file, group = newId();
  const color = kind === 'highlight' ? colored(app.hlColor) : {}; // 마지막에 고른 색으로 칠한다.
  window.getSelection().removeAllRanges();
  hideBar();
  let made = [];
  if (chosen.pages) made = chosen.pages.map((where) => ({ id: newId(), kind, ...color, ...where, text: chosen.text, comment: '' }));
  else {
    for (const sel of chosen.reflow) {
      const { page, start, end, key } = sel;
      const where = await originalPlaces(pdfOf(), sel).catch((e) => { console.error(e); return []; });
      made.push(...where.map((w) => ({ id: newId(), kind, ...color, ...w, text: chosen.reflow.length > 1 ? key : chosen.text, comment: '', at: { page, start, end, key } })));
    }
    if (file !== target) return null;
    if (!made.length) {
      toast('원본에서 위치를 찾지 못했습니다. 원본 화면에서 표시해 주세요.');
      return null;
    }
    if (made.length > 1) made = made.map((n) => ({ ...n, group }));
  }
  change((all) => [...all, ...made]);
  return made[0];
}

// ── 주석 하나를 고치는 창 ──
export function edit(note, fresh = false) {
  $('note-kind').textContent = note.start != null ? KINDS[note.kind] : `${note.page}쪽 ${KINDS[note.kind]}`;
  $('note-quote').textContent = note.text ?? '';
  $('note-quote').hidden = !note.text;
  $('note-text').value = note.comment ?? '';
  // 형광펜, 밑줄, 취소선은 여기서 바꾼다.
  let style = note.kind, color = note.color ?? 'yellow';
  $('note-style').hidden = note.kind === 'memo';
  const paintStyle = () => {
    for (const b of $('note-style').children) b.setAttribute('aria-pressed', String(b.dataset.value === style));
    $('note-color').hidden = style !== 'highlight';
    for (const b of $('note-color').children) b.setAttribute('aria-pressed', String(b.dataset.value === color));
  };
  let picked = false;
  $('note-color').onclick = (e) => {
    if (!e.target.dataset.value) return;
    color = e.target.dataset.value;
    picked = true;
    paintStyle();
  };
  $('note-style').onclick = (e) => {
    const value = e.target.dataset.value;
    if (!value) return;
    style = value;
    $('note-kind').textContent = note.start != null ? KINDS[style] : `${note.page}쪽 ${KINDS[style]}`;
    paintStyle();
  };
  paintStyle();
  const target = file;
  const same = (n) => n.id === note.id || (!!note.group && n.group === note.group);
  let removed = false;
  let last = [note.comment ?? '', note.kind, note.color ?? 'yellow']; // 마지막으로 저장한 것
  // closing이 아니면 창을 둔 채 저장한다(앱이 가려질 때). 그때는 빈 메모를 지우지 않는다.
  draft = (closing) => {
    const comment = $('note-text').value.trim();
    if (file !== target) return;
    if (picked && !removed) setApp({ hlColor: color }); // 다음 형광펜도 이 색
    if (removed || (note.kind === 'memo' && !comment)) {
      if (closing) change((all) => all.filter((n) => !same(n)));
    } else if (fresh) change((all) => [...all.filter((n) => !same(n)), { ...note, comment }]);
    else if (comment !== last[0] || style !== last[1] || color !== last[2]) {
      last = [comment, style, color];
      change((all) => all.map((n) => {
        if (!same(n)) return n;
        const { color: old, ...rest } = n;
        return { ...rest, comment, kind: style, ...(style === 'highlight' ? colored(color) : {}) };
      }));
    }
  };
  $('note-save').onclick = () => $('note').close();
  $('note-delete').hidden = fresh;
  $('note-delete').onclick = () => {
    removed = true;
    $('note').close();
  };
  $('note').showModal();
}

// 뒤로 가기나 바깥을 눌러 닫아도 쓴 글을 잃지 않는다.
function closed() {
  if ($('note').open) return; // 닫힌 알림이 늦게 와, 그 사이에 새 창이 열렸다.
  draft?.(true);
  draft = null;
}
// 문서를 바꾸기 전에 부른다. close 알림은 늦게 오므로 먼저 저장하고 닫는다.
export function flushNote() {
  if (!$('note').open) return;
  draft?.(true);
  draft = null;
  $('note').close();
}

export function setPlacing(on) {
  const changed = placing !== on;
  placing = on;
  if (changed) onState(on ? 'place' : null);
}

// 쪽을 누르면: 메모 놓기, 또는 누른 곳의 주석 열기.
function tap(e) {
  if (isBook()) {
    if (!window.getSelection().isCollapsed || e.target.closest?.('[data-go], button')) return;
    const hit = book.at(list(), e.clientX, e.clientY);
    if (hit) { e.preventDefault(); edit(hit); }
    return;
  }
  const paper = e.target.closest?.('.paper');
  if (!window.getSelection().isCollapsed) return;
  if (!paper) {
    if (!isReflow() || e.target.closest?.('button')) return;
    if (placing) {
      e.preventDefault();
      setPlacing(false);
      placeInReflow(e.clientX, e.clientY).catch(console.error);
      return;
    }
    const hit = book.at(reflow.inReflow(list()), e.clientX, e.clientY, reflow.SKIP);
    if (hit) { e.preventDefault(); edit(hit.of); }
    return;
  }
  const r = paper.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  const page = Number(paper.dataset.page);
  if (placing) {
    e.preventDefault();
    setPlacing(false);
    const half = 9 * r.width / paper.viewport.width; // 쪽에서 18pt 크기
    const rect = toPdf(paper, { left: e.clientX - half, right: e.clientX + half, top: e.clientY - half, bottom: e.clientY + half });
    return edit({ id: newId(), kind: 'memo', page, rects: [rect], text: '', comment: '' }, true);
  }
  const slack = 4 / r.width;
  const hit = list().filter((n) => n.page === page).reverse().find((n) => n.rects.some((rect) => {
    const p = shown(paper, n, rect);
    return x >= p.left - slack && x <= p.left + p.width + slack && y >= p.top - slack && y <= p.top + p.height + slack;
  }));
  if (hit) { e.preventDefault(); edit(hit); }
}

// 리플로우에서 누른 낱말에 메모를 건다. 원본 쪽에서는 그 줄의 바깥 여백에 놓는다.
async function placeInReflow(x, y) {
  const found = document.caretRangeFromPoint?.(x, y) ?? document.caretPositionFromPoint?.(x, y);
  const node = found?.startContainer ?? found?.offsetNode;
  if (node?.nodeType !== 3 || !node.parentElement.closest('#content section')) return toast('글이 있는 곳을 눌러 주세요.');
  const text = node.data;
  let start = Math.max(0, Math.min(found.startOffset ?? found.offset, text.length - 1)), end = start;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  while (end < text.length && (end - start < 12 || !/\s/.test(text[end]))) end++;
  while (start > 0 && end - start < 12) start--; // 글 끝이면 앞으로 늘린다.
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const [sel] = reflow.selected(range), words = range.toString().replace(/\s+/g, ' ').trim(); // 목록에 보일 그 자리의 말
  const target = file, pdf = pdfOf();
  const [where] = sel ? await originalPlaces(pdf, sel).catch((e) => { console.error(e); return []; }) : [];
  if (file !== target) return;
  if (!where) return toast('원본에서 위치를 찾지 못했습니다. 원본 화면에서 메모해 주세요.');
  const [left, , right] = (await pdf.getPage(where.page)).view;
  const [x1, y1, , y2] = where.rects[0], mid = (y1 + y2) / 2;
  const at = x1 < (left + right) / 2 ? left + 6 : right - 24;
  const rect = [at, mid - 9, at + 18, mid + 9].map((n) => Math.round(n * 100) / 100);
  edit({ id: newId(), kind: 'memo', page: where.page, rects: [rect], text: words, comment: '', at: { page: sel.page, start: sel.start, end: sel.end, key: sel.key } }, true);
}

export function initNotes(getPdf, state) {
  pdfOf = getPdf;
  onState = state;
  let timer = 0;
  initPick((name, color) => act(name, color).catch(console.error));
  document.addEventListener('selectionchange', () => {
    clearTimeout(timer);
    timer = setTimeout(readSelection, 250);
  });
  $('content').addEventListener('click', tap);
  $('note').addEventListener('close', closed);
  // 앱이 가려진 사이에 꺼져도 쓰던 글이 남게 한다.
  document.addEventListener('visibilitychange', () => { if (document.hidden && $('note').open) draft?.(false); });
}

// ── PDF로 내보내기: pdf.js의 주석 저장 형식으로 바꿔 넣는다 ──
function serialize(note) {
  const xs = note.rects.flatMap((r) => [r[0], r[2]]), ys = note.rects.flatMap((r) => [r[1], r[3]]);
  const rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const base = { pageIndex: note.page - 1, rect, rotation: 0, date: new Date(), user: '' };
  if (note.comment) base.popup = { contents: note.comment, rect: [rect[2], rect[3] - 100, rect[2] + 180, rect[3]] };
  if (note.kind === 'underline' || note.kind === 'strike') {
    // 화면에서 글자 아래쪽이 PDF 좌표의 어느 쪽인지는 쪽 회전에 따라 다르다.
    const f = note.kind === 'strike' ? 0.58 : 0.04;
    const points = note.rects.map(([x1, y1, x2, y2]) => {
      if (note.rotate === 90) { const x = x2 - f * (x2 - x1); return [x, y1, x, y2]; }
      if (note.rotate === 270) { const x = x1 + f * (x2 - x1); return [x, y1, x, y2]; }
      const y = note.rotate === 180 ? y2 - f * (y2 - y1) : y1 + f * (y2 - y1);
      return [x1, y, x2, y];
    });
    return {
      ...base, annotationType: 15, color: [211, 47, 47], opacity: 1, thickness: 0.6,
      paths: { points, lines: points.map(([x1, y1, x2, y2]) => [NaN, NaN, NaN, NaN, x1, y1, NaN, NaN, NaN, NaN, x2, y2]) },
    };
  }
  return {
    ...base, annotationType: 9, color: COLORS[note.color ?? 'yellow']?.[1] ?? COLORS.yellow[1], opacity: 0.6,
    quadPoints: note.rects.flatMap(([x1, y1, x2, y2]) => [x1, y2, x2, y2, x1, y1, x2, y1]),
    outlines: note.rects.map(([x1, y1, x2, y2]) => [x1, y1, x2, y1, x2, y2, x1, y2]),
  };
}

// 글로 내보내기. where는 주석의 위치를 적는 말.
export function asText(where) {
  return notes().map((n) => {
    const parts = n.group ? list().filter((m) => m.group === n.group) : [n];
    const quote = [...new Set(parts.map((m) => m.text).filter(Boolean))].join(' ');
    const color = n.color ? `(${COLORS[n.color]?.[0]})` : '';
    return [`[${where(n)} · ${KINDS[n.kind]}${color}]`, quote && `"${quote}"`, n.comment && `메모: ${n.comment}`].filter(Boolean).join('\n');
  }).join('\n\n');
}

export async function exportPdf(pdf) {
  list().forEach((note, i) => pdf.annotationStorage.setValue(`pdfjs_internal_editor_${i}`, serialize(note)));
  return pdf.saveDocument();
}
