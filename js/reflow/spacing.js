// 줄이 바뀐 자리의 한글 띄어쓰기를 정한다.
// PDF에는 그 자리에 빈칸이 있었는지 남지 않는 경우가 많으므로, 같은 문서의 줄 안쪽 글에서
// "이 글자와 저 글자는 붙여 쓰는가, 띄어 쓰는가"를 세어 판단한다.
const HANGUL = /[가-힣]/;
const bare = (w) => w.replace(/[^가-힣A-Za-z0-9]/g, '');

export class Spacing {
  constructor() {
    this.words = new Set(); // 줄 양 끝을 뺀 온전한 낱말 (잘린 조각이 섞이지 않게)
    this.pairs = new Map(); // 두 글자: [붙임, 띄움]
    this.after = new Map(); // 앞 글자: [붙임, 띄움]
    this.before = new Map(); // 뒤 글자: [붙임, 띄움]
    this.total = [1, 1];
    this.ends = [0, 0]; // 줄 수: [끝에 빈칸 없음, 있음]
  }

  // 낱말을 쪼개지 않고 줄을 바꾸는 문서인지 본다. 그런 문서는 줄이 바뀐 자리가 늘 띄어쓰기다.
  detectWordWrap(pages) {
    let split = 0, boundary = 0;
    for (const rows of pages) {
      for (let i = 1; i < rows.length; i++) {
        const a = rows[i - 1], b = rows[i];
        if (b.y - a.y > a.size * 2.2 || Math.abs(a.left - b.left) > a.size * 3) continue;
        const last = bare(a.text.trim().split(/\s+/).pop()), first = bare(b.text.trim().split(/\s+/)[0]);
        if (!HANGUL.test(last.slice(-1)) || !HANGUL.test(first.charAt(0))) continue;
        const whole = this.words.has(last) && this.words.has(first);
        if (this.words.has(last + first)) { if (!whole) split++; }
        else if (whole) boundary++;
      }
    }
    this.wordWrap = boundary >= 8 && split <= boundary * 0.1;
  }

  has(word) { return this.words.has(word); }

  get keepsSpaces() {
    const [plain, spaced] = this.ends;
    return spaced >= 10 && spaced / (plain + spaced) >= 0.25;
  }

  learnRow(text) {
    const tokens = text.trim().split(/\s+/);
    for (const t of tokens.slice(1, -1)) {
      const w = bare(t);
      if (w.length >= 2 && HANGUL.test(w)) this.words.add(w);
    }
    for (const w of text.match(/[A-Za-z]+(?:-[A-Za-z]+)+/g) ?? []) this.words.add(w.toLowerCase());
    const s = tokens.join(' ');
    for (let i = 0; i + 1 < s.length; i++) {
      const a = s[i];
      let b = s[i + 1], spaced = 0;
      if (b === ' ') { b = s[i + 2]; spaced = 1; }
      if (!b || !HANGUL.test(a) || !HANGUL.test(b)) continue;
      for (const [map, key] of [[this.pairs, a + b], [this.after, a], [this.before, b]]) {
        if (!map.has(key)) map.set(key, [0, 0]);
        map.get(key)[spaced]++;
      }
      this.total[spaced]++;
    }
  }

  needsSpace(prevText, nextText, within = false) {
    if (this.wordWrap && !within) return true;
    const last = bare(prevText.split(/\s+/).pop()), first = bare(nextText.split(/\s+/)[0]);
    if (this.words.has(last + first)) return false;
    const a = prevText.slice(-1), b = nextText.charAt(0);
    const pair = this.pairs.get(a + b);
    if (pair && pair[0] !== pair[1]) return pair[1] > pair[0];
    const odds = ([joined, spaced]) => Math.log((spaced + 0.5) / (joined + 0.5));
    const none = [0, 0];
    const prior = odds(this.total);
    return odds(this.after.get(a) ?? none) + odds(this.before.get(b) ?? none) - prior > 0;
  }
}
