// 선과 그림에서 표 영역과 그림 영역을 찾는다.

export const area = (r) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
export const union = (a, b) => ({
  x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
});
export const touches = (a, b, pad = 0) =>
  a.x0 - pad <= b.x1 && b.x0 - pad <= a.x1 && a.y0 - pad <= b.y1 && b.y0 - pad <= a.y1;
export const itemCenter = (it) => [it.x + it.w / 2, it.y - it.size * 0.35];
export const inside = (r, [x, y], pad = 0) =>
  x >= r.x0 - pad && x <= r.x1 + pad && y >= r.y0 - pad && y <= r.y1 + pad;

function cluster(boxes, pad) {
  let groups = boxes.map((b) => ({ box: { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }, members: [b] }));
  for (let merged = true; merged;) {
    merged = false;
    groups.sort((a, b) => a.box.y0 - b.box.y0);
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (!touches(groups[i].box, groups[j].box, pad)) continue;
        groups[i].box = union(groups[i].box, groups[j].box);
        groups[i].members.push(...groups[j].members);
        groups.splice(j--, 1);
        merged = true;
      }
    }
  }
  return groups;
}

// 가까운 좌표끼리 묶어 대표값 목록을 만든다.
function levels(values, tol = 2.5) {
  const out = [];
  for (const v of [...values].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && v - last.max <= tol) { last.max = v; last.sum += v; last.n++; }
    else out.push({ max: v, sum: v, n: 1 });
  }
  return out.map((l) => l.sum / l.n);
}

// 점이 촘촘한 꺾은선은 마디가 짧아 사선으로 세어지지 않는다. 한 번에 길게 이은 마디가 거의 다 기울어 있으면 자료선이다.
const isDense = (p) => p.stroke && !p.filled && !p.closed && !p.looped && p.tilted >= 40 && p.tilted >= p.lines * 0.6 && p.tilted >= p.moves * 20;

// 선으로 그린 사각 영역(괘선)과 얇게 칠한 사각형을 선분으로 모은다.
function ruleSegments(page) {
  const segs = [];
  for (const p of page.paths) {
    const w = p.x1 - p.x0, h = p.y1 - p.y0;
    if (p.filled && !p.curved && h <= 2 && w > 8) segs.push({ h: true, p: (p.y0 + p.y1) / 2, a: p.x0, b: p.x1 });
    else if (p.filled && !p.curved && w <= 2 && h > 6) segs.push({ h: false, p: (p.x0 + p.x1) / 2, a: p.y0, b: p.y1 });
    else segs.push(...p.segs);
  }
  return segs;
}

// 칸마다 끊어 그은 가로줄은 하나로 잇는다. 4pt 넘게 벌어지면 따로 그은 줄로 보되, 한쪽이 칸 하나만 한
// 토막이고 이으면 다른 높이의 줄과 양 끝이 똑같아지는 것은 같은 줄이 끊긴 것이다.
// 넓은 토막끼리는 잇지 않는다. 2단 문서의 나란한 두 표가 하나가 된다.
function joinRules(segs) {
  const out = segs.filter((s) => !s.h);
  let last = null;
  for (const s of segs.filter((s) => s.h).sort((a, b) => a.p - b.p || a.a - b.a)) {
    if (last && s.p - last.p <= 0.6) { last.row.push(s); continue; }
    last = { p: s.p, row: [s] };
    out.push(last);
  }
  const rows = out.map((o) => {
    if (!o.row) return [o];
    const parts = [];
    for (const s of o.row.sort((a, b) => a.a - b.a)) {
      const end = parts[parts.length - 1];
      if (end && s.a - end.b <= 4) end.b = Math.max(end.b, s.b);
      else parts.push({ ...s });
    }
    return parts;
  });
  const whole = (a, b) => rows.some((parts) => parts.some((s) => s.h && Math.abs(s.a - a) <= 2 && Math.abs(s.b - b) <= 2));
  return rows.flatMap((parts) => {
    for (let i = 1; i < parts.length; i++) {
      const [left, right] = [parts[i - 1], parts[i]];
      if (!right.h || right.a - left.b > 12 || Math.min(left.b - left.a, right.b - right.a) > 90 || !whole(left.a, right.b)) continue;
      left.b = right.b;
      parts.splice(i--, 1);
    }
    return parts;
  });
}

