// 책의 꾸밈 가운데 굵게, 기울임, 밑줄만 읽는다. 태그, 책의 CSS, style 속성을 함께 본다.
// 글꼴, 크기, 색, 정렬은 읽지 않는다. 책의 CSS는 문서에 붙이지 않고 어느 글이 해당하는지만 본다.
const TAGS = { b: { b: true }, strong: { b: true }, th: { b: true }, i: { i: true }, em: { i: true }, cite: { i: true }, dfn: { i: true }, var: { i: true }, u: { u: true }, ins: { u: true } };
const MAX_RULES = 3000; // 망가뜨린 파일이 시간을 다 쓰지 않게 하는 상한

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

// 책의 CSS에서 세 가지를 정하는 규칙만, 약한 것부터
export function parseRules(css) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css); // @import는 여기서 버려진다. 문서에 붙이지 않아 바깥 주소도 부르지 않는다.
  const found = [];
  for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSStyleRule)) continue;
    const set = Object.entries(read(rule.style));
    if (!set.length) continue;
    for (const selector of rule.selectorText.split(',')) {
      for (const [key, on] of set) {
        const name = { b: 'font-weight', i: 'font-style', u: 'text-decoration-line' }[key];
        const important = rule.style.getPropertyPriority(name) ? 1e9 : 0;
        found.push({ selector: selector.trim(), key, on, rank: important + rank(selector.trim()) });
      }
      if (found.length >= MAX_RULES) return found.sort((a, b) => a.rank - b.rank);
    }
  }
  return found.sort((a, b) => a.rank - b.rank);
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
  const own = { ...TAGS[source.localName.toLowerCase()] };
  for (const { selector, key, on } of rules) {
    try { if (source.matches(selector)) own[key] = on; } catch { /* 알 수 없는 선택자는 넘어간다. */ }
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
