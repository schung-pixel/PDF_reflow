// 기호 글꼴(Wingdings, Symbol 따위)로 그린 글자는 PDF에서 사설 영역(U+F0xx)으로 나와 본문 글꼴로는 네모가 된다.
// 원본의 모양과 같거나 가까운 글자로 바꾼다. 글자 수는 바꾸지 않는다.

// 표는 0x20부터 0xFF까지를 32자씩 적었다. 빈칸은 대응하는 글자가 없는 자리이고, 첫 자리(0x20)는 진짜 빈칸이다.
const table = (rows) => {
  const out = { 0x20: ' ' };
  [...rows.join('')].forEach((c, i) => { if (c !== ' ') out[0x20 + i] = c; });
  return out;
};
const NONE = ' '.repeat(32);

const WINGDINGS = table([
  ' ✎✂✁    ☎✆✉✉✉✉✉✉      ⌛       ✇✍',
  '✍✌   ☜☞☝☟✋☺☺☹ ☠⚑⚑✈☼ ❄✝✞✝✠✡☪☯ॐ☸♈♉',
  '♊♋♌♍♎♏♐♑♒♓&&●○■□□□❒⬧⧫◆❖⬥⌧⮹⌘❀❀“” ',
  '⓪①②③④⑤⑥⑦⑧⑨⑩⓿❶❷❸❹❺❻❼❽❾❿        ·•',
  '▪○○○◉◎◎▪□✦✦★✶✴✹✵⯐⌖⟡⌑⯑✪✰         ',
  '   ⮰⮱⮲⮳⮴⮵⮶⮷          ⌫⌦⮘➢⮙⮛⮈⮊⮉⮋←',
  '→↑↓←↑↓→←➔↑↓←↑↓→⇦⇨⇧⇩⬄⇳⬀⬁⬃⬂⇦⇨✗✓☒☑ ',
]);
const WINGDINGS2 = table([
  '     ✄✀                         ',
  '  ☜☞      ☝☟   ✗✓☒☑☒☒⮾⮿⦸⦸    ‽  ',
  '         ⓪①②③④⑤⑥⑦⑧⑨⑩⓿❶❷❸❹❺❻❼❽❾❿ ',
  '☉ ☽☾⸿✝               •●⚫⬤○○○○○⦿◾',
  '■◼⬛⬜□□□□▣□□□⬩⬥◆◇◇◈◇◇◇⬪⬧⧫◊◇◖◗⯊⯋◼⬥',
  '⬟⯂⬣⬢⯃⯄✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳✳',
  '✳✳✳✳✳✶✦✶✦✶★✶✶✷✶✶✹✶✶✯✶✶⯌⯍※⁂      ',
]);
const WINGDINGS3 = table([
  ' ⭠⭢⭡⭣⭦⭧⭩⭨⭰⭲⭱⭳⭶⭸⭻⭽⭤⭥⭪⭬⭫⭭⭍⮠⮡⮢⮣⮤⮥⮦⮧',
  '⮐⮑⮒⮓⮀⮃⭾⭿⮄⮆⮅⮇⮏⮍⮎⮌⭮⭯⎋⌤⌃⌥⎵⍽⇪⮸←↑→↓←↑',
  '→↓←↑→↓←→↑↓↖↗↙↘←↑▲▼△▽◄►◁▷◣◢◤◥    ',
  ' ▲▼◀▶⮜⮞⮝⮟←→↑↓←→↑↓←→↑↓←→↑↓←→↑↓←→↑',
  '↓←→↑↓←→←→←→←←↑→↓→←→←→←→↑↓←→↑↓←→↑',
  '↓←→↑↓←→↑↓⮨⮩⮪⮫⮬⮭⮮⮯←→↑↓↖↗↙↘←→↑↓↖↗↙',
  '↘←→↑↓↖↗↙↘←→↑↓↖↘↗↙               ',
]);
const WEBDINGS = table([
  '                   ⏴⏵⏶⏷⏪⏩⏮⏭⏸⏹⏺  ',
  NONE,
  '⮔✔ □   ■    ✶ ⚫    ❓   ⛳ ⊖  |   ',
  '       ⛷                ✯  ✉    ',
  NONE,
  '                         ☁      ',
  '        Ⓟ♿                      ',
]);
const SYMBOL = {
  ...table([
    ' !∀#∃%&∋()∗+,−./0123456789:;<=>?',
    '≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_',
    '‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼ ',
    NONE,
    '€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵',
    'ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓',
    '◊⟨®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪ ⟩∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭ ',
  ]),
  0xd7: '·',
};
// 글꼴을 알 수 없는 곳(검색, 저장한 표시 찾기)에서는 한 표로 맞춘다. 흔한 Wingdings 글머리를 앞세우고, 나머지는 Symbol을 먼저 본다.
const COMMON = [0x6c, 0x6e, 0x71, 0x75, 0x76, 0x9e, 0x9f, 0xa0, 0xa1, 0xa7, 0xa8, 0xd8, 0xe0, 0xe8, 0xfb, 0xfc];
const ANY = { ...WINGDINGS, ...SYMBOL, ...Object.fromEntries(COMMON.map((c) => [c, c === 0x71 ? '□' : WINGDINGS[c]])) };

