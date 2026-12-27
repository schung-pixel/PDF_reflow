// 한 쪽에서 글자, 그림, 선을 화면 좌표(왼쪽 위가 원점, 단위 pt)로 뽑아낸다.
// DOM에 의존하지 않으므로 Node에서도 시험할 수 있다.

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

  const items = [];
  for (const it of text.items) {
    if (typeof it.str !== 'string') continue;
    const t = Util.transform(viewport.transform, it.transform);
    const size = Math.hypot(t[2], t[3]) || it.height || 0;
    const str = it.str.replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
    if (!str || !size) continue;
    // 세로쓰기 워터마크처럼 기울어진 글자는 리플로우에서 뺀다.
    if (Math.abs(Math.atan2(t[1], t[0])) > 0.1) continue;
    items.push({ str, x: t[4], y: t[5], w: it.width, size, bold: isBold(it.fontName) });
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
  const addImage = (m) => images.push(bboxOf(m, 0, 0, 1, 1));

  const STROKES = new Set([OPS.stroke, OPS.closeStroke]);
  const FILLS = new Set([OPS.fill, OPS.eoFill]);
  const BOTH = new Set([OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

  let fill = '#000000';
  // getTextContent는 줄 끝의 빈칸을 버리므로, 빈칸 글자의 위치를 그리기 명령에서 직접 구한다.
  const spaces = [];
  let t = { m: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lx: 0, ly: 0, lead: 0, size: 0, unit: 0.001, char: 0, word: 0, h: 1, rise: 0 };
  const move = (x, y) => { t.x = t.lx += x; t.y = t.ly += y; };
  const show = (glyphs) => {
    let x = 0;
    const m = Util.transform(ctm, t.m);
    for (const g of glyphs) {
      if (typeof g === 'number') { x -= (g * t.size) / 1000; continue; }
      if (!g) continue;
      if (g.unicode === ' ' || g.unicode === '\u00a0') {
        const px = t.x + x * t.h, py = t.y + t.rise;
        spaces.push({ x: m[0] * px + m[2] * py + m[4], y: m[1] * px + m[3] * py + m[5] });
      }
      x += g.width * t.size * t.unit + t.char + (g.isSpace ? t.word : 0);
    }
    t.x += x * t.h;
  };
  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const a = opList.argsArray[i];
    switch (fn) {
      case OPS.save: stack.push([ctm.slice(), fill, { ...t }]); break;
      case OPS.restore: if (stack.length) [ctm, fill, t] = stack.pop(); break;
      case OPS.beginText: t.m = [1, 0, 0, 1, 0, 0]; t.x = t.y = t.lx = t.ly = 0; break;
      case OPS.setTextMatrix: t.m = a[0].length ? a[0] : a; t.x = t.y = t.lx = t.ly = 0; break;
      case OPS.moveText: move(a[0], a[1]); break;
      case OPS.setLeadingMoveText: t.lead = -a[1]; move(a[0], a[1]); break;
      case OPS.setLeading: t.lead = a[0]; break;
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
        stack.push([ctm.slice(), fill, { ...t }]);
        if (a?.[0]) ctm = Util.transform(ctm, a[0]);
        break;
      case OPS.paintFormXObjectEnd: if (stack.length) [ctm, fill, t] = stack.pop(); break;
      case OPS.setFillRGBColor: fill = typeof a[0] === 'string' ? a[0] : `#${[...a].slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`; break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObject:
        addImage(ctm);
        break;
      case OPS.constructPath: {
        const [paintOp, [data], minMax] = a;
        if (!data || !minMax) break;
        const stroke = STROKES.has(paintOp) || BOTH.has(paintOp);
        const filled = FILLS.has(paintOp) || BOTH.has(paintOp);
        if (!stroke && !filled) break;
        if (filled && !stroke && /^#f[c-f]f[c-f]f[c-f]$/i.test(fill)) break; // 흰 바탕칠
        paths.push({ ...bboxOf(ctm, ...minMax), stroke, filled, ...segmentsOf(data, ctm, stroke) });
        break;
      }
    }
  }

  return { num: page.pageNumber, width: viewport.width, height: viewport.height, items, images, paths, spaces };
}

// 경로에서 가로선, 세로선을 뽑고 곡선이나 사선이 있는지 표시한다.
function segmentsOf(data, m, stroke) {
  const tx = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const segs = [];
  let curved = false;
  let cur = null, start = null;
  const line = (p, q) => {
    const dx = Math.abs(p[0] - q[0]), dy = Math.abs(p[1] - q[1]);
    if (dy <= 1 && dx > 2) segs.push({ h: true, p: (p[1] + q[1]) / 2, a: Math.min(p[0], q[0]), b: Math.max(p[0], q[0]) });
    else if (dx <= 1 && dy > 2) segs.push({ h: false, p: (p[0] + q[0]) / 2, a: Math.min(p[1], q[1]), b: Math.max(p[1], q[1]) });
    else if (dx > 2 && dy > 2) curved = true;
  };
  for (let i = 0; i < data.length;) {
    const op = data[i++];
    if (op === 0) { cur = start = tx(data[i], data[i + 1]); i += 2; }
    else if (op === 1) { const p = tx(data[i], data[i + 1]); i += 2; if (stroke && cur) line(cur, p); cur = p; }
    else if (op === 2) { curved = true; cur = tx(data[i + 4], data[i + 5]); i += 6; }
    else if (op === 3) { curved = true; cur = tx(data[i + 2], data[i + 3]); i += 4; }
    else if (op === 4) { if (stroke && cur && start) line(cur, start); cur = start; }
    else break;
  }
  return { segs, curved };
}
