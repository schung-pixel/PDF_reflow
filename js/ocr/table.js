// 표 모델이 알아낸 칸에 인식한 글을 넣는다. 확신이 없으면 null을 돌려주고, 그때는 그림으로 보여준다.
// DOM에 의존하지 않는다.

// cells: 모델의 칸(쪽 좌표), items: 표 안의 글 줄
export function buildTable({ cells, sure }, items) {
  if (sure < 0.85 || cells.length < 4 || cells.some((c) => c.row < 0)) return null;
  // 칸을 차례로 놓아 빈 곳이나 겹침 없이 네모가 되는지 본다.
  const taken = [];
  for (const cell of cells) {
    const row = (taken[cell.row] ??= []);
    let col = 0;
    while (row[col]) col++;
    for (let r = cell.row; r < cell.row + cell.rs; r++) {
      for (let c = col; c < col + cell.cs; c++) {
        const line = (taken[r] ??= []);
        if (line[c]) return null;
        line[c] = true;
      }
    }
  }
  const height = taken.length, width = Math.max(...taken.map((r) => r?.length ?? 0));
  if (height < 2 || width < 2 || width > 14) return null;
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) if (!taken[r]?.[c]) return null;

  const placed = cells.map((c) => ({ ...c, items: [] }));
  let stray = 0;
  for (const it of items) {
    const x = it.x + it.w / 2, y = it.y - it.h * 0.4;
    const away = (c) => Math.hypot(Math.max(c.x0 - x, 0, x - c.x1), Math.max(c.y0 - y, 0, y - c.y1));
    const near = (c) => away(c) + Math.hypot(x - (c.x0 + c.x1) / 2, y - (c.y0 + c.y1) / 2) * 0.01;
    const best = placed.reduce((a, b) => (near(b) < near(a) ? b : a));
    // 칸에서 멀거나 칸보다 훨씬 넓은 글은 잘못 넣은 것이다.
    if (away(best) > 12 || it.w > best.x1 - best.x0 + it.h * 4) stray++;
    best.items.push(it);
  }
  if (stray > items.length * 0.03 || placed.filter((c) => !c.items.length).length > placed.length * 0.4) return null;

  const rows = Array.from({ length: height }, () => []);
  for (const c of placed) {
    const text = c.items.sort((a, b) => (Math.abs(a.y - b.y) < a.h * 0.6 ? a.x - b.x : a.y - b.y)).map((i) => i.str).join(' ');
    rows[c.row].push({ rs: c.rs, cs: c.cs, text });
  }
  return rows;
}
