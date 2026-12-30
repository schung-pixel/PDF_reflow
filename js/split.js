// 사전이 나누지 않는 단어에 줄바꿈 자리를 넣는 규칙. 넣은 표시는 눈에 안 보이고, 글을 읽는 곳에서는 뺀다.
export const SHY = '\u00ad', ZWSP = '\u200b', JOIN = '\u2060'; // JOIN: 여기서는 줄을 바꾸지 않는다
export const unmark = (s) => s.replace(/[\u00ad\u200b\u2060]/g, '');

const VOWEL = /[aeiouy]/i;
// 함께 소리 나서 가르지 않는 글자 쌍
const PAIRS = new Set(['th', 'ch', 'sh', 'ph', 'ck', 'qu', 'gh', 'ng', 'tr', 'dr', 'pr', 'br', 'cr', 'gr', 'fr', 'pl', 'bl', 'cl', 'gl', 'fl', 'st', 'sp', 'sc']);

// 음절이 갈릴 만한 곳(모음+자음|모음, 자음|자음)인가. 앞뒤로 세 글자 이상 남긴다.
function boundary(word, i) {
  if (i < 3 || i > word.length - 3 || !VOWEL.test(word.slice(0, i)) || !VOWEL.test(word.slice(i))) return false;
  const a = word[i - 1], b = word[i];
  if (VOWEL.test(b)) return false;
  return VOWEL.test(a) ? VOWEL.test(word[i + 1]) : !PAIRS.has((a + b).toLowerCase());
}

function syllables(word) {
  let out = word[0];
  for (let i = 1; i < word.length; i++) {
    // 자음이 이어져 두 곳이 붙어 있으면 뒤의 것을 쓴다(Soft|ware).
    out += (boundary(word, i) && !boundary(word, i + 1) ? SHY : '') + word[i];
  }
  return out;
}

// 괄호 안의 종목코드(여섯 자리). 앞뒤로 두 자리는 남기고 하이픈 없이 나눈다.
export const CODE = /(\(A?)(\d{6})(?!\d)/;
const digits = (_, open, code) => open + code.slice(0, 2) + [...code.slice(2, 5)].join(ZWSP) + code.slice(5);

// 공백 없는 덩어리 하나. 인터넷 주소는 관례대로 구두점 뒤에서 하이픈 없이 나눈다.
export const breakable = (token) => (/\/|www\./i.test(token)
  ? token.replace(/[/.?&=_-](?=.)/g, `$&${ZWSP}`)
  : token.replace(new RegExp(CODE, 'g'), digits).replace(/[A-Za-z]{7,}/g, syllables));
