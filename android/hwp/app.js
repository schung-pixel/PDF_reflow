// HWP, HWPX 파일을 PDF로 바꾼다. 문서를 가져오고 조각을 PDF로 쓰는 일은 Hwp.java가 하고, 여기는 쪽을 그린다.
// 엔진: rhwp(@rhwp/core). 그린 쪽(SVG)을 원래 크기로 펼쳐 놓으면 WebView의 인쇄 기능이 PDF로 옮긴다.
import init, { HwpDocument } from './rhwp.js';

const $ = (id) => document.getElementById(id);
const $print = $('print');
const SLOW = 90;
let engine, doc = null, sizes = [], job, seq = 0, clock, began = 0, stepText = '';

/** 같은 그림이 쪽마다 통째로 되풀이되지 않게 한 벌만 두고 주소로 가리킨다. */
const images = new Map();
function keyOf(s, from, to) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = from; i < to; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  return `${to - from}:${a >>> 0}:${b >>> 0}`;
}
function bytesOf(b64) {
  const raw = atob(b64), out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function shareImages(svg) {
  const parts = []; let at = 0;
  for (;;) {
    const p = svg.indexOf('"data:image/', at);
    if (p < 0) break;
    const end = svg.indexOf('"', p + 1), comma = svg.indexOf(';base64,', p);
    if (end < 0) break;
    if (comma < 0 || comma > end || end - p < 4096) { parts.push(svg.slice(at, end + 1)); at = end + 1; continue; }
    const key = keyOf(svg, p + 1, end);
    let url = images.get(key);
    if (!url) {
      url = URL.createObjectURL(new Blob([bytesOf(svg.slice(comma + 8, end))], { type: svg.slice(p + 6, comma) }));
      images.set(key, url);
    }
    parts.push(svg.slice(at, p + 1), url); at = end;
  }
  return at ? parts.join('') + svg.slice(at) : svg;
}

/**
 * 한컴 수식 글꼴(HyhwpEQ, HancomEQN)은 자기만의 문자 번호를 쓴다. 그 글꼴이 없으면 글자가 사라지므로 같은 뜻의 표준 문자로 바꾼다.
 * 대응표는 rhwp(MIT)의 src/renderer/equation/hancom_glyphs.rs를 따랐다(한글 뷰어의 viewer.js에서 옮김).
 */
const EQ = new Map();
{
  const put = (from, text) => [...text].forEach((ch, i) => EQ.set(String.fromCharCode(from + i), ch));
  put(0xe000, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  put(0xe034, '1234567890');
  put(0xe085, 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ');
  put(0xe09d, 'αβγδεζηθικλμνξοπρστυφχψω');
  for (let i = 0; i < 26; i++) EQ.set(String.fromCharCode(0xe0e5 + i), i === 7 ? '\u210e' : String.fromCodePoint(0x1d44e + i));
  const one = { e042: '%', e044: '(', e045: ')', e046: '\u2212', e047: '=', e048: '+', e04f: ':', e050: "'", e052: ',', e053: '.', e055: '&lt;', e056: '&gt;', e067: '∑', e068: '∏' };
  for (const k in one) EQ.set(String.fromCharCode(parseInt(k, 16)), one[k]);
}
const plainEquation = (s) => s.replace(/(<text[^>]*font-family="(?:&apos;)?(?:hyhwpeq|hancomeqn)[^>]*>)([^<]*)/gi,
  (_, tag, text) => tag + text.replace(/[\ue000-\uf8ff]/g, (ch) => EQ.get(ch) ?? ch));

/** 쪽마다 같은 id가 나오므로 쪽 번호를 붙여 서로 섞이지 않게 한다. */
function pageSvg(i) {
  const p = `p${i}-`;
  return shareImages(plainEquation(doc.renderPageSvg(i)))
    .replace(/(\sid=")([^"]+)"/g, `$1${p}$2"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${p}$1)`)
    .replace(/(href=")#([^"]+)"/g, `$1#${p}$2"`);
}

const place = (t) => (t.hasAttribute('x') ? [+t.getAttribute('x'), +t.getAttribute('y')]
  : t.getAttribute('transform')?.match(/translate\(\s*([-\d.]+)[\s,]+([-\d.]+)/)?.slice(1).map(Number));

/**
 * 엔진의 그림에는 빈칸 글자가 빠져 있다. 줄 끝 빈칸을 넣어 두면, Read가 빈칸 없이 바뀐 줄을
 * 낱말 중간에서 바뀐 것으로 알고 붙인다(한글 문서는 낱말 중간에서 줄을 바꾸는 일이 많다).
 */
function keepLineEnds(i, svg) {
  const last = new Map();
  for (const r of JSON.parse(doc.getPageTextLayout(i)).runs) {
    const key = [r.secIdx, r.paraIdx, r.parentParaIdx, r.controlIdx, r.cellIdx, r.cellParaIdx, Math.round(r.y)].join();
    if (!last.has(key) || r.x > last.get(key).x) last.set(key, r);
  }
  const glyphs = [...svg.querySelectorAll('text')].map((t) => [t, place(t)]).filter(([, p]) => p);
  for (const r of last.values()) {
    if (!/\s$/.test(r.text)) continue;
    const x = r.x + (r.charX[r.text.trimEnd().length] ?? r.w);
    let before = null, near = Infinity;
    for (const [t, [tx, ty]] of glyphs) {
      if (ty >= r.y && ty <= r.y + r.h && x - tx >= 0 && x - tx < near) { before = t; near = x - tx; }
    }
    if (!before) continue;
    const space = document.createElementNS(svg.namespaceURI, 'text');
    space.setAttribute('x', x); space.setAttribute('y', place(before)[1]);
    for (const a of ['font-family', 'font-size']) if (before.hasAttribute(a)) space.setAttribute(a, before.getAttribute(a));
    space.setAttribute('style', 'white-space:pre');
    space.textContent = ' ';
    before.after(space);
  }
}

// 화면이 가려지면 requestAnimationFrame이 멈추므로 그때는 시간으로 기다린다.
const frame = () => new Promise((r) => (document.hidden ? setTimeout(r, 100) : requestAnimationFrame(() => requestAnimationFrame(r))));

function release() {
  $print.textContent = '';
  images.forEach((u) => URL.revokeObjectURL(u)); images.clear();
  if (doc) { doc.free(); doc = null; }
  sizes = [];
}

function paint() {
  const secs = Math.round((Date.now() - began) / 1000);
  $('w-step').textContent = `${stepText}… ${secs}초${secs >= SLOW ? ' · 큰 문서는 몇 분 걸릴 수 있습니다.' : ''}`;
}
function step(text) {
  stepText = text;
  paint();
}

function busy(on) {
  $('w-bar').hidden = !on;
  $('w-retry').hidden = on;
  $('w-close').textContent = on ? '취소' : '닫기';
}

function failed(title, text, again) {
  seq++;
  clearInterval(clock);
  release();
  busy(false);
  $('w-retry').hidden = !again;
  $('w-title').textContent = title;
  $('w-step').textContent = text;
}

const wrong = (e) => {
  console.error(e);
  const locked = /비밀번호|암호|password|encrypt/i.test(String(e?.message ?? e));
  failed('바꾸지 못했습니다', locked ? '암호가 걸린 문서는 바꿀 수 없습니다.' : '파일이 깨졌거나 암호가 걸려 있을 수 있습니다. 메모리나 저장 공간이 모자라도 실패합니다.', !locked);
};

async function run() {
  const { id, name, count } = job, mine = ++seq;
  busy(true);
  $('w-title').textContent = 'PDF로 바꾸는 중';
  $('w-name').textContent = count > 1 ? `${name} (${count}개 남음)` : name;
  began = Date.now();
  step('변환기 준비 중');
  clearInterval(clock);
  clock = setInterval(paint, 1000);
  try {
    await (engine ??= init({ module_or_path: 'rhwp_bg.wasm' }).catch((e) => { engine = undefined; throw e; }));
    if (mine !== seq) return;
    release();
    step('문서를 여는 중');
    const res = await fetch(`doc/${id}`);
    if (!res.ok) throw new Error('파일을 읽지 못함');
    const bytes = new Uint8Array(await res.arrayBuffer());
    // 글자 폭을 재는 데 쓰는 가장 흔한 글꼴은 문서를 열기 전에 읽어 둔다.
    await Promise.all(['함초롬바탕', '함초롬돋움'].flatMap((f) => [400, 700].map((w) => document.fonts.load(`${w} 16px "${f}"`, '가'))));
    if (mine !== seq) return;
    doc = new HwpDocument(bytes);
    doc.setRenderCacheLimit(8);
    const n = doc.pageCount();
    for (let i = 0; i < n; i++) { const p = JSON.parse(doc.getPageInfo(i)); sizes.push([p.width, p.height]); }
    if (!n) throw new Error('빈 문서');
    step(`${n}쪽을 PDF로 옮기는 중`);
    await batch(0);
  } catch (e) {
    if (mine === seq) wrong(e);
  }
}

/** 수백 쪽을 한꺼번에 펼치면 메모리가 모자라므로 조금씩 넘기고, Hwp.java가 받은 것들을 잇는다. */
async function batch(from) {
  const mine = seq, n = sizes.length;
  if (!n) return;
  try {
    $print.textContent = '';
    // WebView는 한 번에 한 가지 용지만 정확히 지키므로 쪽 크기가 바뀌는 곳에서도 나눈다.
    const [w, h] = sizes[from]; let weight = 0, i = from;
    for (; i < n && i - from < 16 && weight < 1.2e7 && sizes[i][0] === w && sizes[i][1] === h; i++) {
      const el = document.createElement('div');
      el.className = 'sheet';
      el.style.cssText = `width:${w}px;height:${Math.floor(h) - 1}px`;
      const text = pageSvg(i); weight += text.length;
      el.innerHTML = text;
      const svg = el.firstElementChild; svg.style.height = `${h}px`; svg.style.width = `${w}px`;
      $print.append(el);
      keepLineEnds(i, svg);
      if (i % 4 === 3) { step(`${n}쪽 중 ${i + 1}쪽`); await new Promise((r) => setTimeout(r)); if (mine !== seq) return; }
    }
    $('pagesizes').textContent = `@page { size: ${w}px ${h}px; margin: 0; }`;
    $print.getBoundingClientRect();
    await document.fonts.ready;
    const seen = new Set();
    for (const im of $print.querySelectorAll('image')) {
      const u = im.href.baseVal;
      if (seen.has(u)) continue;
      seen.add(u); await im.decode?.().catch(() => {});
    }
    await frame();
    if (mine !== seq) return;
    step(i < n ? `${n}쪽 중 ${i}쪽` : '저장하는 중');
    Hwp.printReady(job.id, from, i, n, w, h);
  } catch (e) {
    if (mine === seq) wrong(e);
  }
}

// Hwp.java가 바꿀 문서를 하나씩 넘기고, 조각 하나를 쓸 때마다 다음 쪽들을 부른다.
window.convert = (next) => { job = next; run(); };
window.batch = batch;
window.broken = () => wrong(new Error('PDF를 쓰지 못함'));
window.unreadable = () => failed('파일을 가져오지 못했습니다', 'HWP, HWPX 파일인지 확인한 뒤 다시 열어 주세요.', false);

$('w-retry').addEventListener('click', run);
$('w-close').addEventListener('click', () => {
  // 바꾸는 중의 '취소'는 전부 그만두고, 실패한 뒤의 '닫기'는 그 문서만 넘어간다.
  if ($('w-bar').hidden) { Hwp.skip(); return; }
  seq++; // 하던 일이 지워진 파일을 읽다가 실패 안내를 띄우지 않게 한다.
  Hwp.cancel();
});

const back = Hwp.theme();
const [r, g, b] = [1, 3, 5].map((i) => parseInt(back.slice(i, i + 2), 16));
// Read의 테마를 바탕색으로 알아낸다(css/app.css의 --bg).
const PAPERS = { '#F3E7CF': '', '#D3CDBD': 'recycled', '#D9D9D4': 'hanji' };
const root = document.documentElement;
if (back in PAPERS) {
  root.dataset.theme = 'paper';
  if (PAPERS[back]) root.dataset.paper = PAPERS[back];
} else {
  root.dataset.theme = r * 299 + g * 587 + b * 114 < 128000 ? 'dark' : back === '#FFFFFF' ? 'white' : 'light';
}

Hwp.ready();
