// 스캔한 쪽의 그림에서 표(가로줄 묶음)와 그림(글자가 아닌 큰 덩어리)의 자리를 찾는다.
// 입력은 밝기 배열, 결과는 그 배열의 좌표. DOM에 의존하지 않는다.

export function findRegions(gray, W, H, textBoxes) {
  const rules = horizontalRules(gray, W, H);
  const tables = [];
  for (const r of rules) {
    const thin = r.end - r.y <= W * 0.012 ? 1 : 0;
    const t = tables.find((g) => r.y - g.y1 < H * 0.3 &&
      Math.min(r.x1, g.x1) - Math.max(r.x0, g.x0) > 0.8 * Math.min(r.x1 - r.x0, g.x1 - g.x0));
    if (t) { t.x0 = Math.min(t.x0, r.x0); t.x1 = Math.max(t.x1, r.x1); t.y1 = r.end; t.count += thin; }
    else tables.push({ x0: r.x0, x1: r.x1, y0: r.y, y1: r.end, count: thin });
  }
  const out = tables.filter((t) => t.count >= 3).map((t) => grow({ kind: 'table', x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1 }, textBoxes));
  return [...out, ...pictures(gray, W, H, [...textBoxes, ...out])];
}

// 맨 위나 아래의 선이 옅어 놓치면, 바로 붙은 짧은 글(칸의 글)을 따라 표를 넓힌다.
// 폭이 넓은 글(제목, 설명, 본문)을 만나면 멈춘다.
function grow(table, boxes) {
  const width = table.x1 - table.x0;
  const heights = boxes.map((b) => b.y1 - b.y0).sort((a, b) => a - b);
  const gap = (heights[Math.floor(heights.length / 2)] ?? 0) * 0.8;
  const cells = boxes.filter((b) => b.x0 > table.x0 - gap && b.x1 < table.x1 + gap && b.x1 - b.x0 < width * 0.35);
  for (let changed = true; changed;) {
    changed = false;
    for (const b of cells) {
      if (b.y0 < table.y0 - 1 && b.y1 > table.y0 - gap) { table.y0 = b.y0; changed = true; }
      if (b.y1 > table.y1 + 1 && b.y0 < table.y1 + gap) { table.y1 = b.y1; changed = true; }
    }
  }
  return table;
}

export function horizontalRules(gray, W, H) {
  const rules = [];
  // 살짝 기운 줄도 이어지게 위아래 한 칸을 함께 본다.
  const dark = (x, y) => gray[y * W + x] < 228 || gray[(y - 1) * W + x] < 228 || gray[(y + 1) * W + x] < 228;
  for (let y = 1; y < H - 1; y++) {
    let start = -1, last = -1, best = null;
    for (let x = 0; x <= W; x++) {
      if (x < W && dark(x, y)) {
        if (start < 0 || x - last > 4) start = x;
        last = x;
        if (!best || last - start > best[1] - best[0]) best = [start, last];
      }
    }
    if (!best || best[1] - best[0] < W * 0.4) continue;
    const prev = rules.at(-1);
    if (prev && y - prev.end <= 2) { prev.end = y; prev.x0 = Math.min(prev.x0, best[0]); prev.x1 = Math.max(prev.x1, best[1]); }
    else rules.push({ y, end: y, x0: best[0], x1: best[1] });
  }
  // 조금 두꺼운 것은 색칠한 표 머리일 수 있어 남긴다. 더 두꺼운 것은 그림이나 그림자다.
  return rules.filter((r) => r.end - r.y <= W * 0.06);
}

function pictures(gray, W, H, taken) {
  const size = Math.max(4, Math.round(W / 60)), cols = Math.floor(W / size), rows = Math.floor(H / size);
  const ink = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = (c + 0.5) * size, cy = (r + 0.5) * size;
      // 글자 줄과 표, 쪽 가장자리의 그림자는 뺀다.
      if (cx < W * 0.02 || cx > W * 0.98 || cy < H * 0.02 || cy > H * 0.98) continue;
      if (taken.some((b) => cx > b.x0 - size && cx < b.x1 + size && cy > b.y0 - size && cy < b.y1 + size)) continue;
      let dark = 0;
      for (let y = r * size; y < (r + 1) * size; y++) for (let x = c * size; x < (c + 1) * size; x++) dark += gray[y * W + x] < 180;
      ink[r * cols + c] = dark > size * size * 0.08 ? 1 : 0;
    }
  }
  const found = [], stack = [];
  for (let s = 0; s < ink.length; s++) {
    if (!ink[s]) continue;
    let c0 = cols, c1 = 0, r0 = rows, r1 = 0, n = 0;
    stack.push(s);
    ink[s] = 0;
    while (stack.length) {
      const i = stack.pop(), c = i % cols, r = Math.floor(i / cols);
      n++;
      c0 = Math.min(c0, c); c1 = Math.max(c1, c); r0 = Math.min(r0, r); r1 = Math.max(r1, r);
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const x = c + dc, y = r + dr, j = y * cols + x;
          if (x >= 0 && x < cols && y >= 0 && y < rows && ink[j]) { ink[j] = 0; stack.push(j); }
        }
      }
    }
    const box = { kind: 'picture', x0: c0 * size, y0: r0 * size, x1: (c1 + 1) * size, y1: (r1 + 1) * size };
    if (box.x1 - box.x0 >= W * 0.1 && box.y1 - box.y0 >= H * 0.05 && n >= 12) found.push(box);
  }
  return found;
}
