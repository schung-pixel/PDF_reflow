// 한 쪽에서 글자, 그림, 선을 화면 좌표(왼쪽 위가 원점, 단위 pt)로 뽑아낸다.
// DOM에 의존하지 않으므로 Node에서도 시험할 수 있다.
import { inside, union } from './graphics.js';
import { symbolTable, symbols } from '../symbols.js';

// pdf.js가 준 글 조각 하나를 가리키는 값
export const textKey = (it) => `${it.transform[4]},${it.transform[5]},${it.str}`;

export async function extractPage(page, pdfjs) {
  const { OPS, Util } = pdfjs;
  const viewport = page.getViewport({ scale: 1 });
  const [text, opList] = [await page.getTextContent(), await page.getOperatorList()];

  const fontInfo = new Map();
  const isBold = (id) => {
    if (!fontInfo.has(id)) {
      let bold = false;
      try {
        const f = page.commonObjs.has(id) ? page.commonObjs.get(id) : null;
        bold = !!f && (f.bold || f.black || (/bold|black|heavy|semibold|demi|hvy/i.test(f.name || '') || /(?:\.B|\.BI|-B|-Bd)(?:\+\w+)?$/.test(f.name || '')));
      } catch { /* 글꼴 정보가 없으면 보통 굵기 */ }
      fontInfo.set(id, bold);
    }
    return fontInfo.get(id);
  };

  const tables = new Map();
  const tableOf = (id) => {
    if (!tables.has(id)) {
      let table = null;
      try { table = page.commonObjs.has(id) ? symbolTable(page.commonObjs.get(id)?.name || '') : null; } catch { /* 글꼴 정보가 없으면 그대로 */ }
      tables.set(id, table);
    }
    return tables.get(id);
  };

  let items = [];
  for (const it of text.items) {
    if (typeof it.str !== 'string') continue;
    const t = Util.transform(viewport.transform, it.transform);
    const size = Math.hypot(t[2], t[3]) || it.height || 0;
    // 낱말 사이의 제어 문자는 빈칸을 그렇게 적은 것이다. 나머지는 버린다.
    let str = it.str.replace(/(?<=\S)[\u0000-\u0008\u000b-\u001f]+(?=[^\s\u0000-\u001f])/g, ' ').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
    const table = tableOf(it.fontName);
    if (table) str = symbols(str, table);
    if (!str || !size) continue;
    // 세로쓰기 워터마크처럼 기울어진 글자는 리플로우에서 뺀다.
    if (Math.abs(Math.atan2(t[1], t[0])) > 0.1) continue;
    items.push({ str, x: t[4], y: t[5], w: it.width, size, bold: isBold(it.fontName), key: textKey(it) });
  }

  const images = [];
  const paths = [];
  let ctm = viewport.transform.slice();
  const stack = [];
  const bboxOf = (m, x0, y0, x1, y1) => {
    const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [
      m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5],
    ]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  };

  const STROKES = new Set([OPS.stroke, OPS.closeStroke]);
  const FILLS = new Set([OPS.fill, OPS.eoFill]);
  const BOTH = new Set([OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

  let fill = '#000000';
  // 쪽 밖이나 잘라내기 영역(잘라내기 경로, 양식의 경계 상자) 밖에 그린 것은 원본에 보이지 않는다.
  // 그림과 선은 쪽 밖으로 뻗은 배경을 가려야 하므로 쪽 경계로는 자르지 않는다.
  const sheet = { x0: 0, y0: 0, x1: viewport.width, y1: viewport.height };
  let clip = { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity };
  let clipNext = false;
  const clipTo = (r) => {
    clip = { x0: Math.max(clip.x0, r.x0), y0: Math.max(clip.y0, r.y0), x1: Math.min(clip.x1, r.x1), y1: Math.min(clip.y1, r.y1) };
  };
  // 다른 쪽을 오려 붙인 양식(안에 가려진 글이 있다)은 그 안에 보이게 그린 것 전체가 그림 하나다.
  let form = null; // 가장 바깥 양식
  const save = () => stack.push([ctm.slice(), fill, { ...t }, clip]);
  const restore = () => {
    if (!stack.length) return;
    [ctm, fill, t, clip] = stack.pop();
    if (form && stack.length < form.depth) {
      if (form.cropped && form.drawn) images.push(form.drawn);
      form = null;
    }
  };
  const openForm = () => {
    if (!form && !annotation && clip.x0 < clip.x1 && clip.y0 < clip.y1 && Number.isFinite(clip.x1 - clip.x0 + clip.y1 - clip.y0)) {
      form = { depth: stack.length, drawn: null, cropped: false };
    }
  };
  // 그림과 선은 보이는 부분만 남긴다. 전혀 안 보이면 null.
  // 쪽 밖으로 뻗은 것은 배경 장식을 가리는 데 크기가 필요해 줄이지 않는다.
  const visiblePart = (r) => {
    // 1pt 미만의 차이는 잘리지 않은 것으로 본다. 띠로 나눈 그림이 크기 기준에서 빠지지 않게 한다.
    const trim = (edge, limit) => (Math.abs(limit - edge) < 1 ? edge : limit);
    const c = {
      x0: trim(r.x0, Math.max(r.x0, clip.x0)), y0: trim(r.y0, Math.max(r.y0, clip.y0)),
      x1: trim(r.x1, Math.min(r.x1, clip.x1)), y1: trim(r.y1, Math.min(r.y1, clip.y1)),
    };
    if (c.x0 > c.x1 || c.y0 > c.y1) return null;
    const bleeds = r.x0 < -5 || r.y0 < -5 || r.x1 > sheet.x1 + 5 || r.y1 > sheet.y1 + 5;
    return bleeds ? r : c;
  };
  const addImage = (m) => { const r = visiblePart(bboxOf(m, 0, 0, 1, 1)); if (r) { images.push(r); drawn(r); } };
  const drawn = (r) => { if (form) form.drawn = form.drawn ? union(form.drawn, r) : r; };
  const glyphsAt = new Map(); // 글자가 시작하는 자리 → 그 자리부터 이어 그린 글자들
  let anyHidden = false;
  let annotation = false;
  // getTextContent는 줄 끝의 빈칸을 버리므로, 빈칸 글자의 위치를 그리기 명령에서 직접 구한다.
  const spaces = [];
  let t = { m: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lx: 0, ly: 0, lead: 0, size: 0, unit: 0.001, char: 0, word: 0, h: 1, rise: 0 };
  const move = (x, y) => { t.x = t.lx += x; t.y = t.ly += y; };
  const show = (glyphs) => {
    let x = 0;
    const m = Util.transform(ctm, t.m);
    const at = (px, py) => [m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]];
    const run = [];
    for (const g of glyphs) {
      if (typeof g === 'number') { x -= (g * t.size) / 1000; continue; }
      if (!g) continue;
      const px = t.x + x * t.h, py = t.y + t.rise;
      const width = g.width * t.size * t.unit;
      const [gx, gy] = at(px, py);
      // 글자 가운데가 영역 안에 있으면 보이는 글자다.
      const [cx, cy] = at(px + (width * t.h) / 2, py + t.size * 0.35);
      const seen = inside(sheet, [cx, cy], 1) && inside(clip, [cx, cy], 1);
      anyHidden ||= !seen;
      if (form && g.unicode?.trim()) {
        if (seen) drawn({ x0: cx - 1, y0: cy - 1, x1: cx + 1, y1: cy + 1 });
        else form.cropped = true;
      }
      if (!annotation) {
        const key = `${Math.round(gx)},${Math.round(gy)}`;
        if (!glyphsAt.has(key)) glyphsAt.set(key, []);
        glyphsAt.get(key).push({ x: gx, y: gy, run, i: run.length });
        run.push({ x: gx, y: gy, seen });
      }
      if (seen && (g.unicode === ' ' || g.unicode === '\u00a0')) spaces.push({ x: gx, y: gy });
      x += width + t.char + (g.isSpace ? t.word : 0);
    }
    t.x += x * t.h;
  };
  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const a = opList.argsArray[i];
    switch (fn) {
      case OPS.save: save(); break;
      case OPS.restore: restore(); break;
      case OPS.clip:
      case OPS.eoClip: clipNext = true; break;
      case OPS.beginText: t.m = [1, 0, 0, 1, 0, 0]; t.x = t.y = t.lx = t.ly = 0; break;
      case OPS.setTextMatrix: t.m = a[0].length ? a[0] : a; t.x = t.y = t.lx = t.ly = 0; break;
      case OPS.moveText: move(a[0], a[1]); break;
      case OPS.setLeadingMoveText: t.lead = a[1]; move(a[0], a[1]); break;
      case OPS.setLeading: t.lead = -a[0]; break; // pdf.js처럼 다음 줄로 가는 세로 이동량을 둔다
      case OPS.nextLine: move(0, t.lead); break;
      case OPS.setCharSpacing: t.char = a[0]; break;
      case OPS.setWordSpacing: t.word = a[0]; break;
      case OPS.setHScale: t.h = a[0] / 100; break;
      case OPS.setTextRise: t.rise = a[0]; break;
      case OPS.setFont: {
        t.size = a[1];
        const f = page.commonObjs.has(a[0]) ? page.commonObjs.get(a[0]) : null;
        t.unit = f?.fontMatrix?.[0] || 0.001;
        break;
      }
      case OPS.showText: show(a[0]); break;
      case OPS.transform: ctm = Util.transform(ctm, a); break;
      case OPS.paintFormXObjectBegin:
        save();
        if (a?.[0]) ctm = Util.transform(ctm, a[0]);
        if (a?.[1]) { clipTo(bboxOf(ctm, ...a[1])); openForm(); }
        break;
      case OPS.paintFormXObjectEnd: restore(); break;
      // 투명 묶음으로 만든 양식은 경계 상자가 여기에 온다.
      case OPS.beginGroup:
        save();
        if (a?.[0]?.bbox) { clipTo(bboxOf(a[0].matrix ? Util.transform(ctm, a[0].matrix) : ctm, ...a[0].bbox)); openForm(); }
        break;
      case OPS.endGroup: restore(); break;
      // 주석의 겉모양은 쪽의 글이 아니다(getTextContent에도 없다).
      case OPS.beginAnnotation: save(); annotation = true; break;
      case OPS.endAnnotation: restore(); annotation = false; break;
      case OPS.setFillRGBColor: fill = typeof a[0] === 'string' ? a[0] : `#${[...a].slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`; break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObject:
        addImage(ctm);
        break;
      case OPS.constructPath: {
        const [paintOp, [data], minMax] = a;
        if (clipNext && minMax) clipTo(bboxOf(ctm, ...minMax));
        clipNext = false;
        if (!data || !minMax) break;
        const stroke = STROKES.has(paintOp) || BOTH.has(paintOp);
        const filled = FILLS.has(paintOp) || BOTH.has(paintOp);
        if (!stroke && !filled) break;
        if (filled && !stroke && /^#f[c-f]f[c-f]f[c-f]$/i.test(fill)) break; // 흰 바탕칠
        const box = visiblePart(bboxOf(ctm, ...minMax));
        if (!box) break;
        drawn(box);
        const { segs, ...shape } = segmentsOf(data, ctm, stroke);
        paths.push({ ...box, stroke, filled, ...shape, segs: segs.flatMap((s) => clipSegment(s, clip)) });
        break;
      }
    }
  }

  // 안 보이는 글 조각의 key. 원본 글자층에서 주석 자리를 찾을 때도 빼는 데 쓴다.
  const unseen = new Set();
  if (anyHidden) {
    const kept = [];
    for (const it of items) {
      if (isClippedOut(it, glyphsAt)) unseen.add(it.key);
      else kept.push(it);
    }
    // 같은 자리에 겹쳐 그린 조각은 key가 같다. 하나라도 보이면 지우지 않는다.
    for (const it of kept) unseen.delete(it.key);
    items = kept;
  }

  return { num: page.pageNumber, width: viewport.width, height: viewport.height, items, images, paths, spaces, unseen };
}

