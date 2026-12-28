// 영어만 있는 문서인지 본다. 영문 전용 글꼴은 그런 문서에서만 고를 수 있다.
const OTHER = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}]/u;
const ENOUGH = 40; // 영문 글자가 이보다 적으면(글 없는 스캔본) 알 수 없다.

// nums 쪽(장)의 글을 보아 참, 거짓, 알 수 없음(null)을 돌려준다. 다른 글자가 나오면 바로 그친다.
export async function isEnglish(nums, textOf, stale = () => false) {
  let latin = 0;
  for (const num of nums) {
    const text = await textOf(num);
    if (stale()) return null;
    if (OTHER.test(text)) return false;
    latin += text.match(/[A-Za-z]/g)?.length ?? 0;
  }
  return latin >= ENOUGH ? true : null;
}