const segBox = (s) => (s.h ? { x0: s.a, x1: s.b, y0: s.p, y1: s.p } : { x0: s.p, x1: s.p, y0: s.a, y1: s.b });

// 꺾은선이나 곡선 하나를 길게 이어 그린 것(그래프의 선). 닫힌 모양(둥근 테두리, 동그라미)과 짧게 끊긴 선(빗금)은 아니다.
const isTrace = (p) => p.stroke && !p.filled && !p.closed && p.slants >= 3 * p.moves && p.slants > p.straights;

const centerOf = (r) => [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
const isNumber = (s) => /^[-−–+(]?[\d,.]+[%)]?$/.test(s.trim());
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

// 막대 왼쪽의 눈금 숫자까지 넓힌 자리. 아래에서부터 값과 간격이 고르게 이어지는 숫자만 눈금이다.
export function withTicks(page, box) {
  const value = (it) => Number(it.str.replace(/[^\d.]/g, '')) * (/^\s*[-−–(]/.test(it.str) ? -1 : 1);
  const left = page.items.filter((it) => isNumber(it.str) && it.x + it.w <= box.x0 + 2 && it.x + it.w >= box.x0 - 40 &&
    it.y <= box.y1 + 8 && it.y >= box.y0 - (box.y1 - box.y0) * 0.5).sort((a, b) => b.y - a.y);
  if (left.length < 3) return box;
  const dy = left[0].y - left[1].y, dv = value(left[1]) - value(left[0]);
  if (!(dy > 0 && dv > 0)) return box;
  let n = 2;
  while (n < left.length && Math.abs(left[n - 1].y - left[n].y - dy) < dy * 0.2 && Math.abs(value(left[n]) - value(left[n - 1]) - dv) < dv * 0.01) n++;
  return n < 3 ? box : left.slice(0, n).reduce((b, it) => union(b, { x0: it.x, x1: it.x + it.w, y0: it.y - it.size, y1: it.y }), box);
}

// 세로 막대 그래프: 바닥이 같고 폭이 같은데 높이가 제각각인 칠한 사각형들. 표의 칸 색은 높이가 같다.
function barCharts(page) {
  const rects = page.paths.filter((p) => p.filled && !p.curved && p.x1 - p.x0 > 2 && p.y1 - p.y0 > 2 && p.x1 - p.x0 < page.width * 0.15);
  const floors = [];
  for (const p of [...rects].sort((a, b) => a.y1 - b.y1)) {
    const last = floors[floors.length - 1];
    if (last && p.y1 - last.y <= 1.5) last.bars.push(p);
    else floors.push({ y: p.y1, bars: [p] });
  }
  const charts = [];
  for (const { bars } of floors) {
    if (bars.length < 3) continue;
    const width = median(bars.map((p) => p.x1 - p.x0));
    const same = bars.filter((p) => Math.abs(p.x1 - p.x0 - width) < width * 0.2).sort((a, b) => a.x0 - b.x0);
    if (same.length < 3) continue;
    // 나란히 놓인 그래프 두 개는 사이가 크게 벌어진 곳에서 나눈다.
    const gaps = same.slice(1).map((p, i) => p.x0 - same[i].x1);
    const wide = Math.max(30, median(gaps) * 2.5);
    const groups = [[same[0]]];
    gaps.forEach((g, i) => { if (g > wide) groups.push([]); groups[groups.length - 1].push(same[i + 1]); });
    for (const group of groups) {
      const heights = group.map((p) => p.y1 - p.y0);
      if (group.length < 3 || levels(heights, 3).length < 3 || Math.max(...heights) < 40) continue;
      // 글이 담긴 칸을 나란히 놓은 것(표 머리행 따위)은 그래프가 아니다. 막대 안에는 값 숫자만 있다.
      const words = page.items.filter((it) => it.str.trim() && group.some((p) => inside(p, itemCenter(it))));
      if (words.some((it) => !isNumber(it.str)) || (words.length && group.some((p, i) => i && p.x0 - group[i - 1].x1 < 1))) continue;
      let box = group.reduce(union);
      if (box.x1 - box.x0 < 70) continue;
      // 쌓아 올린 조각, 떠 있는 막대, 바닥 아래로 내려간 막대도 함께 담는다.
      const h = box.y1 - box.y0;
      for (const p of rects) {
        if (Math.abs(p.x1 - p.x0 - width) < width * 0.2 && p.x0 >= box.x0 - 1 && p.x1 <= box.x1 + 1 &&
          p.y0 <= box.y1 + h * 0.5 && p.y1 >= box.y0 - h * 0.25) box = union(box, p);
      }
      charts.push({ ...box, full: withTicks(page, box) });
    }
  }
  return charts;
}

// 칸으로 읽지 못한 표의 왼쪽에 눈금 숫자가 늘어서 있으면 그래프다. 위아래에 두른 줄까지 넓혀 눈금, 범례, 가로축 이름을 담는다.
export function chartAround(page, t) {
  const ticked = withTicks(page, t);
  if (ticked === t) return null;
  const rules = ruleSegments(page).filter((s) => s.h && s.a <= t.x0 + 2 && s.b >= t.x1 - 2);
  const above = rules.filter((s) => s.p < t.y0 - 1 && s.p > t.y0 - 40).sort((a, b) => b.p - a.p)[0];
  const below = rules.filter((s) => s.p > t.y1 + 1 && s.p < t.y1 + 40).sort((a, b) => a.p - b.p)[0];
  if (!above || !below || Math.abs(above.a - below.a) >= 4 || Math.abs(above.b - below.b) >= 4) return null;
  const band = { x0: above.a, x1: above.b, y0: above.p, y1: below.p };
  // 눈금까지 두른 도표 자기 틀이어야 한다. 쪽 폭의 줄이나 옆 칸의 숫자까지 넓히면 본문과 표를 삼킨다.
  if (band.x0 > ticked.x0 + 2 || band.x0 < ticked.x0 - 40 || band.x1 > ticked.x1 + 40) return null;
  // 바로 아래 한 줄은 가로축 이름이다. 그 밖에 본문 줄이 있으면 도표만 두른 틀이 아니다.
  if (prose(page, { ...band, y1: t.y0 }) || prose(page, { ...band, y0: Math.min(band.y1, t.y1 + 14) })) return null;
  return band;
}

// 위아래 가로줄 사이가 표의 한 구간이 아니라 그림을 두른 자리인지 본다(도표마다 위아래에 줄을 긋는 리포트).
function framesPicture(page, band, charts) {
  // 좁은 칸이거나, 선 그래프(findFigures가 도식으로 알아본다)면 그대로 둔다.
  if (band.y1 - band.y0 < 24 || page.paths.some((p) => isTrace(p) && inside(band, centerOf(p)))) return false;
  if (charts.some((r) => inside(band, centerOf(r)))) return 'chart';
  const text = page.items.filter((it) => it.str.trim() && inside(band, itemCenter(it)));
  const on = (r) => text.filter((it) => inside(r, itemCenter(it))).length;
  // 원그래프
  const slices = page.paths.filter((p) => p.curved && p.filled && inside(band, centerOf(p)) && !on(p));
  if (cluster(slices, 8).some((g) => g.members.length >= 2 && g.box.x1 - g.box.x0 >= 70 && g.box.y1 - g.box.y0 >= 45)) return 'chart';
  const images = page.images.filter((r) => inside(band, centerOf(r)) && r.x1 - r.x0 > 30 && r.y1 - r.y0 > 24 &&
    area(r) > page.width * page.height * 0.008 && on(r) < 5);
  // 그림 옆에 낱말이 없거나 그림이 자리를 많이 차지하면 표의 칸 내용이 아니다. 눈금 숫자는 낱말로 치지 않는다.
  const beside = (r) => text.some((it) => { const [x, y] = itemCenter(it); return !isNumber(it.str) && y > r.y0 && y < r.y1 && (x < r.x0 || x > r.x1); });
  return images.some((r) => !beside(r)) || images.reduce((n, r) => n + area(r), 0) > area(band) * 0.4;
}

// 두 가로줄 사이의 줄들이 표처럼 칸으로 나뉘어 있는지. 그림의 출처나 다음 제목은 한 덩어리씩이다.
function tabular(page, band) {
  const rows = new Map();
  for (const it of page.items.filter((i) => i.str.trim() && inside(band, itemCenter(i)))) {
    const k = Math.round(it.y / 3);
    rows.set(k, [...(rows.get(k) ?? []), it]);
  }
  const split = [...rows.values()].filter((r) => r.sort((a, b) => a.x - b.x).some((it, i) => i && it.x - r[i - 1].x - r[i - 1].w > it.size * 1.5));
  return rows.size > 0 && split.length >= rows.size / 2;
}

// 본문 줄이 있는지. 그래프의 틀 안에는 짧은 이름과 숫자만 있다.
function prose(page, band) {
  const rows = new Map();
  for (const it of page.items.filter((i) => !isNumber(i.str) && inside(band, itemCenter(i)))) {
    const k = Math.round(it.y / 3);
    rows.set(k, (rows.get(k) ?? 0) + it.w);
  }
  return [...rows.values()].some((w) => w > (band.x1 - band.x0) * 0.6);
}

export function findTables(page) {
  const charts = barCharts(page);
  // 막대 그래프의 눈금줄과 막대 테두리는 표의 선이 아니다.
  const grid = (s) => charts.some((c) => (s.h
    ? s.p >= c.y0 - 2 && s.p <= c.y1 + 2 && s.a < c.x1 && s.b > c.x0
    : s.p >= c.x0 - 2 && s.p <= c.x1 + 2 && s.a >= c.y0 - 2 && s.b <= c.y1 + 2));
  const segs = joinRules(ruleSegments(page).filter((s) => !grid(s)));
  const groups = cluster(segs.map((s) => ({ ...segBox(s), seg: s })), 2);
  const tables = [];
  const hOnly = [];
  const frames = []; // 그래프를 두른 두 줄 사이. 통째로 그림으로 보여 주어야 범례와 음수 막대가 잘리지 않는다.

  for (const g of groups) {
    const hs = g.members.map((m) => m.seg).filter((s) => s.h);
    const vs = g.members.map((m) => m.seg).filter((s) => !s.h);
    const box = g.box;
    if (box.x1 - box.x0 < 60) continue;
    if (!vs.length) { hOnly.push(g); continue; }
    if (box.y1 - box.y0 < 14) continue;
    // 색으로만 구분한 칸(머리행 등)의 가장자리도 경계로 더한다.
    for (const p of page.paths) {
      const w = p.x1 - p.x0, h = p.y1 - p.y0;
      if (!p.filled || p.curved || w < 20 || h < 8 || !inside(box, [(p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2])) continue;
      if (w > (box.x1 - box.x0) * 1.05) continue;
      hs.push({ h: true, p: p.y0, a: p.x0, b: p.x1 }, { h: true, p: p.y1, a: p.x0, b: p.x1 });
      vs.push({ h: false, p: p.x0, a: p.y0, b: p.y1 }, { h: false, p: p.x1, a: p.y0, b: p.y1 });
    }
    let xs = levels(vs.map((s) => s.p), 3.5);
    let ys = levels(hs.map((s) => s.p), 3.5);
    // 바깥 테두리가 없는 표는 영역 끝을 경계로 쓴다.
    if (!xs.length || xs[0] - box.x0 > 6) xs.unshift(box.x0);
    if (box.x1 - xs[xs.length - 1] > 6) xs.push(box.x1);
    if (!ys.length || ys[0] - box.y0 > 6) ys.unshift(box.y0);
    if (box.y1 - ys[ys.length - 1] > 6) ys.push(box.y1);
    if (xs.length < 3 || ys.length < 3) continue; // 칸이 하나뿐인 상자는 표가 아니다
    if (g.members.length > 600) continue;          // 선이 아주 많으면 그래프
    tables.push({ ...box, xs, ys, hs, vs });
  }

  // 가로줄만 있는 표(논문에 흔함): 폭이 비슷한 가로줄이 위아래로 이어지는 구간.
  hOnly.sort((a, b) => a.box.y0 - b.box.y0);
  const used = new Set(), closing = new Set(); // closing: 그림의 아랫줄일 수 있는 줄
  for (let i = 0; i < hOnly.length; i++) {
    if (used.has(i)) continue;
    const base = hOnly[i].box;
    let box = { ...base }, count = 1;
    for (let j = i + 1; j < hOnly.length; j++) {
      const o = hOnly[j].box;
      if (Math.abs(o.x0 - base.x0) < 4 && Math.abs(o.x1 - base.x1) < 4 && o.y0 - box.y1 < page.height * 0.45) {
        const band = { x0: base.x0, x1: base.x1, y0: box.y1, y1: o.y0 };
        // 그림을 두른 두 줄은 표로 잇지 않는다. 아랫줄에서 다음 표가 시작할 수도 있어 남겨 둔다.
        // 칸이 있는 표(그래프의 눈금칸 따위)가 사이에 있어도 잇지 않는다. 이어 버리면 뒤의 표까지 잃는다.
        const picture = framesPicture(page, band, charts);
        if (picture === 'chart' && !prose(page, band)) frames.push(band);
        if (picture || tables.some((t) => inside(band, centerOf(t)))) { closing.add(j); break; }
        if (count === 1 && closing.has(i) && !tabular(page, band)) break;
        box = union(box, o); count++; used.add(j);
      }
    }
    if (count >= 2 && box.y1 - box.y0 > 20 && !tables.some((t) => touches(t, box))) {
      tables.push({ ...box, hRulesOnly: true, count });
    }
  }
  tables.frames = frames;
  return tables;
}

// 괘선 표를 칸 구조로 바꾼다. 확신이 없으면 null을 돌려주고, 그때는 이미지로 보여준다.
export function buildGrid(table, items, joinCell) {
  if (table.hRulesOnly) return null;
  const { xs, ys, hs, vs } = table;
  const rows = ys.length - 1, cols = xs.length - 1;
  if (rows > 80 || cols > 14) return null;
  const hasV = (x, y) => vs.some((s) => Math.abs(s.p - x) <= 4 && s.a <= y + 1 && s.b >= y - 1);
  const hasH = (y, x) => hs.some((s) => Math.abs(s.p - y) <= 4 && s.a <= x + 1 && s.b >= x - 1);

  const owner = Array.from({ length: rows }, () => Array(cols).fill(null));
  const cells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (owner[r][c]) continue;
      let cs = 1, rs = 1;
      const midY = (ys[r] + ys[r + 1]) / 2;
      while (c + cs < cols && !owner[r][c + cs] && !hasV(xs[c + cs], midY)) cs++;
      grow: while (r + rs < rows) {
        for (let k = 0; k < cs; k++) {
          if (owner[r + rs][c + k] || hasH(ys[r + rs], (xs[c + k] + xs[c + k + 1]) / 2)) break grow;
        }
        rs++;
      }
      const cell = { r, c, rs, cs, x0: xs[c], x1: xs[c + cs], y0: ys[r], y1: ys[r + rs], items: [] };
      for (let i = 0; i < rs; i++) for (let k = 0; k < cs; k++) owner[r + i][c + k] = cell;
      cells.push(cell);
    }
  }

  for (const it of items) {
    const [x, y] = itemCenter(it);
    const cell = cells.find((q) => x >= q.x0 - 1 && x < q.x1 + 1 && y >= q.y0 - 1 && y < q.y1 + 1);
    if (!cell) return null;
    // 글자가 칸 경계를 크게 넘으면 칸을 잘못 읽은 것이다.
    if (it.str.trim() && (it.x < cell.x0 - it.size || it.x + it.w > cell.x1 + it.size)) return null;
    cell.items.push(it);
  }
  const empty = cells.filter((q) => !q.items.length).length;
  if (empty / cells.length > 0.55) return null;

  const out = Array.from({ length: rows }, () => []);
  for (const q of cells) out[q.r].push({ rs: q.rs, cs: q.cs, runs: joinCell(q.items) });
  return out;
}

export function findFigures(page, tables) {
  const pageArea = page.width * page.height;
  const inTable = (r) => tables.some((t) => inside(t, [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2], 3));

  // 글 뒤에 깔린 배경 장식은 그림이 아니다.
  const textOn = (r) => page.items.filter((it) => inside(r, itemCenter(it))).reduce((n, it) => n + it.str.trim().length, 0);
  const bleeds = (r) => r.x0 < -5 || r.y0 < -5 || r.x1 > page.width + 5 || r.y1 > page.height + 5;
  const background = (r) => textOn(r) > (bleeds(r) ? 40 : 200);
  const clip = (r) => ({ x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(page.width, r.x1), y1: Math.min(page.height, r.y1) });
  const images = page.images.filter((r) => !background(r) && !(bleeds(r) && textOn(r) > 0)).map(clip).filter((r) =>
    r.x1 - r.x0 > 30 && r.y1 - r.y0 > 24 && area(r) > pageArea * 0.008 && area(r) < pageArea * 0.95);

  // 벡터 도형: 가로줄과 큰 바탕칠을 빼고 모인 것이 많으면 그래프나 도식으로 본다.
  const shapes = page.paths.filter((p) => {
    const w = p.x1 - p.x0, h = p.y1 - p.y0;
    return !(h <= 2 || (w <= 2 && h > page.height * 0.5) || area(p) > pageArea * 0.6 || bleeds(p)) && (p.curved || !inTable(p));
  });
  const drawings = cluster(shapes, 8).filter((g) => {
    const w = g.box.x1 - g.box.x0, h = g.box.y1 - g.box.y0;
    if (w < 70 || h < 45) return false;
    const rich = g.members.filter((m) => m.curved).length;
    if (g.members.length < 6 && rich < 2) return false;
    // 본문 문장이 가득한 영역은 그림이 아니라 글상자다.
    const chars = page.items.filter((it) => it.w > w * 0.6 && inside(g.box, itemCenter(it)))
      .reduce((n, it) => n + it.str.length, 0);
    return chars < 200;
  }).map((g) => g.box);

  // 막대 사이가 벌어진 그래프는 위의 묶기로는 잡히지 않는다.
  let boxes = cluster([...images, ...drawings, ...barCharts(page).map((c) => c.full), ...(tables.frames ?? [])], 3).map((g) => g.box);
  const curves = (r) => page.paths.filter((p) => p.curved && inside(r, [(p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2])).length;
  // 둥근 모서리가 있는 표까지 도식으로 보지 않도록, 칸에 글이 제대로 담기지 않는 것만 고른다.
  const readable = (t) => !!buildGrid(t, page.items.filter((it) => inside(t, itemCenter(it), 2)), () => []);
  // 테두리 안을 그래프의 선 하나가 크게 지나가면 표가 아니라 그래프다.
  const traces = page.paths.filter(isTrace);
  const dense = page.paths.filter(isDense);
  const across = ruleSegments(page).filter((s) => s.h);
  const plotted = (t, lines) => {
    const w = t.x1 - t.x0, h = t.y1 - t.y0;
    const big = lines.filter((p) => inside(t, [(p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2], 2) && p.x1 - p.x0 > w * 0.5 && p.y1 - p.y0 > h * 0.2);
    if (!big.length) return false;
    // 가로줄로 나뉜 낮은 칸 안에 머무는 선은 그 칸의 내용(작은 추세선)이다.
    const rules = [t.y0, t.y1, ...across.filter((s) => s.b - s.a > w * 0.5 && inside(t, [(s.a + s.b) / 2, s.p])).map((s) => s.p)].sort((a, b) => a - b);
    const boxedIn = (p) => rules.some((y, i) => i && p.y0 >= rules[i - 1] - 2 && p.y1 <= y + 2 && y - rules[i - 1] < h * 0.5);
    // 머리 칸과 이름 칸을 낀 한 칸 안의 선은 그 칸의 내용이다. 머리행과 값 한 행뿐인 표도 여기에 든다.
    const has = (x0, x1, y0, y1) => page.items.some((it) => it.str.trim() && inside({ x0, x1, y0, y1 }, itemCenter(it)));
    const inCell = (p) => {
      if (!t.xs) return false;
      const c = t.xs.findIndex((x, i) => i && p.x0 >= t.xs[i - 1] - 2 && p.x1 <= x + 2) - 1;
      const r = t.ys.findIndex((y, i) => i && p.y0 >= t.ys[i - 1] - 2 && p.y1 <= y + 2) - 1;
      return c > 0 && r > 0 && has(t.xs[0], t.xs[1], t.ys[r], t.ys[r + 1]) && has(t.xs[c], t.xs[c + 1], t.ys[0], t.ys[1]);
    };
    if (big.every((p) => boxedIn(p) || inCell(p))) return false;
    // 폭의 절반을 넘게 채운 글줄이 여럿이면 그래프가 아니라 본문을 감싼 선이다.
    const rows = new Map();
    for (const it of page.items) {
      if (!it.str.trim() || !inside(t, itemCenter(it))) continue;
      const k = Math.round(it.y / 3);
      rows.set(k, (rows.get(k) ?? 0) + it.w);
    }
    return [...rows.values()].filter((n) => n > w * 0.5).length < 3;
  };
  // 넓은 빈 칸 옆에 눈금 숫자만 늘어선 칸이 있으면 표가 아니라 그래프의 눈금줄이다.
  const ticked = (t) => {
    if (!t.xs || t.ys.length < 5) return false;
    const text = page.items.filter((it) => it.str.trim() && inside(t, itemCenter(it), 2));
    // 눈금은 같은 간격으로 늘어선다. 수량이나 금액 칸의 숫자는 그렇지 않다.
    const even = (ticks) => t.xs.every((x, i) => {
      if (!i) return true;
      const v = ticks.filter((it) => itemCenter(it)[0] > t.xs[i - 1] && itemCenter(it)[0] <= x && isNumber(it.str))
        .sort((a, b) => a.y - b.y).map((it) => Number(it.str.replace(/[^\d.]/g, '')) * (/^\s*[-−–(]/.test(it.str) ? -1 : 1));
      const step = v[1] - v[0];
      // 세로축의 눈금은 아래로 갈수록 작아진다. 순번처럼 커지는 숫자는 표다.
      return v.length < 3 || (step < 0 && v.every((n, k) => !k || Math.abs(n - v[k - 1] - step) < -step * 0.01));
    });
    // 눈금 칸은 넓은 칸의 양옆에 하나씩까지다. 수량·금액처럼 숫자 칸이 여럿이면 표다.
    const columns = (from, to) => t.xs.filter((x, i) => i && x > from && x <= to &&
      text.some((it) => itemCenter(it)[0] > t.xs[i - 1] && itemCenter(it)[0] <= x)).length;
    return t.xs.some((x, i) => {
      if (!i || x - t.xs[i - 1] < (t.x1 - t.x0) * 0.5) return false;
      if (columns(0, t.xs[i - 1]) > 1 || columns(x, Infinity) > 1) return false;
      const wide = text.filter((it) => itemCenter(it)[0] > t.xs[i - 1] && itemCenter(it)[0] < x);
      // 넓은 칸에는 가로축 이름 한 줄까지만 있을 수 있다.
      if (new Set(wide.map((it) => Math.round(it.y / 3))).size > 1) return false;
      const ticks = text.filter((it) => !wide.includes(it));
      return ticks.length >= 3 && ticks.filter((it) => isNumber(it.str)).length >= ticks.length * 0.8 && even(ticks);
    });
  };
  // 촘촘한 자료선은 글 표로 읽혀 버릴 영역에서만 따진다. 어차피 그림으로 보일 그래프까지 바꾸면 잘리는 자리가 달라진다.
  const diagrams = tables.filter((t) => plotted(t, traces) || (readable(t) && plotted(t, [...traces, ...dense])) || ticked(t) || (curves(t) >= 12 && !readable(t)));
  for (const t of diagrams) tables.splice(tables.indexOf(t), 1);
  // 가로줄 사이에 본문과 그래프가 함께 들면, 그래프 위의 본문(문장이 끝나는 줄까지)은 그림에서 뺀다.
  for (const t of diagrams) {
    if (!t.hRulesOnly) continue;
    const top = Math.min(...traces.filter((p) => inside(t, [(p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2], 2)).map((p) => p.y0));
    const rows = new Map();
    for (const it of page.items.filter((i) => i.str.trim() && i.y < top && inside(t, itemCenter(i)))) {
      const k = Math.round(it.y / 3);
      rows.set(k, [...(rows.get(k) ?? []), it]);
    }
    const lines = [...rows.values()].map((r) => r.sort((a, b) => a.x - b.x));
    if (!lines.some((r) => r.reduce((n, i) => n + i.w, 0) > (t.x1 - t.x0) * 0.5)) continue;
    const ends = lines.filter((r) => /[.!?。]["'”’)]?\s*$/.test(r.map((i) => i.str).join(''))).map((r) => r[0].y);
    if (ends.length) t.y0 = Math.max(...ends) + 3;
  }
  boxes = cluster([...boxes, ...diagrams], 10).map((g) => g.box);
  // 그림과 맞닿은 표 모양 조각은 같은 도식의 일부다.
  for (const b of boxes) {
    for (let i = 0; i < tables.length; i++) {
      if (!tables[i].hRulesOnly && !readable(tables[i]) && curves(b) >= 12 && touches(tables[i], b, 14)) {
        Object.assign(b, union(b, tables[i]));
        tables.splice(i, 1);
        i = -1;
      }
    }
  }
  return cluster(boxes, 3).map((g) => g.box).filter((b) => !(bleeds(b) && textOn(b) > 0)).map(clip)
    // 쪽 아래 모서리의 로고 장식은 그림으로 치지 않는다.
    .filter((b) => !(b.y1 >= page.height - 1 && (b.x0 <= 1 || b.x1 >= page.width - 1) && b.x1 - b.x0 < page.width * 0.35))
    .filter((b) => !tables.some((t) => inside(t, [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2])));
}

export function buildColumnGrid(lines, joinCell) {
  if (lines.length < 3) return null;
  const size = lines.map((l) => l.size).sort((a, b) => a - b)[Math.floor(lines.length / 2)];
  const cover = (list) => {
    const out = [];
    for (const l of [...list].sort((a, b) => a.x0 - b.x0)) {
      const last = out[out.length - 1];
      // 오른쪽 맞춤한 숫자 열은 긴 값끼리의 사이가 아주 좁다.
      if (last && l.x0 - last.x1 < size * 0.3) last.x1 = Math.max(last.x1, l.x1);
      else out.push({ x0: l.x0, x1: l.x1 });
    }
    return out;
  };
  // 칸이 더 많은 다른 줄의 두 칸 넘게 걸치는 글(단위 표시 따위)은 열을 가르는 데 쓰지 않는다. 쓰면 그 열들이 하나가 된다.
  const bands = [];
  for (const l of [...lines].sort((a, b) => a.y - b.y)) {
    if (bands.length && l.y - bands[bands.length - 1][0].y < size * 0.4) bands[bands.length - 1].push(l);
    else bands.push([l]);
  }
  const overlap = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const across = new Set();
  for (const band of bands) {
    for (const l of band) {
      if (bands.some((other) => other.length > band.length && other.filter((o) => overlap(l, o) > 0).length >= 2)) across.add(l);
    }
  }
  const cols = cover(lines.filter((l) => !across.has(l)));
  if (cols.length < 2 || cols.length > 10) return null;

  const sorted = [...lines].sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const rows = [];
  for (const l of sorted) {
    let c = cols.findIndex((q) => l.x0 >= q.x0 - 1 && l.x1 <= q.x1 + 1);
    // 여러 열에 걸치는 글은 가장 많이 겹치는 열에 둔다.
    if (c < 0 && across.has(l)) c = cols.reduce((best, q, i) => (overlap(l, q) > overlap(l, cols[best]) ? i : best), 0);
    if (c < 0) return null;
    const last = rows[rows.length - 1];
    if (last && l.y - last.y < size * 0.4) last.cells[c].push(l);
    else {
      const cells = cols.map(() => []);
      cells[c].push(l);
      rows.push({ y: l.y, cells });
    }
  }
  // 첫 칸이 빈 줄은 윗줄 칸의 글이 넘어간 것으로 본다.
  const merged = [];
  for (const r of rows) {
    const prev = merged[merged.length - 1];
    if (prev && !r.cells[0].length && r.y - prev.y < size * 1.6) {
      r.cells.forEach((c, i) => prev.cells[i].push(...c));
      prev.y = r.y;
    } else merged.push(r);
  }
  const full = merged.filter((r) => r.cells.filter((c) => c.length).length >= 2).length;
  if (merged.length < 3 || full < merged.length * 0.75) return null;
  return merged.map((r) => r.cells.map((c) => ({ rs: 1, cs: 1, runs: joinCell(c.flatMap((l) => l.items)) })));
}