// 글 조각의 시작 자리에서 그려진 글자들이 모두 잘려 나갔으면 참. 같은 자리의 글자를 찾지 못하면 남긴다.
function isClippedOut(it, glyphsAt) {
  let found = false;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const g of glyphsAt.get(`${Math.round(it.x) + dx},${Math.round(it.y) + dy}`) ?? []) {
        if (Math.hypot(g.x - it.x, g.y - it.y) > 0.5) continue;
        found = true;
        for (let k = g.i; k < g.run.length; k++) {
          const next = g.run[k];
          if (Math.hypot(next.x - it.x, next.y - it.y) > it.w - 0.5 && k > g.i) break;
          if (next.seen) return false;
        }
      }
    }
  }
  return found;
}

// 선분에서 보이는 구간만 남긴다.
function clipSegment(s, clip) {
  const [lo, hi, from, to] = s.h ? [clip.y0, clip.y1, clip.x0, clip.x1] : [clip.x0, clip.x1, clip.y0, clip.y1];
  if (s.p < lo - 1 || s.p > hi + 1) return [];
  const a = Math.max(s.a, from), b = Math.min(s.b, to);
  if (a >= b) return [];
  return [{ ...s, a: a - s.a < 1 ? s.a : a, b: s.b - b < 1 ? s.b : b }];
}

