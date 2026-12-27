// 두 인식 결과 합치기: 글자는 PaddleOCR, 띄어쓰기 자리는 Tesseract에서 가져온다.
// DOM에 의존하지 않는다.

const split = (text) => {
  const chars = [], spaces = new Set();
  text.split(/\s+/).filter(Boolean).forEach((word, i) => {
    if (i) spaces.add(chars.length);
    chars.push(...word);
  });
  return { chars, spaces };
};

export function addSpaces(text, other) {
  const a = split(text), b = split(other);
  const n = a.chars.length, m = b.chars.length;
  if (!n || !m || n * m > 4e6) return text;
  // 가장 길게 겹치는 글자 차례(LCS)로 두 글을 맞춘다.
  const len = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i][j] = a.chars[i] === b.chars[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
  }
  const at = new Map();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a.chars[i] === b.chars[j]) at.set(i++, j++);
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  let out = '';
  for (let i = 0; i < n; i++) {
    const near = at.has(i) && at.get(i - 1) === at.get(i) - 1 && b.spaces.has(at.get(i));
    if (i && (a.spaces.has(i) || near)) out += ' ';
    out += a.chars[i];
  }
  return out;
}

// 줄 상자와 높이가 맞고 가로로 겹치는 줄들의 글을 왼쪽부터 잇는다.
export function textIn(box, lines) {
  return lines
    .filter((l) => {
      const y = (l.y0 + l.y1) / 2;
      const x = Math.max(l.x0, Math.min(l.x1, box.x));
      return l.x1 > box.x - box.w / 2 && l.x0 < box.x + box.w / 2 &&
        Math.abs(y - box.y - (x - box.x) * Math.tan(box.a)) < box.h * 0.4;
    })
    .sort((p, q) => p.x0 - q.x0)
    .map((l) => l.text.trim())
    .join(' ');
}
