// 기호 글꼴(Wingdings, Symbol)로 그린 글자는 PDF에서 사설 영역(U+F0xx)으로 나와 본문 글꼴로는 네모가 된다.
// 원본의 모양과 같은 글자로 바꾼다. 글자 수는 바꾸지 않는다.
const WINGDINGS = {
  0x6c: '●', 0x6e: '■', 0x71: '□', 0x75: '◆', 0x76: '❖', 0x9e: '·', 0x9f: '•', 0xa0: '▪', 0xa1: '○', 0xa7: '▪', 0xa8: '□',
  0xd8: '➢', 0xe0: '→', 0xe8: '➔', 0xfb: '✗', 0xfc: '✓',
};
const SYMBOL = {
  0x44: 'Δ', 0x57: 'Ω', 0x61: 'α', 0x62: 'β', 0x64: 'δ', 0x67: 'γ', 0x6b: 'κ', 0x6c: 'λ', 0x6d: 'μ',
  0xa3: '≤', 0xa5: '∞', 0xac: '←', 0xad: '↑', 0xae: '→', 0xaf: '↓', 0xb0: '°', 0xb1: '±', 0xb3: '≥', 0xb4: '×',
  0xb7: '•', 0xb8: '÷', 0xb9: '≠', 0xbb: '≈', 0xd7: '·', 0xde: '⇒',
};
const ANY = { ...SYMBOL, ...WINGDINGS };

// 글꼴 이름으로 그 글꼴의 표를 고른다. Wingdings 2, 3은 배열이 달라 손대지 않는다.
export const symbolTable = (font) => (/wingdings(?![\s-]*[23])/i.test(font) ? WINGDINGS
  : /(?:^|\+)symbol(?:mt|ps)?(?:$|[,-])/i.test(font) ? SYMBOL : null);

// 글꼴을 알 수 없는 곳(검색, 저장한 표시 찾기)에서는 두 표를 함께 써서 같은 글자로 맞춘다.
export const symbols = (s, table = ANY) => s.replace(/[\uf020-\uf0ff]/g, (c) => table[c.charCodeAt(0) & 0xff] ?? c);