// 경로에서 가로선, 세로선을 뽑고 곡선이나 사선이 있는지 표시한다.
function segmentsOf(data, m, stroke) {
  const tx = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const segs = [];
  let curved = false, closed = false, slants = 0, straights = 0, moves = 0; // 비스듬한 마디(곡선 포함)와 곧은 마디의 수, 끊긴 조각 수
  let lines = 0, tilted = 0; // 직선 마디의 수와 그중 조금이라도 기운 마디의 수
  let cur = null, start = null;
  const line = (p, q) => {
    const dx = Math.abs(p[0] - q[0]), dy = Math.abs(p[1] - q[1]);
    if (dy <= 1 && dx > 2) segs.push({ h: true, p: (p[1] + q[1]) / 2, a: Math.min(p[0], q[0]), b: Math.max(p[0], q[0]) });
    else if (dx <= 1 && dy > 2) segs.push({ h: false, p: (p[0] + q[0]) / 2, a: Math.min(p[1], q[1]), b: Math.max(p[1], q[1]) });
    else if (dx > 2 && dy > 2) { curved = true; slants++; }
    straights = segs.length;
    lines++;
    if (dx > 0.05 && dy > 0.05) tilted++;
  };
  for (let i = 0; i < data.length;) {
    const op = data[i++];
    if (op === 0) { cur = start = tx(data[i], data[i + 1]); i += 2; moves++; }
    else if (op === 1) { const p = tx(data[i], data[i + 1]); i += 2; if (stroke && cur) line(cur, p); cur = p; }
    else if (op === 2) { curved = true; slants++; cur = tx(data[i + 4], data[i + 5]); i += 6; }
    else if (op === 3) { curved = true; slants++; cur = tx(data[i + 2], data[i + 3]); i += 4; }
    else if (op === 4) { closed = true; if (stroke && cur && start) line(cur, start); cur = start; }
    else break;
  }
  const looped = !!cur && !!start && Math.hypot(cur[0] - start[0], cur[1] - start[1]) < 2; // 출발한 자리로 돌아온 테두리
  return { segs, curved, closed, slants, straights, moves, lines, tilted, looped };
}
