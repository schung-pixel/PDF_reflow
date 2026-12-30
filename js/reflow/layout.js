// 글자의 위치와 크기로 읽는 순서, 제목, 문단, 각주를 판단한다.
import { findTables, findFigures, buildGrid, buildColumnGrid, chartAround, inside, itemCenter, union } from './graphics.js';

const HANGUL = /[가-힣]/;
const CJK_NO_SPACE = /[\u3040-\u30ff\u4e00-\u9fff]/;
const SYMBOL_BULLET = /^\s*[•·∙・‣▪▫■□◆◇◈○●◦⊙◉★▶▸►➢※☞✓✔-]\s?/;
const LONE_BULLET = /^[•·∙・‣▪▫■□◆◇◈○●◦⊙◉★▶▸►➢※☞✓✔]$/;
const BULLET = /^\s*(?:[⊙◉★∙・◈▸➢]|[•·‣▪▫■□◆◇○●◦▶►※☞✓✔-]\s|[①-⑳]|\(?\d{1,2}[.)]\s|[가-하]\.\s|\[\d{1,3}\]\s)/;
const CAPTION = /^\s*(?:[<〈\[［【(]\s*)?(?:표|그림|도표|자료|Table|Fig(?:ure|\.)?)\s*[\dⅠ-Ⅹ]/i;
// 자리를 옮길 만큼 설명이 분명한 줄: 번호 뒤에 구두점이나 띄움이 온다. "표 1에서 보듯이" 같은 본문은 아니다.
export const TITLED = /^\s*(?:[<〈\[［【(]\s*)?(?:(?:표|그림|도표|자료)\s*[\dⅠ-Ⅹ]+(?:[-.]\d+)*(?:[>〉\]］】).:|]|\s|$)|(?:Table|TABLE|Fig(?:ure|\.)?|FIG(?:URE|\.)?)\s*[\dIVXⅠ-Ⅹ]+(?:[-.]\d+)*\s*(?:[.:|—–-]|$|(?=\s[A-Z(])))/;
const NUMBERED = /^\d{1,2}(?:\.\d{1,2})*\.?\s/;
const SUBNUMBERED = /^\d{1,2}(?:\.\d{1,2})+\.?\s/;
const SECTION_START = /^\s*(?:Abstract|Keywords|초록|요약)\s*(?:\||:|$)/i;
const SENTENCE_END = /[.!?。…:]["'”’)\]]?$|[다요음함됨임]\.$/;

// 단위, 출처, 주를 적은 줄은 표 너머의 앞 문단에 이어 붙이지 않는다.
const NOTE_LINE = /^\s*(?:※|[(（\[［]\s*(?:단위|자료|출처|Source|Unit)|(?:단위|자료|출처|주\s?\d{0,2}|Source|Note|Unit)\s*[:：])/i;

const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

// ---------- 줄 만들기 ----------

// 표에서 나란한 두 칸의 숫자는 사이가 좁아도 따로 둔다(자릿수가 많은 열).
const WHOLE_NUMBER = /^[-−–+(]?\d[\d,.]*[%)]?$/;
const twoNumbers = (a, b) => WHOLE_NUMBER.test(a.str.trim()) && WHOLE_NUMBER.test(b.str.trim()) && b.x - a.x - a.w > b.size * 0.3;

// 같은 높이에 있고 서로 가까운 글자를 조각으로 묶는다. apart(앞, 뒤)가 참이면 가까워도 나눈다.
function makeLines(items, maxGap, spaces = [], apart = null) {
  const bySize = [...items].sort((a, b) => b.size - a.size || a.y - b.y || a.x - b.x);
  const rows = [];
  for (const it of bySize) {
    const row = rows.find((r) => {
      const dy = it.y - r.y;
      if (Math.abs(dy) <= r.size * 0.28) return true;
      // 위 첨자, 아래 첨자
      return it.size < r.size * 0.82 && dy > -r.size * 0.75 && dy < r.size * 0.4 &&
        it.x < r.x1 + r.size * (it.str.trim().length <= 6 ? 2 : 0.8) && it.x + it.w > r.x0 - r.size * 0.8;
    });
    if (row) {
      row.items.push(it);
      row.x0 = Math.min(row.x0, it.x);
      row.x1 = Math.max(row.x1, it.x + it.w);
    } else rows.push({ y: it.y, size: it.size, x0: it.x, x1: it.x + it.w, items: [it] });
  }

  const lines = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    let part = [];
    let right = -Infinity;
    const push = () => {
      if (part.some((i) => i.str.trim())) {
        const line = lineOf(part, row);
        line.spaceAfter ||= spaces.some((s) => Math.abs(s.y - line.y) < line.size * 0.35 &&
          s.x > line.x1 - line.size * 0.25 && s.x < line.x1 + line.size * 1.2);
        lines.push(line);
      }
      part = [];
    };
    for (const it of row.items) {
      if (!it.str.trim()) { part.push(it); continue; }
      const before = apart && part.findLast((i) => i.str.trim());
      if (part.length && (it.x - right > maxGap * row.size || (before && apart(before, it)))) push();
      part.push(it);
      right = Math.max(right, it.x + it.w);
    }
    push();
  }
  return lines.sort((a, b) => a.y - b.y || a.x0 - b.x0);
}

function lineOf(items, row) {
  const solid = items.filter((i) => i.str.trim());
  // 본문보다 크게 그린 글머리 기호는 줄 크기에서 뺀다. 그러지 않으면 다음 줄이 다른 문단이 된다.
  const words = solid.filter((i) => !LONE_BULLET.test(i.str.trim()));
  const size = Math.max(...(words.length ? words : solid).map((i) => i.size));
  const chars = solid.reduce((n, i) => n + i.str.length, 0);
  const boldChars = solid.filter((i) => i.bold).reduce((n, i) => n + i.str.length, 0);
  const runs = [];
  let prev = null;
  for (const it of items) {
    let s = it.str;
    if (prev && !/\s$/.test(prev.str) && !/^\s/.test(s) && it.x - (prev.x + prev.w) > size * 0.18) s = ' ' + s;
    const small = it.size < size * 0.82 && s.trim();
    const sup = small && it.y < row.y - size * 0.15;
    const sub = small && !sup && it.y > row.y + size * 0.08;
    addRun(runs, s, !!sup, !!sub, it.bold);
    prev = it;
  }
  return {
    y: row.y, size, bold: boldChars / Math.max(1, chars) > 0.7,
    // 굵은 저자명의 가는 위 첨자처럼 작은 글자는 빼고 판단한다.
    allBold: solid.filter((i) => i.size >= size * 0.82 && i.str.trim().length > 1).every((i) => i.bold),
    x0: Math.min(...solid.map((i) => i.x)), x1: Math.max(...solid.map((i) => i.x + i.w)),
    runs, items, spaceAfter: /\s$/.test(items[items.length - 1].str),
  };
}

function addRun(runs, text, sup = false, sub = false, bold = false) {
  const last = runs[runs.length - 1];
  // 빈칸과 위아래 첨자는 굵기로 나누지 않는다. 나누면 앞뒤 빈칸을 지울 때 낱말이 붙는다.
  if (last && (!text.trim() || ((sup || sub) && last.sup === sup && last.sub === sub))) bold = last.bold;
  else if (last && !last.text.trim()) last.bold = bold;
  if (last && last.sup === sup && last.sub === sub && !last.bold === !bold) last.text += text;
  else runs.push({ text, sup, sub, bold: !!bold });
}

function collapseSpread(text, spacing) {
  text = text.replace(/(?<![^\s])(?:[A-Z] ){3,}[A-Z](?![^\s])/g, (run) => run.replace(/ /g, ''));
  return text.replace(/(?:(?<![^\s])[가-힣,](?: +)){4,}[가-힣,](?![^\s])/g, (run) => {
    const chars = run.split(/ +/);
    let out = chars[0];
    for (let i = 1; i < chars.length; i++) {
      const glue = chars[i] === ',' || (chars[i - 1] !== ',' && !spacing.needsSpace(out, chars[i], true));
      out += (glue ? '' : ' ') + chars[i];
    }
    return out;
  });
}

export const plain = (runs) => runs.map((r) => r.text).join('');
const mainText = (line) => line.runs.filter((r) => !r.sup).map((r) => r.text).join('').trim();

// ---------- 줄 잇기 ----------

// 그런 문서에도 빈칸이 빠진 줄이 가끔 있다. 낱말 중간일 수 없는 자리만 띄운다.
function missingSpace(prevText, nextText, spacing) {
  if (/(?:[,;]|[가-힣]\.)$/.test(prevText)) return HANGUL.test(nextText.charAt(0));
  const last = prevText.split(/\s+/).pop(), first = nextText.split(/\s+/)[0];
  if (first.length < 2 || !HANGUL.test(first) || /^(?:부터|까지|마저|조차|밖에)/.test(first)) return false;
  return /를$/.test(last) || /(?:을|다는|라는)$/.test(last) && spacing.has(last);
}

function joiner(prevText, nextText, spaceAfter, spacing) {
  if (spaceAfter && !/^[)\]}.,%·⋅]/.test(nextText)) return ' ';
  const a = prevText.slice(-1), b = nextText.charAt(0);
  if (CJK_NO_SPACE.test(a) && CJK_NO_SPACE.test(b)) return '';
  // 줄 끝 빈칸을 남기는 문서라면, 빈칸이 없는 것은 낱말 중간에서 줄이 바뀌었다는 뜻이다.
  if (spacing.keepsSpaces && (HANGUL.test(a) || HANGUL.test(b))) {
    return missingSpace(prevText, nextText, spacing) ? ' ' : '';
  }
  if (HANGUL.test(a) && HANGUL.test(b)) return spacing.needsSpace(prevText, nextText) ? ' ' : '';
  if (/[(\[“‘<「『]$/.test(a) || /^[)\]”’>」』,.%]/.test(b)) return '';
  if (/[\/~–—]$/.test(a)) return '';
  return ' ';
}

export function appendLine(runs, line, spacing, prevSpaceAfter) {
  const next = line.runs.map((r) => ({ ...r }));
  if (!runs.length) { runs.push(...next); return; }
  const prev = plain(runs).replace(/\s+$/, '');
  const head = plain(next).replace(/^\s+/, '');
  const lastRun = runs[runs.length - 1];
  lastRun.text = lastRun.text.replace(/\s+$/, '');
  next[0].text = next[0].text.replace(/^\s+/, '');

  if (/\u00ad$/.test(prev)) {
    lastRun.text = lastRun.text.replace(/\u00ad$/, '');
  } else if (/[A-Za-z][-‐]$/.test(prev) && /^[a-z]/.test(head)) {
    // 줄 끝에서 잘린 영단어. 문서 안에 하이픈 있는 꼴이 따로 있으면 하이픈을 남긴다.
    const left = prev.split(/\s+/).pop().slice(0, -1).replace(/^[^A-Za-z]+/, '');
    const right = head.split(/[^A-Za-z-]/)[0];
    if (!spacing.has(`${left}-${right}`.toLowerCase())) lastRun.text = lastRun.text.replace(/[-‐]$/, '');
  } else if (!/[A-Za-z0-9][-‐]$/.test(prev)) {
    const j = joiner(prev, head, prevSpaceAfter, spacing);
    if (j) lastRun.text += j;
  }
  for (const r of next) addRun(runs, r.text, r.sup, r.sub, r.bold);
}

const tidy = (runs, spacing) => {
  for (let i = 0, end; i < runs.length; i = end) {
    // 굵기로만 나뉜 조각은 이어서 본다. 자간을 벌린 낱말이 조각 사이에 걸칠 수 있다.
    for (end = i + 1; end < runs.length && runs[end].sup === runs[i].sup && runs[end].sub === runs[i].sub; end++);
    const group = runs.slice(i, end);
    const joined = plain(group), text = collapseSpread(joined, spacing);
    if (text === joined) continue;
    // 줄어든 것은 빈칸뿐이라, 남은 글자를 순서대로 나눠 담는다.
    let at = 0;
    for (const r of group) r.text = Array.from(r.text.split(''), (c) => (text[at] === c ? (at++, c) : '')).join('');
  }
  return runs;
};

// 좁은 칸에서는 빈칸 없이 낱말 사이에서 줄이 바뀌기도 한다. 조사나 어미가 아닌 온전한 낱말
// 둘이 만나고 붙여 쓴 꼴이 문서에 없으면 띄운다. 한글 뒤의 영단어도 띄운다.
function separateWords(prevText, nextText, spacing) {
  const a = prevText.trim(), b = nextText.trim();
  if (/[가-힣]$/.test(a) && /^[A-Za-z]{2}/.test(b)) return true;
  const head = b.split(/\s+/)[0];
  // 영단어 뒤의 온전한 낱말(조사가 아닌 것), 직함 뒤의 세 글자 이름도 띄운다.
  if (/[A-Za-z]{2}$/.test(a) && /^[가-힣]{2,}$/.test(head) && spacing.has(head) && !/^(?:으로|에서|에게|부터|까지|이며|이고|라는)/.test(head)) return true;
  if (/(?:위원|연구원|교수|박사|대표|이사|주임|매니저|팀장|센터장|원장|실장)$/.test(a) && /^[김이박최정강조윤장임한오서신권황안송류유홍전고문양손배백허남심노하곽성차주우구민설][가-힣]{2}$/.test(head) &&
    !/^(?:이사|이며|이고|이다|이라|이자|장[은이을의]|회[의는가])/.test(head)) return true;
  const bare = (w) => w.replace(/[^가-힣A-Za-z0-9]/g, '');
  if (/[⋅·∙\/]/.test(a.split(/\s+/).pop() + b.split(/\s+/)[0])) return false;
  const last = bare(a.split(/\s+/).pop()), first = bare(b.split(/\s+/)[0]);
  if (last.length < 2 || first.length < 2 || /^(?:에|하|되|으로|부터|까지)/.test(first)) return false;
  return spacing.has(last) && spacing.has(first) && !spacing.has(last + first);
}

function joinCell(items, spacing, spaces) {
  const runs = [];
  let spaceAfter = false;
  const lines = makeLines(items, 100, spaces);
  const widest = Math.max(0, ...lines.map((l) => l.x1 - l.x0));
  for (const [i, line] of lines.entries()) {
    appendLine(runs, line, spacing, spaceAfter);
    // 두 글자 넘게 남았는데 바꾼 줄은 낱말이 잘린 것이 아니라 일부러 나눈 것이다.
    spaceAfter = line.spaceAfter || widest - (line.x1 - line.x0) > line.size * 2 ||
      (lines[i + 1] && separateWords(plain(line.runs), plain(lines[i + 1].runs), spacing));
  }
  return tidy(runs, spacing);
}

// ---------- 2단 판단 ----------

// 본문이 2단이면 가운데 빈 세로띠의 x좌표를 돌려준다.
function findGutter(chunks, width) {
  const narrow = chunks.filter((c) => c.x1 - c.x0 < width * 0.55);
  if (narrow.length < 16) return null;
  let best = null;
  for (let x = width * 0.3; x <= width * 0.7; x += 2) {
    const crossing = narrow.filter((c) => c.x0 < x - 1 && c.x1 > x + 1).length;
    const left = narrow.filter((c) => c.x1 <= x + 1);
    const right = narrow.filter((c) => c.x0 >= x - 1);
    const wide = (side) => side.filter((c) => c.x1 - c.x0 > width * 0.28).length;
    if (wide(left) < 6 || wide(right) < 6) continue;
    if (crossing > narrow.length * 0.12) continue;
    const score = crossing * 1000 + Math.abs(x - width / 2);
    if (!best || score < best.score) best = { x, score };
  }
  return best?.x ?? null;
}

// 목차: 제목과 멀리 떨어진 쪽 번호를 제목 줄 끝에 붙인다. 오른끝을 맞춘 번호가 네 줄 넘게,
// 아래로 갈수록 커지거나 같게 늘어설 때만 목차로 본다.
function joinPageNumbers(lines) {
  const pairs = [];
  for (const num of lines) {
    const n = plain(num.runs).trim();
    if (!/^\d{1,4}$/.test(n)) continue;
    const host = lines.filter((o) => o !== num && Math.abs(o.y - num.y) < num.size * 0.3 && o.x1 < num.x0)
      .sort((a, b) => b.x1 - a.x1)[0];
    if (host && num.x0 - host.x1 > num.size * 2 && /[가-힣A-Za-z]{2}/.test(plain(host.runs))) pairs.push({ num, host, n: Number(n) });
  }
  const gone = new Set();
  for (const first of pairs) {
    if (gone.has(first.num)) continue;
    const column = pairs.filter((q) => !gone.has(q.num) && Math.abs(q.num.x1 - first.num.x1) <= 2.5).sort((a, b) => a.num.y - b.num.y);
    if (column.length < 4 || column.some((q, i) => i && q.n < column[i - 1].n)) continue;
    for (const { num, host, n } of column) {
      addRun(host.runs, `\u2003${n}`, false, false, host.runs.at(-1)?.bold);
      host.items = [...host.items, ...num.items];
      host.x1 = num.x1;
      host.entry = true;
      gone.add(num);
    }
  }
  return lines.filter((l) => !gone.has(l));
}

// 1단 쪽에서 그림 옆에 놓인 것들의 읽는 순서를 잡는다. 그림의 자리는 그대로 두고 순서 값(at)만 정한다.
function orderBesideFigures(elements, page, bodySize) {
  const figures = elements.filter((e) => e.type === 'figure');
  const lines = elements.filter((e) => e.type === 'line');
  const center = (e) => (e.x0 + e.x1) / 2;
  // 나란한 두 그림은 저마다 제목, 그림, 출처를 이어서 읽는다. 둘레의 본문과 다음 제목은 건드리지 않는다.
  const text = (l) => plain(l.runs).trim();
  const next = (a, b) => b.y0 - a.y1 < b.size * 0.6; // 바로 이어지는 줄
  // 그림 제목: '도표 1.'처럼 번호가 붙었거나 굵은 줄. 그 줄부터 그림까지(부제 포함)를 함께 옮긴다.
  const isTitle = (l) => CAPTION.test(text(l)) || (l.runs.every((r) => r.bold || !r.text.trim()) && !/[.다]$/.test(text(l)));
  const titleLines = (near) => {
    let from = near.findLastIndex(isTitle);
    if (from < 0) return [];
    while (from > 0 && isTitle(near[from - 1]) && next(near[from - 1], near[from])) from--;
    return near.slice(from);
  };
  // 그림 아래는 출처나 설명, 또는 본문보다 작은 글씨로 시작해 같은 크기로 이어지는 줄만 그림의 것이다.
  const noteLines = (under) => {
    if (!under.length || !(NOTE_LINE.test(text(under[0])) || CAPTION.test(text(under[0])) || under[0].size < bodySize * 0.95)) return [];
    let end = 1;
    while (end < under.length && Math.abs(under[end].size - under[end - 1].size) < 0.5 && next(under[end - 1], under[end])) end++;
    return under.slice(0, end);
  };
  const paired = new Set();
  for (const a of figures) {
    const narrow = (f) => f.x1 - f.x0 < page.width * 0.55;
    const b = figures.find((o) => o !== a && !paired.has(o) && narrow(a) && narrow(o) && center(a) < page.width / 2 && center(o) > page.width / 2 &&
      Math.min(a.y1, o.y1) - Math.max(a.y0, o.y0) > Math.min(a.y1 - a.y0, o.y1 - o.y0) * 0.6);
    if (!b || paired.has(a)) continue;
    const middle = (center(a) + center(b)) / 2;
    const own = (f) => {
      const side = lines.filter((l) => l.at == null && (f === a ? l.x1 <= middle + 8 : l.x0 >= middle - 8));
      // 바로 아래에 다른 그림이 시작하는 줄은 그 그림의 제목이지 이 그림의 주석이 아니다.
      const heads = (l) => figures.some((o) => o !== f && o.y0 >= l.y1 - 4 && o.y0 - l.y1 < 30 && l.x0 < o.x1 && l.x1 > o.x0);
      const under = side.filter((l) => l.y0 >= f.y1 - 2 && l.y0 < f.y1 + 30).sort((p, q) => p.y - q.y);
      const stop = under.findIndex(heads);
      return {
        above: titleLines(side.filter((l) => l.y > f.y0 - 40 && l.y <= f.y0 + 2).sort((p, q) => p.y - q.y)),
        below: noteLines(stop < 0 ? under : under.slice(0, stop)),
      };
    };
    const [left, right] = [own(a), own(b)];
    // 양쪽에 제목이나 출처가 함께 있을 때만 짝으로 읽는다.
    if (!(left.above.length && right.above.length) && !(left.below.length && right.below.length)) continue;
    let at = Math.min(a.y0, b.y0, ...[...left.above, ...right.above].map((l) => l.y0));
    for (const e of [...left.above, a, ...left.below, ...right.above, b, ...right.below]) e.at = at += 0.001;
    paired.add(a).add(b);
  }
  // 그림 옆의 짧은 설명은 그림이 가운데를 끊지 않게 그림 앞에 모아 읽는다.
  for (const f of figures) {
    if (paired.has(f) || f.x1 - f.x0 < page.width * 0.4) continue;
    const beside = lines.filter((l) => l.at == null && l.x1 <= f.x0 + 2 && l.y > f.y0 - l.size * 1.5 && l.y0 < f.y1).sort((p, q) => p.y - q.y);
    // 그림 옆에 넓은 줄이 있으면 그림을 감싸 흐르는 본문이다. 문단 끝의 짧은 줄을 떼어 내지 않는다.
    const wide = (l) => l.x1 - l.x0 >= page.width * 0.25;
    if (beside.some((l) => wide(l) && l.y0 > f.y0 && l.y1 < f.y1)) continue;
    beside.filter((l) => !wide(l)).forEach((l, i) => { l.at = f.y0 - 1 + i * 0.001; });
  }
}

// 긴 표 둘이 좌우로 나란하면 글줄이 적어도 2단이다. 표마다 제 제목 다음에 읽는다.
function tableGutter(blocks, page) {
  const tall = blocks.filter((b) => b.type === 'table' && b.x1 - b.x0 < page.width * 0.55 && b.y1 - b.y0 > page.height * 0.4);
  for (const a of tall) {
    const b = tall.find((o) => o.x0 >= a.x1 && Math.min(a.y1, o.y1) - Math.max(a.y0, o.y0) > (a.y1 - a.y0) * 0.6);
    if (b) return (a.x1 + b.x0) / 2;
  }
  return null;
}

// 단 순서: 전체 폭 요소를 경계로 삼아, 그 사이에서는 왼쪽 단을 모두 읽고 오른쪽 단으로 간다.
// 두 단에 걸친 표나 그림의 설명은 좁아도 거기에 붙여 둔다. 그러지 않으면 단의 글 사이에 낀다.
function keepCaptions(sorted, boxes) {
  const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1;
  const narrow = sorted.filter((e) => e.type !== 'line' && !e.span);
  const texts = sorted.filter((e) => e.type === 'line' && !e.span);
  const column = Math.max(0, ...texts.map((l) => l.x1 - l.x0)); // 단의 글줄 너비
  const lifted = [];
  for (const cap of sorted) {
    if (cap.type !== 'line' || !TITLED.test(plain(cap.runs))) continue;
    // 한 단의 그림이나 표에 바로 붙은 설명은 그쪽 것이다.
    const own = narrow.some((n) => overlaps(n, cap) && (Math.abs(cap.y0 - n.y1) < cap.size * 2 || Math.abs(n.y0 - cap.y) < cap.size * 2));
    if (own) continue;
    // 설명에 이어지는 줄: 바로 아래에서 같은 크기로 이어지는 것
    const chain = [cap];
    for (const e of sorted) {
      const last = chain.at(-1);
      // 단을 거의 채운 줄만 다음 줄로 이어진다. 짧게 끝난 설명 아래의 줄은 본문이다.
      if (e.type === 'line' && chain.length < 5 && last.x1 - last.x0 > column * 0.75 && e.y > last.y && e.y - last.y < cap.size * 1.6 &&
        Math.abs(e.size - cap.size) < cap.size * 0.05 && Math.abs(e.x0 - cap.x0) < cap.size * 2 && !TITLED.test(plain(e.runs))) chain.push(e);
    }
    // 다른 단의 글이 같은 높이에 있으면 여러 줄을 옮길 수 없다. 옮기면 두 단의 글이 한 줄씩 섞인다.
    const others = texts.filter((o) => !chain.includes(o));
    const beside = chain.some((e) => others.some((o) => Math.abs(o.y - e.y) < e.size * 0.9));
    for (const box of boxes) {
      if (!overlaps(box, cap)) continue;
      const fits = chain.filter((e) => e.y <= box.y0 + cap.size * 0.5);
      const above = fits.length && box.y0 - fits.at(-1).y < cap.size * 3 && box.y0 - cap.y > -cap.size * 0.5;
      const below = cap.y0 - box.y1;
      if (above) {
        // 설명과 표 사이에 다른 단의 글이 있으면 그대로 둔다.
        if (!others.some((o) => o.y > cap.y - cap.size * 0.9 && o.y0 < box.y0)) for (const e of fits) e.span = true;
      } else if (below > -cap.size * 0.5 && below < cap.size * 2.5 && (chain.length === 1 || !beside)) {
        for (const e of chain) e.span = true;
        if (beside) lifted.push(cap);
      }
    }
  }
  // 한 줄 설명은 같은 높이의 다른 단 첫 줄보다 먼저 읽는다.
  for (const cap of lifted) {
    sorted.splice(sorted.indexOf(cap), 1);
    const at = sorted.findIndex((o) => o.type === 'line' && o.y > cap.y - cap.size * 0.9);
    sorted.splice(at < 0 ? sorted.length : at, 0, cap);
  }
}

function orderElements(elements, gutter) {
  const sorted = [...elements].sort((a, b) => (a.at ?? a.y0) - (b.at ?? b.y0) || a.x0 - b.x0);
  if (gutter == null) return [{ list: sorted }];
  const spanning = sorted.filter((e) => e.x0 < gutter - 4 && e.x1 > gutter + 4);
  for (const e of sorted) {
    e.span = spanning.includes(e) ||
      (e.type === 'line' && spanning.some((s) => s.type === 'line' && Math.abs(s.y - e.y) < e.size * 0.3));
  }
  keepCaptions(sorted, spanning.filter((e) => e.type !== 'line'));
  const out = [];
  let left = [], right = [], full = [];
  const flushColumns = () => {
    if (left.length) out.push({ list: left });
    if (right.length) out.push({ list: right });
    left = []; right = [];
  };
  const flushFull = () => { if (full.length) out.push({ list: full }); full = []; };
  for (const e of sorted) {
    if (e.span) { flushColumns(); full.push(e); }
    else { flushFull(); ((e.x0 + e.x1) / 2 < gutter ? left : right).push(e); }
  }
  flushColumns(); flushFull();
  return out;
}

// 본문 바깥 좁은 여백에 작은 글씨로 놓인 설명(저자 정보, 용어 풀이)
function sideNotes(chunks, page, ctx) {
  const body = chunks.filter((c) => c.size >= ctx.bodySize * 0.95 && c.x1 - c.x0 > page.width * 0.2);
  if (body.length < 8) return [];
  const xs = body.map((c) => c.x0).sort((a, b) => a - b), ends = body.map((c) => c.x1).sort((a, b) => a - b);
  const left = xs[Math.floor(xs.length * 0.05)], right = ends[Math.floor(ends.length * 0.95)];
  const side = chunks.filter((c) => c.size < ctx.bodySize * 0.95 && c.x1 - c.x0 < page.width * 0.25 &&
    (c.x1 <= left + 4 || c.x0 >= right - 4));
  return side.length >= 3 ? side : [];
}

// ---------- 쪽 전체 ----------

// '단 맞춤'이 쓴다: 표와 그림을 뺀 글줄과, 그 글줄로 본 단 사이의 자리.
export function columnLayout(page) {
  const tables = findTables(page);
  const boxes = [...tables, ...findFigures(page, tables)];
  const items = page.items.filter((it) => !boxes.some((b) => inside(b, itemCenter(it), 2)));
  const chunks = makeLines(items, 0.9, page.spaces);
  return { chunks, boxes: [...boxes, ...clusters(page)], gutter: findGutter(chunks, page.width) };
}

// 그림으로 알아보지 못한 도형과 이미지도 잘리지 않게, 가까이 붙은 것끼리 묶는다.
// 쪽 바탕과 단 사이의 긴 세로줄은 뺀다.
function clusters(page) {
  // 가로줄끼리는 옆으로 좁게 잇는다. 단 사이(14pt 안팎)를 건너 두 단의 괘선이 하나가 되지 않게 한다.
  const flat = (e) => e.y1 - e.y0 < 2;
  const near = (a, b) => {
    const reach = flat(a) && flat(b) ? 10 : 16;
    return a.x0 - b.x1 < reach && b.x0 - a.x1 < reach && a.y0 - b.y1 < 16 && b.y0 - a.y1 < 16;
  };
  const made = [];
  for (const b of [...page.images, ...page.paths]) {
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (w * h > page.width * page.height * 0.8 || (w < 3 && h > page.height * 0.3)) continue;
    let box = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
    for (let i = made.length - 1; i >= 0; i--) {
      if (near(made[i], box)) box = union(box, made.splice(i, 1)[0]);
    }
    made.push(box);
  }
  return made;
}

export function fallbackReason(page) {
  const text = page.items.map((i) => i.str).join('');
  const chars = text.replace(/\s/g, '').length;
  const imageArea = page.images.reduce((n, r) => n + Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0), 0);
  const cover = imageArea / (page.width * page.height);
  if (chars < 40 && cover > 0.4) return '스캔한 쪽';
  if (chars > 0 && (text.match(/[\ufffd\ue000-\uf8ff]/g)?.length ?? 0) / chars > 0.15) return '글자를 읽을 수 없는 쪽';
  if (page.width > page.height * 1.15) {
    const sizes = page.items.filter((i) => i.str.trim()).map((i) => i.size);
    if (median(sizes) >= 13 || chars < 900) return '슬라이드 형식';
  }
  return null;
}

export function layoutPage(page, ctx) {
  // 글자 인식을 거친 쪽은 선과 그림 대신 인식할 때 찾은 자리를 쓴다.
  const reason = page.scanned ? (page.bad ? '글자를 인식하지 못한 쪽' : null) : fallbackReason(page);
  if (reason) return [{ type: 'original', reason, page: page.num, y: 0 }];

  let items = page.items.filter((it) => !ctx.isRepeated(page, it));
  const tables = page.scanned ? [] : findTables(page);
  const figures = page.scanned ? [] : findFigures(page, tables);
  const blocksFromGraphics = [];
  for (const { kind, rows, ...box } of page.regions ?? []) {
    items = items.filter((it) => !inside(box, itemCenter(it), 2));
    if (rows) {
      const cells = rows.map((row) => row.map(({ text, ...cell }) => ({ ...cell, runs: [{ text, sup: false, sub: false }] })));
      // 인식한 표는 원본 그림도 함께 볼 수 있게 한다.
      blocksFromGraphics.push({ type: 'table', rows: cells, scanned: true, ...box });
    } else blocksFromGraphics.push({ type: 'figure', kind, ...box });
  }

  for (const t of tables) {
    let mine = items.filter((it) => inside(t, itemCenter(it), 2));
    if (!mine.some((i) => i.str.trim())) continue;
    let rows = buildGrid(t, mine, (cellItems) => joinCell(cellItems, ctx.spacing, page.spaces));
    if (t.hRulesOnly) rows = buildColumnGrid(makeLines(mine, 0.9, page.spaces, twoNumbers), (cellItems) => joinCell(cellItems, ctx.spacing, page.spaces));
    if (!rows && t.hRulesOnly) {
      // 가로줄 사이가 보통 본문이면 표가 아니다.
      const lines = makeLines(mine, 0.9, page.spaces);
      const split = lines.filter((l) => lines.some((o) => o !== l && Math.abs(o.y - l.y) < 2)).length;
      if (split < lines.length * 0.4) continue;
    }
    const chart = rows ? null : chartAround(page, t);
    if (chart) mine = items.filter((it) => inside(chart, itemCenter(it), 2));
    items = items.filter((it) => !mine.includes(it));
    const area = chart ?? t;
    const box = { x0: area.x0 - 2, y0: area.y0 - 2, x1: area.x1 + 2, y1: area.y1 + 2 };
    blocksFromGraphics.push(rows ? { type: 'table', rows, ...box } : { type: 'figure', kind: 'table', ...box });
  }

  for (const f of figures) {
    // 그림 안과 바로 옆의 짧은 글자(축 이름 등)는 그림에 포함한다.
    let box = { x0: f.x0, y0: f.y0, x1: f.x1, y1: f.y1 };
    // 영역 아래쪽에 걸친 그림 설명은 이미지에 넣지 않고 글로 둔다.
    const caption = items.find((it) => CAPTION.test(it.str) && inside(f, itemCenter(it)) && it.y - it.size > f.y0 + (f.y1 - f.y0) * 0.6);
    if (caption) box.y1 = f.y1 = caption.y - caption.size - 1;
    // 그림 바로 아래에서 시작하는 설명의 첫 줄부터는 라벨로 끌어오지 않는다.
    const below = items.find((it) => CAPTION.test(it.str) && it.y > f.y1 && it.y - it.size < f.y1 + 24 && it.x < f.x1 && it.x + it.w > f.x0 - 60);
    const mine = items.filter((it) =>
      !(caption && it.y >= caption.y - 1) && !(below && it.y >= below.y - 2) && (inside(f, itemCenter(it)) || (it.str.trim().length <= 14 && !CAPTION.test(it.str) && it.size < ctx.bodySize * 0.95 &&
        // 옆 그림 안의 눈금 숫자는 그 그림의 것이다.
        !figures.some((o) => o !== f && inside(o, itemCenter(it))) &&
        inside({ ...f, x0: f.x0 - 40, x1: f.x1 + 40 }, itemCenter(it), 12))));
    for (const it of mine) box = union(box, { x0: it.x, x1: it.x + it.w, y0: it.y - it.size, y1: it.y + it.size * 0.25 });
    items = items.filter((it) => !mine.includes(it));
    blocksFromGraphics.push({ type: 'figure', ...box });
  }

  const side = sideNotes(makeLines(items, 0.9, page.spaces), page, ctx);
  const aside = items.filter((it) => side.some((s) => s.items.includes(it)));
  items = items.filter((it) => !aside.includes(it));
  const chunks = makeLines(items, 0.9, page.spaces);
  const gutter = findGutter(chunks, page.width) ?? tableGutter(blocksFromGraphics, page);
  let lines;
  if (gutter == null) lines = makeLines(items, 4, page.spaces);
  else {
    const isLeft = (it) => it.x + it.w / 2 < gutter;
    const spanRows = chunks.filter((c) => c.x0 < gutter - 4 && c.x1 > gutter + 4);
    const onSpanRow = (it) => spanRows.some((r) => Math.abs(r.y - it.y) < r.size * (it.size < r.size * 0.82 ? 0.7 : 0.3));
    lines = [
      ...makeLines(items.filter(onSpanRow), 4, page.spaces),
      ...makeLines(items.filter((it) => !onSpanRow(it) && isLeft(it)), 4, page.spaces),
      ...makeLines(items.filter((it) => !onSpanRow(it) && !isLeft(it)), 4, page.spaces),
    ];
  }

  const elements = [
    ...joinPageNumbers(lines).map((l) => ({ type: 'line', ...l, y0: l.y - l.size, y1: l.y })),
    ...blocksFromGraphics,
  ];

  if (gutter == null) orderBesideFigures(elements, page, ctx.bodySize);

  const out = [];
  const notes = [];
  for (const { list } of orderElements(elements, gutter)) {
    const part = paragraphs(list, page, ctx, notes);
    if (part[0]) part[0].lead = true;
    out.push(...part);
  }
  if (aside.length) {
    const sideOut = paragraphs(makeLines(aside, 4, page.spaces).map((l) => ({ type: 'line', ...l })), page, ctx, notes);
    for (const b of sideOut) out.push({ ...b, type: 'p', small: true, side: true, openEnd: false });
  }
  for (const b of out) b.page = page.num;
  if (notes.length) out.push({ type: 'footnotes', notes, page: page.num, y: page.height * 0.9 });

  if (!out.length) return [{ type: 'original', reason: '읽을 글이 없는 쪽', page: page.num, y: 0 }];
  return out;
}

function paragraphs(list, page, ctx, notes) {
  const lines = list.filter((e) => e.type === 'line');
  const right = lines.length ? Math.max(...lines.map((l) => l.x1)) : 0;
  const pitches = [];
  for (let i = 1; i < lines.length; i++) {
    const d = lines[i].y - lines[i - 1].y;
    if (d > 0 && d < lines[i].size * 2.6) pitches.push(d / lines[i].size);
  }
  const pitch = median(pitches) || 1.4;
  // 왼쪽 기준선: 같은 글머리 위치가 섞여 있어도 가장 자주 나오는 시작점
  const starts = new Map();
  for (const l of lines) starts.set(Math.round(l.x0), (starts.get(Math.round(l.x0)) || 0) + 1);
  const left = [...starts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;

  // 괄호 없는 각주 번호: 숫자만 따로 있고 한 칸 띄어 본문이 온다.
  const hanging = (l) => {
    const [num, next] = l.items.filter((i) => i.str.trim());
    return /^\d{1,2}$/.test(num?.str.trim()) && !!next && next.x - (num.x + num.w) > l.size * 0.4;
  };

  // 쪽 아래의 작은 글씨 중 번호나 기호로 시작하는 것부터는 각주다.
  const footStart = lines.findIndex((l) =>
    l.y > page.height * 0.66 && l.size < ctx.bodySize * 0.9 &&
    (l.runs[0]?.sup || hanging(l) || /^\s*(?:\*|†|‡|§|¶|주\s?\d|\d{1,2}\))/.test(plain(l.runs))) &&
    lines.filter((o) => o.y > l.y && o.size > ctx.bodySize * 0.95 && Math.abs(o.x0 - l.x0) < page.width * 0.3).length === 0);
  const footLines = new Set(footStart >= 0 ? lines.slice(footStart) : []);
  for (const l of footLines) {
    const text = plain(l.runs).trim();
    if (l.runs[0]?.sup || hanging(l) || /^(?:\*|†|‡|§|¶|주\s?\d|\d{1,2}[).])/.test(text) || !notes.length) notes.push({ runs: l.runs.map((r) => ({ ...r })) });
    else appendLine(notes[notes.length - 1].runs, l, ctx.spacing, false);
  }

  // 괄호로 시작하는 제목은 한 줄로 끝나지만, 첫 줄이 단의 오른쪽 끝까지 찼으면 다음 줄로 이어진 것이다.
  // 그 줄만큼 넓은 줄이 따로 없으면 끝까지 찼는지 알 수 없어 나눈다. 단위나 출처 줄은 제목이 아니다.
  const runsOn = (line, next) => right - line.x1 <= line.size * 2.5 && lines.some((l) => l !== line && l.x1 >= line.x1 - line.size) &&
    !/^\s*(?:※|[(（\[［]?\s*(?:단위|자료|출처|주\s*[:：)\d]|Source|Note|Unit))/i.test(next);

  const out = [];
  let para = null;
  let prev = null;
  const flush = () => {
    if (!para) return;
    tidy(para.runs, ctx.spacing);
    const text = plain(para.runs).trim();
    if (text) {
      const big = para.size >= ctx.bodySize * 1.12;
      const boldTitle = !CAPTION.test(text) && para.bold && para.lines <= 2 && text.length <= 70 && !/(?:\.|다)$/.test(text);
      const symbol = SYMBOL_BULLET.test(text) && para.size < ctx.bodySize * 1.3;
      if (!symbol && ((big && text.length <= 160) || boldTitle)) {
        out.push({ ...para, type: 'heading', level: para.size >= ctx.bodySize * 1.45 ? 2 : para.size >= ctx.bodySize * 1.12 ? 3 : 4 });
      } else {
        out.push({ ...para, type: 'p', small: para.size < ctx.bodySize * 0.88, bullet: BULLET.test(text) });
      }
    }
    para = null;
  };

  for (const e of list) {
    if (e.type !== 'line') { flush(); out.push({ ...e, y: e.y0 }); prev = null; continue; }
    if (footLines.has(e)) continue;
    const text = mainText(e);
    let fresh = !para || !prev;
    if (!fresh) {
      const gap = e.y - prev.y;
      const sizeChange = Math.abs(e.size - prev.size) > prev.size * 0.1;
      // 낱말 중간에서 꽉 차게 넘어온 줄의 '다. '는 글머리가 아니라 앞 문장의 끝이다.
      const bullet = BULLET.test(text) && !(/^[가-하]\.\s/.test(text) && /[가-힣]$/.test(mainText(prev)) && right - prev.x1 < prev.size * 1.5);
      const indented = e.x0 - left > e.size * 0.8 && Math.abs(prev.x0 - left) < e.size * 0.5 && !para.bulletStart;
      const shortEnd = right - prev.x1 > prev.size * 3 && SENTENCE_END.test(mainText(prev));
      const outdented = para.bulletStart && e.x0 < para.bulletX - e.size * 0.6;
      // 쪽 번호가 붙은 목차 줄은 거기서 항목이 끝난다.
      // 단의 오른쪽에 왼끝을 맞춰 쌓은 짧은 줄들(저자, 소속 표기)은 줄마다 따로 둔다.
      const stacked = prev.x0 - left > (right - left) * 0.4 && Math.abs(e.x0 - prev.x0) < e.size * 0.5 &&
        prev.x1 - prev.x0 < (right - left) * 0.5;
      fresh = stacked || gap > prev.size * Math.max(pitch * 1.3, pitch + 0.35) || gap <= 0 || sizeChange || bullet || indented ||
        shortEnd || outdented || prev.entry || CAPTION.test(text) || SECTION_START.test(text) ||
        para.caption && !runsOn(prev, text) || !para.bulletStart && !para.capStart &&
        // 굵은 소제목 다음에 오는 본문이나 '굵은 말머리 + 본문' 줄은 새 문단이다.
        (para.allBold && !e.allBold || e.bold && !prev.bold && SENTENCE_END.test(mainText(prev)));
      // "1. 서론" 같은 절 제목은 글머리처럼 보인다. 한 줄을 다 채우지 않은 굵은 번호 줄 뒤에
      // 보통 글이나 아래 번호("3.1")가 오면 제목으로 보고 끊는다.
      // 번호 목록의 굵은 말머리는 그대로 둔다: 본문보다 크거나, 아래 번호가 있거나, 위를 띄우고 들여쓰지 않은 것만 제목이다.
      const titled = () => para.size >= ctx.bodySize * 1.05 || SUBNUMBERED.test(text) || SUBNUMBERED.test(plain(para.runs).trim()) ||
        para.gap > pitch * 1.5 && e.x0 < para.x0 + e.size * 0.5;
      // 다음 줄의 첫 낱말(긴 주소 등)이 남은 자리에 안 들어가 넘어온 것은 제목의 끝이 아니다.
      const wrapped = () => {
        const first = e.items.find((i) => i.str.trim());
        const text = first.str.trim();
        return first.w * text.split(/\s+/)[0].length / text.length > right - prev.x1 - prev.size * 0.3;
      };
      fresh ||= para.allBold && para.lines <= 2 && right - prev.x1 > prev.size * 3 && !wrapped() &&
        NUMBERED.test(plain(para.runs).trim()) && (!e.allBold || SUBNUMBERED.test(text)) && titled();
    }
    if (fresh) {
      flush();
      para = { runs: [], size: e.size, bold: e.bold, allBold: e.allBold, lines: 0, y: e.y - e.size, x0: e.x0, gap: prev ? (e.y - prev.y) / e.size : Infinity,
        bulletStart: BULLET.test(text), bulletX: e.x0, capStart: CAPTION.test(text), caption: /^\s*[<〈\[［【]/.test(text) && CAPTION.test(text) && !/[>〉\]］】](?:에|은|는|의|을|를|과|와)/.test(text) };
    }
    appendLine(para.runs, e, ctx.spacing, prev && !fresh ? prev.spaceAfter : false);
    para.lines++;
    para.bold = para.bold && e.bold;
    para.allBold = para.allBold && e.allBold;
    para.openEnd = !e.entry && right - e.x1 < e.size * 2.5 && !SENTENCE_END.test(text);
    prev = e;
  }
  flush();
  return out;
}

// 단이나 쪽이 바뀌며 끊긴 문단을 잇는다. 사이에 낀 그림, 표, 각주는 문단 뒤로 보낸다.
export function stitch(blocks, spacing) {
  const out = [];
  for (const b of blocks) {
    if (b.type === 'p' && !b.side && !b.bulletStart && !SECTION_START.test(plain(b.runs)) && !CAPTION.test(plain(b.runs))) {
      let i = out.length - 1;
      while (i >= 0 && (out[i].type === 'figure' || out[i].type === 'table' || out[i].type === 'footnotes' ||
        (out[i].type === 'p' && (out[i].side || (out[i].small && !b.small) || CAPTION.test(plain(out[i].runs)))))) i--;
      const prev = out[i];
      if ((b.lead || i < out.length - 1) && prev?.type === 'p' && prev.openEnd && b.page - (prev.lastPage ?? prev.page) <= 1 && prev.small === b.small && Math.abs(prev.size - b.size) < 0.8 && !NOTE_LINE.test(plain(b.runs))) {
        const merged = { ...prev, runs: prev.runs.map((r) => ({ ...r })), openEnd: b.openEnd, lastPage: b.page };
        appendLine(merged.runs, b, spacing, false);
        out[i] = merged;
        continue;
      }
    }
    out.push(b);
  }
  return out;
}
