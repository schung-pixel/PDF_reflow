// '원본 서식 사용': 책의 꾸밈 가운데 글의 모양에 관한 것만 골라, 그 장 안에서만 적용한다.
// 색, 배경, 글꼴, 위치 지정, 바깥 주소는 버린다. 색과 글꼴은 읽기 설정을 따른다.
const PROPS = /^(text-align|text-align-last|text-indent|text-transform|text-decoration-(line|style|thickness)|font-(style|weight|size)|font-variant(-[a-z-]+)?|line-height|letter-spacing|word-spacing|white-space(-collapse)?|text-wrap-mode|(margin|padding)-(top|right|bottom|left)|border-(top|right|bottom|left)-(width|style)|border-collapse|list-style-type|vertical-align|float|clear|display|width|max-width)$/;
const BOX = /^(margin|padding|width|max-width|float|display)/;
const SIZES = { 'xx-small': '0.6em', 'x-small': '0.75em', small: '0.89em', medium: '1em', large: '1.2em', 'x-large': '1.5em', 'xx-large': '2em', 'xxx-large': '2.5em' };
const LIMIT = { px: 48, pt: 36, em: 8, rem: 8, '%': 100 };
const KEYWORDS = /^[a-z-]+( [a-z-]+)*$/; // 괄호(함수)는 받지 않는다.
const MAX_RULES = 2000;

function value(name, v) {
  if (name === 'display') return /^(block|inline|inline-block)$/.test(v) ? v : null;
  // 길이는 아는 단위만 받는다. vw, vh, cm처럼 화면이나 종이 크기를 따르는 것은 장 밖까지 커질 수 있다.
  const length = v.match(/^(-?\d*\.?\d+)(px|pt|em|rem|%)$/);
  if (name === 'font-size') {
    // 고정 크기는 버려서 글자 크기 설정이 그대로 먹게 한다.
    if (SIZES[v]) return SIZES[v];
    if (v === 'smaller' || v === 'larger') return v;
    if (!length || length[2] === 'px' || length[2] === 'pt') return null;
    const n = length[2] === '%' ? length[1] / 100 : Number(length[1]);
    return `${Math.min(2.5, Math.max(0.6, n))}em`;
  }
  if (name === 'line-height' && length && (length[2] === 'px' || length[2] === 'pt')) return null;
  if (name.startsWith('width') || name === 'max-width') return length && /em|%/.test(length[2]) && length[1] > 0 && length[1] <= LIMIT[length[2]] ? v : null;
  if (!length) {
    if (v === '0' || KEYWORDS.test(v)) return v;
    if (name === 'line-height') return /^\d*\.?\d+$/.test(v) && v <= 3 ? v : null;
    return name === 'font-weight' && /^([1-9]00|1000)$/.test(v) ? v : null;
  }
  const [, n, unit] = length;
  if (name.startsWith('border') && Math.abs(n) > (unit === 'em' || unit === 'rem' ? 1 : 12)) return null;
  if (name.endsWith('spacing') && Math.abs(n) > (unit === 'em' || unit === 'rem' ? 1 : 12)) return null;
  if (n < 0 && !(name === 'text-indent' && n >= -4)) return null;
  const max = unit === '%' && name !== 'line-height' && name !== 'font-size' ? 30 : name === 'line-height' && unit === '%' ? 300 : LIMIT[unit];
  return Math.abs(n) <= max ? `${n}${unit === 'rem' ? 'em' : unit}` : null;
}

// 선언에서 허용한 것만 [이름, 값]으로
export function declarations(style, root = false) {
  const found = [];
  for (const name of style) {
    if (!PROPS.test(name) || (root && BOX.test(name))) continue;
    const v = value(name, style.getPropertyValue(name).trim());
    if (v) found.push([name, v]);
  }
  return found;
}

export const classes = (names) => names.trim().split(/\s+/).filter(Boolean).map((c) => `c-${c}`).join(' ');

const PART = /^(\*|[a-z][a-z0-9]*)?([.#][-\w\u0080-\uffff]+)*(:(first-child|last-child|first-of-type|last-of-type)|::?(first-letter|first-line))*$/i;

// 선택자를 그 장 안의 것으로 바꾼다. 알 수 없는 모양은 버린다.
function scoped(selector, scope) {
  const parts = selector.trim().split(/\s*([>+~])\s*|\s+/).filter(Boolean);
  if (/^(html|body)$/i.test(parts[0])) {
    parts.shift();
    if (parts[0] === '>') parts.shift();
    if (!parts.length) return { selector: scope, root: true };
  }
  // 맨 앞의 ~, +, >는 그 장의 이웃을 가리키게 되므로 버린다.
  if (/^[>+~]$/.test(parts[0])) return null;
  const out = [];
  for (const part of parts) {
    if (/^[>+~]$/.test(part)) out.push(part);
    else if (!PART.test(part) || /^(html|body)\b/i.test(part)) return null;
    else out.push(part.replace(/([.#])([-\w\u0080-\uffff]+)/g, (m, kind, name) => (kind === '.' ? `.c-${name}` : `[data-anchor="${name}"]`)));
  }
  return { selector: `${scope} ${out.join(' ')}`, root: false };
}

// 책의 CSS 글을 그 장에 가둔 규칙들로
export function rules(css, scope) {
  const source = new CSSStyleSheet();
  source.replaceSync(css); // @import는 여기서 버려진다.
  const found = [];
  for (const rule of source.cssRules) {
    if (!(rule instanceof CSSStyleRule) || found.length >= MAX_RULES) continue;
    for (const selector of rule.selectorText.split(',')) {
      const to = scoped(selector, scope);
      if (!to) continue;
      const body = declarations(rule.style, to.root).map(([name, v]) => `${name}: ${v}`).join('; ');
      if (body) found.push(`${to.selector} { ${body} }`);
    }
  }
  return found;
}
