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

const segBox = (s) => (s.h ? { x0: s.a, x1: s.b, y0: s.p, y1: s.p } : { x0: s.p, x1: s.p, y0: s.a, y1: s.b });

export function findTables(page) {
  const segs = ruleSegments(page);
  const groups = cluster(segs.map((s) => ({ ...segBox(s), seg: s })), 2);
  const tables = [];
  const hOnly = [];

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
  const used = new Set();
  for (let i = 0; i < hOnly.length; i++) {
    if (used.has(i)) continue;
    const base = hOnly[i].box;
    let box = { ...base }, count = 1;
    for (let j = i + 1; j < hOnly.length; j++) {
      const o = hOnly[j].box;
      if (Math.abs(o.x0 - base.x0) < 4 && Math.abs(o.x1 - base.x1) < 4 && o.y0 - box.y1 < page.height * 0.45) {
        box = union(box, o); count++; used.add(j);
      }
    }
    if (count >= 2 && box.y1 - box.y0 > 20 && !tables.some((t) => touches(t, box))) {
      tables.push({ ...box, hRulesOnly: true, count });
    }
  }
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

  let boxes = cluster([...images, ...drawings], 3).map((g) => g.box);
  const curves = (r) => page.paths.filter((p) => p.curved && inside(r, [(p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2])).length;
  // 둥근 모서리가 있는 표까지 도식으로 보지 않도록, 칸에 글이 제대로 담기지 않는 것만 고른다.
  const readable = (t) => !!buildGrid(t, page.items.filter((it) => inside(t, itemCenter(it), 2)), () => []);
  // 테두리 안을 꺾은선이나 곡선 하나가 크게 지나가면 표가 아니라 그래프다. 닫힌 모양(둥근 테두리, 동그라미)과
  // 짧게 끊긴 선(빗금)은 그런 선으로 치지 않는다.
  const traces = page.paths.filter((p) => p.stroke && !p.filled && !p.closed && p.slants >= 3 * p.moves && p.slants > p.straights);
  const across = ruleSegments(page).filter((s) => s.h);
  const plotted = (t) => {
    const w = t.x1 - t.x0, h = t.y1 - t.y0;
    const big = traces.filter((p) => inside(t, [(p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2], 2) && p.x1 - p.x0 > w * 0.5 && p.y1 - p.y0 > h * 0.2);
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
  const diagrams = tables.filter((t) => plotted(t) || (curves(t) >= 12 && !readable(t)));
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
      if (last && l.x0 - last.x1 < size * 0.6) last.x1 = Math.max(last.x1, l.x1);
      else out.push({ x0: l.x0, x1: l.x1 });
    }
    return out;
  };
  const cols = cover(lines);
  if (cols.length < 2 || cols.length > 10) return null;

  const sorted = [...lines].sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const rows = [];
  for (const l of sorted) {
    const c = cols.findIndex((q) => l.x0 >= q.x0 - 1 && l.x1 <= q.x1 + 1);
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
