// 전체 화면 표에서 둘째 열까지 고정할지 정한다. 특정 문서가 아니라 열의 내용으로 판단한다.
// 첫 열만으로 행을 알아볼 수 없고, 둘째 열이 항목 이름처럼 생겼을 때만 고정한다.
const SERIAL = /^\d{1,4}[.)]?$/;
const NUMERIC = /^[\d\s.,~%()'’\-–—+년월일]+$/;
const textOf = (cell) => cell.runs.map((r) => r.text).join('').trim();

// 합친 칸을 헤아려 각 칸이 시작하는 열을 붙인다.
export function placeCells(rows) {
  const taken = rows.map(() => new Set());
  return rows.map((row, r) => {
    let col = 0;
    return row.map((cell) => {
      while (taken[r].has(col)) col++;
      const at = { cell, col, cs: cell.cs || 1, rs: cell.rs || 1 };
      for (let y = r; y < Math.min(rows.length, r + at.rs); y++) {
        for (let x = col; x < col + at.cs; x++) taken[y].add(x);
      }
      col += at.cs;
      return at;
    });
  });
}

export function pinsSecondColumn(placed, headRows) {
  const columns = Math.max(0, ...placed.map((row) => row.reduce((n, c) => n + c.cs, 0)));
  if (columns < 3) return false;
  const body = placed.slice(headRows).flat();
  const column = (x) => body.filter((c) => c.col === x && c.cs === 1);
  const first = column(0);
  const names = column(1).map((c) => textOf(c.cell)).filter(Boolean);
  if (names.length < 2) return false;
  const nameLike = names.reduce((n, t) => n + t.length, 0) / names.length <= 24 &&
    names.filter((t) => NUMERIC.test(t)).length < names.length * 0.3;
  if (!nameLike) return false;
  // 첫 열이 일련번호이면 이름은 겹쳐도 둘째 열에 있다.
  const labels = first.map((c) => textOf(c.cell)).filter(Boolean);
  if (labels.length >= 2 && labels.every((t) => SERIAL.test(t))) return true;
  // 첫 열이 여러 행을 묶는 분류이면, 둘째 열의 값이 서로 달라야 항목 이름이다.
  return new Set(names).size >= names.length * 0.6 && first.some((c) => c.rs > 1);
}
