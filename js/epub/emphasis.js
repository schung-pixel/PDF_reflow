// 책의 꾸밈 가운데 굵게, 기울임, 밑줄만 읽는다. 태그, 책의 CSS, style 속성을 함께 본다.
// 글꼴, 크기, 색, 정렬은 읽지 않는다. 책의 CSS는 문서에 붙이지 않고 어느 글이 해당하는지만 본다.
const TAGS = { b: { b: true }, strong: { b: true }, th: { b: true }, i: { i: true }, em: { i: true }, cite: { i: true }, dfn: { i: true }, var: { i: true }, u: { u: true }, ins: { u: true } };
const MAX_RULES = 20000; // 망가뜨린 파일이 시간을 다 쓰지 않게 하는 상한

// 선언에 적힌 것만 돌려준다. inherit처럼 물려받는 값은 적히지 않은 것으로 본다.
function read(style) {
  const found = {};
  const weight = style.getPropertyValue('font-weight');
  if (/^(bold|bolder|normal|lighter|\d+)$/.test(weight)) found.b = /^bold/.test(weight) || Number(weight) >= 600;
  const slant = style.getPropertyValue('font-style');
  if (/^(italic|oblique|normal)/.test(slant)) found.i = slant !== 'normal';
  const line = style.getPropertyValue('text-decoration-line') || style.getPropertyValue('text-decoration');
  if (/underline|overline|line-through|^none/.test(line)) found.u = line.includes('underline');
  return found;
}

// 선택자의 우선순위를 어림한다.
const rank = (selector) => (selector.match(/#[-\w\u0080-\uffff]+/g)?.length ?? 0) * 10000 +
  (selector.match(/\.[-\w\u0080-\uffff]+|\[[^\]]*\]|(?<!:):[-\w]+/g)?.length ?? 0) * 100 +
  (selector.match(/(?:^|[\s>+~])[a-z][-\w]*/gi)?.length ?? 0);

// 괄호, 대괄호, 따옴표 밖의 쉼표에서만 나눈다. :not(.a, .b)를 쪼개면 아무 문단에나 걸린다.
function split(text) {
  const out = [];
  let depth = 0, quote = '', from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (quote) { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && !depth) { out.push(text.slice(from, i)); from = i + 1; }
  }
  out.push(text.slice(from));
  return out.map((s) => s.trim());
}

// 선택자의 맨 끝에 적힌 class, id, 태그. 그것이 없는 요소에는 대 보지 않아 규칙이 많아도 느려지지 않는다.
function keyOf(selector) {
  if (selector.includes('\\')) return '';
  let bare = selector;
  for (let before; before !== bare;) { before = bare; bare = bare.replace(/\([^()]*\)|\[[^[\]]*\]/g, ''); }
  const end = bare.split(/[\s>+~]+/).pop();
  if (end.includes('|')) return '';
  return end.match(/[.#][-\w\u0080-\uffff]+/)?.[0] ?? end.match(/^[a-z][-\w]*/i)?.[0].toLowerCase() ?? '';
}

// 화면에 해당하는 @media, @supports 안의 규칙도 본다.
function* styleRules(list, depth = 0) {
  for (const rule of list) {
    if (rule instanceof CSSStyleRule) yield rule;
    else if (depth < 4 && ((rule instanceof CSSMediaRule && matchMedia(rule.media.mediaText).matches) ||
      (rule instanceof CSSSupportsRule && CSS.supports(rule.conditionText)))) yield* styleRules(rule.cssRules, depth + 1);
  }
}

const PROPERTY = { b: 'font-weight', i: 'font-style', u: 'text-decoration-line' };

// 책의 CSS에서 세 가지를 정하는 규칙만 골라, keyOf로 묶는다. n이 클수록 센 규칙이다.
export function parseRules(css) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css); // @import는 여기서 버려진다. 문서에 붙이지 않아 바깥 주소도 부르지 않는다.
  const found = [], probe = document.createElement('p');
  for (const rule of styleRules(sheet.cssRules)) {
    if (found.length >= MAX_RULES) break;
    const set = Object.entries(read(rule.style));
    if (!set.length) continue;
    for (const selector of split(rule.selectorText)) {
      if (found.length >= MAX_RULES) break;
      try { probe.matches(selector); } catch { continue; } // 알 수 없는 선택자는 버린다.
      for (const [prop, on] of set) {
        const important = rule.style.getPropertyPriority(PROPERTY[prop]) ? 1e9 : 0;
        found.push({ selector, prop, on, rank: important + rank(selector) });
      }
    }
  }
  const byKey = new Map();
  found.sort((a, b) => a.rank - b.rank).forEach((rule, n) => {
    const key = keyOf(rule.selector);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ ...rule, n });
  });
  return byKey;
}

function inline(source) {
  const text = source.getAttribute('style');
  if (!text) return {};
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`x { ${text} }`);
  return sheet.cssRules[0] ? read(sheet.cssRules[0].style) : {};
}

// 원본 요소 안의 글에 적용할 값. 밑줄은 CSS처럼 안쪽에서 끌 수 없다.
export function emphasis(source, rules, outer) {
  const tag = source.localName.toLowerCase();
  const own = { ...TAGS[tag] };
  const best = {};
  const classes = source.getAttribute('class')?.split(/\s+/).filter(Boolean) ?? [];
  for (const key of ['', tag, `#${source.getAttribute('id')}`, ...classes.map((c) => `.${c}`)]) {
    const list = rules.get(key) ?? [];
    // 센 규칙부터 본다. 이미 더 센 규칙이 정한 것은 대 보지 않는다.
    for (let i = list.length - 1; i >= 0; i--) {
      const { selector, prop, on, n } = list[i];
      if (best[prop] > n || !source.matches(selector)) continue;
      own[prop] = on;
      best[prop] = n;
    }
  }
  Object.assign(own, inline(source));
  return { b: own.b ?? outer.b, i: own.i ?? outer.i, u: outer.u || !!own.u };
}

// 글을 해당하는 요소로 감싼다. 글자는 바뀌지 않아 저장한 주석과 검색에는 영향이 없다.
export function mark(text, marks) {
  let node = text;
  if (!text.trim()) return node;
  for (const tag of ['u', 'i', 'b']) {
    if (!marks[tag]) continue;
    const wrap = document.createElement(tag);
    wrap.append(node);
    node = wrap;
  }
  return node;
}