// 글꼴 이름으로 그 글꼴의 표를 고른다.
export const symbolTable = (font) => (/wingdings[\s_-]*2/i.test(font) ? WINGDINGS2
  : /wingdings[\s_-]*3/i.test(font) ? WINGDINGS3
    : /wingdings/i.test(font) ? WINGDINGS
      : /webdings/i.test(font) ? WEBDINGS
        : /(?:^|\+)symbol(?:mt|ps)?(?:$|[,-])/i.test(font) ? SYMBOL : null);

export const symbols = (s, map = ANY) => s.replace(/[\uf020-\uf0ff]/g, (c) => map[c.charCodeAt(0) & 0xff] ?? c);

// 표에도 없는 사설 영역 글자(한글 프로그램 전용 기호 따위)는 홀로 서 있으면 네모 대신 글머리표로 둔다.
// 글자 사이에 낀 것(옛 한글, 합자)은 뜻이 있는 글자라 그대로 둔다.
const PRIVATE = '\\ue000-\\uf8ff\\u{f0000}-\\u{10fffd}';
const LONE = new RegExp(`(?<![\\p{L}\\p{N}${PRIVATE}])[${PRIVATE}](?![\\p{L}\\p{N}${PRIVATE}])`, 'gu');
export const shown = (s, map) => symbols(s, map ?? ANY).replace(LONE, '•');

// 그 쪽의 글꼴 번호로 표를 찾는다. 글꼴 이름은 쪽의 그리기 명령을 읽은 뒤에야 알 수 있다.
export function fontTables(page) {
  const seen = new Map();
  return (id) => {
    if (!seen.has(id)) {
      let table = null;
      try { table = page.commonObjs.has(id) ? symbolTable(page.commonObjs.get(id)?.name || '') : null; } catch { /* 글꼴 정보가 없으면 함께 쓰는 표 */ }
      seen.set(id, table);
    }
    return seen.get(id);
  };
}

// 기호 글꼴의 글자는 글꼴마다 뜻이 다르다. 리플로우, 원본의 글자층, 검색이 같은 글자를 쓰도록 모두 이렇게 바꾼다.
const HAS_PRIVATE = new RegExp(`[${PRIVATE}]`, 'u');
export async function named(page, content) {
  if (!content.items.some((i) => i.str && HAS_PRIVATE.test(i.str))) return content;
  await page.getOperatorList();
  const tableOf = fontTables(page);
  return { ...content, items: content.items.map((i) => (i.str && HAS_PRIVATE.test(i.str) ? { ...i, str: shown(i.str, tableOf(i.fontName)) } : i)) };
}
