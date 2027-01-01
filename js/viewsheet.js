// 보기 설정 시트(리플로우, EPUB)와 그 설정을 화면에 반영하는 일.
import { $, el, sheet, setSwitch, isOn, toast, onPage } from './ui.js';
import { app, setApp, view, setView, paintTheme, ENGLISH_FONTS } from './settings.js';
import { android } from './native.js';

const LIMITS = { size: [14, 24, 1], line: [1.4, 2.2, 0.05], para: [0, 32, 2], side: [8, 48, 4], edge: [0, 64, 4] };
const FIGURES = { small: 0.7, normal: 1, large: 1.4 };
const REBUILD = new Set(['tables', 'hideMargins', 'flip']); // 본문을 새로 만들어야 하는 것
const PAINT = new Set(['theme', 'paper', 'brightness']); // 색만 바뀌어 위치가 그대로인 것

let ctx; // { open(), reading(), relayout(), rebuild(), turnKey(direction) }
const root = document.documentElement;
export const current = () => view;
// 연 문서가 영어만 있는 문서면 골라 둔 영문 전용 글꼴을 쓴다.
const english = () => !!ctx.open()?.english;
const fontNow = () => (english() && view.fontEn) || view.font;

// 지금 화면의 색과 읽는 본문의 모양을 맞춘다. PDF 원본과 서재는 앱 테마를 따른다.
export function apply() {
  const v = current();
  const body = ctx.reading() && !$('content').classList.contains('pages');
  paintTheme(body ? v : null);
  for (const [name, value] of [['--size', `${v.size}px`], ['--line-height', v.line], ['--para', `${v.para}px`], ['--side', `${v.side}px`], ['--vpad', `${v.edge}px`], ['--figure', FIGURES[v.figures]]]) {
    root.style.setProperty(name, value);
  }
  Object.assign(root.dataset, { align: v.align, font: fontNow(), weight: v.weight });
  if (android) light();
  else dim(body ? v.brightness : 100);
  // 양쪽 정렬에서는 긴 영어 단어를 하이픈으로 나눈다. 브라우저의 영어 사전은 lang=en일 때만 쓰인다.
  for (const node of [$('content'), $('zoom')]) node.lang = v.align === 'justify' ? 'en' : 'ko';
  paint(v);
}
// 화면 밝기: 브라우저에서는 본문 위에 어두운 막을 씌운다.
const dim = (brightness) => { $('dim').style.opacity = String((100 - brightness) / 100); };

// 안드로이드 앱에서는 앱 화면의 밝기를 바꾼다. 읽는 동안에만 바꾸고, 서재와 다른 앱은 폰 설정 그대로다.
// 눈에 보이는 밝기가 고르게 변하도록 %와 실제 값 사이에 2.2제곱을 둔다.
const GAMMA = 2.2;
const level = () => app.screen ?? Math.max(1, Math.round(android.systemBrightness() ** (1 / GAMMA) * 100));
function light() {
  const reading = ctx.reading();
  android.brightness(reading && app.screen != null ? Math.max(0.004, (app.screen / 100) ** GAMMA) : -1); // 0은 화면을 아예 끄는 기기가 있다.
  android.volumeKeys(reading && app.volumeKeys !== 'off');
}
function setLight(percent) {
  setApp({ screen: percent });
  light();
  paintControls();
}
// 화면을 밀어 바꾸는 밝기. 보기 설정의 막대와 같은 값이다.
export const lightRange = () => (android ? { value: level(), min: 1, max: 100 } : { value: view.brightness, min: 30, max: 100 });
export function lightTo(value, done) {
  if (android) return setLight(value);
  value = Math.round(value / 5) * 5; // 막대의 칸에 맞춘다.
  dim(value);
  if (done) setView({ brightness: value });
  return value;
}
// 설정 창을 위아래로 넘기다 밝기 막대를 건드려도 바뀌지 않게 한다. 동그란 손잡이를 잡고
// 가로로 분명히 민 만큼만 지금 값에서 더하고 뺀다. 키보드와 화면 읽기는 막대가 그대로 받는다.
function slideOnly(bar) {
  const area = bar.parentElement;
  let from = null;
  const end = (e) => {
    if (e.pointerId !== from?.id) return;
    if (from.moving) bar.dispatchEvent(new Event('change'));
    from = null;
  };
  area.addEventListener('pointerdown', (e) => {
    if (bar.disabled || !e.isPrimary || e.button !== 0) return; // 둘째 손가락은 밀던 것을 끊지 않는다.
    const box = area.getBoundingClientRect(), at = (bar.value - bar.min) / (bar.max - bar.min);
    if (Math.abs(e.clientX - box.left - 8 - at * (box.width - 16)) > 22) return; // 16px 손잡이 둘레 44px만 잡힌다.
    from = { id: e.pointerId, x: e.clientX, y: e.clientY, moving: false };
    area.setPointerCapture(e.pointerId); // 자리 밖에서 손을 떼어도 놓친 채 남지 않는다.
  });
  area.addEventListener('pointermove', (e) => {
    if (e.pointerId !== from?.id) return;
    if (!from.moving) {
      const dx = Math.abs(e.clientX - from.x), dy = Math.abs(e.clientY - from.y);
      if (dy > 10 && dy >= dx) from = null; // 위아래로 넘기는 손짓
      else if (dx > 12 && dx > dy * 1.5) {
        Object.assign(from, { moving: true, x: e.clientX, value: Number(bar.value) });
      }
      return;
    }
    const before = bar.value;
    bar.value = from.value + ((e.clientX - from.x) / area.clientWidth) * (bar.max - bar.min); // 칸과 끝값에는 막대가 맞춘다.
    if (bar.value !== before) bar.dispatchEvent(new Event('input'));
  });
  area.addEventListener('pointerup', end);
  area.addEventListener('pointercancel', end);
}
// 막대와 [폰 설정|수동] 표시를 지금 밝기에 맞춘다. 폰 설정을 따를 때는 막대가 흐리고 움직이지 않는다.
// '수동'을 누르거나, 화면을 밀거나 볼륨키로 밝기를 바꾸면 수동이 된다. 원본 화면의 '화면 맞춤' 시트에도 같은 것이 있다.
const bars = () => [$('brightness'), document.querySelector('#fit .screen-bar')];
function paintLight() {
  const value = android ? level() : view.brightness;
  for (const bar of android ? bars() : [$('brightness')]) {
    bar.value = value;
    bar.style.setProperty('--fill', `${((value - bar.min) / (bar.max - bar.min)) * 100}%`);
  }
  if (!android) return;
  press('.screen-seg', app.screen == null ? 'phone' : 'own');
  for (const bar of bars()) {
    bar.disabled = app.screen == null;
    bar.parentElement.toggleAttribute('data-phone', bar.disabled);
  }
}
const press = (selector, value) => {
  for (const b of document.querySelectorAll(`${selector} button`)) b.setAttribute('aria-pressed', String(b.dataset.value === value));
};
// 두 시트(보기 설정, 원본의 화면 맞춤)에 함께 있는 조절 단추를 지금 값에 맞춘다.
export function paintControls() {
  paintLight();
  press('.tap-seg', app.tap);
  press('.volume-seg', app.volumeKeys);
  for (const b of document.querySelectorAll('.swipe-light')) setSwitch(b, app.swipeLight);
  // 화면 터치, 상하 여백, 밀어서 밝기는 EPUB 쪽 넘김에서만 쓴다. PDF는 스크롤만 한다.
  const book = !!ctx.open()?.book, paged = book && view.flip === 'page', sheet = $('settings');
  sheet.querySelector('.tap-row').hidden = !paged;
  sheet.querySelector('.edge-row').hidden = !paged;
  sheet.querySelector('.swipe-row').hidden = !paged;
  // 리플로우의 조작에는 이 선 위에 올 줄이 없다.
  sheet.querySelector('.hand-rule').hidden = !book || (!paged && !android);
  $('fit').querySelector('.hand-rule').hidden = !android;
}

// 시트의 조절 단추를 지금 값에 맞춘다.
function paint(v) {
  for (const group of document.querySelectorAll('#settings [data-key]')) {
    const value = group.dataset.key === 'font' ? fontNow() : v[group.dataset.key];
    for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === value));
  }
  for (const stepper of document.querySelectorAll('#settings [data-step]')) {
    const key = stepper.dataset.step, [min, max] = LIMITS[key];
    const [less, out, more] = stepper.children;
    out.textContent = v[key];
    less.disabled = v[key] <= min;
    more.disabled = v[key] >= max;
  }
  $('settings').querySelector('.papers').hidden = v.theme !== 'paper';
  setSwitch($('justify'), v.align === 'justify');
  setSwitch($('hide-margins'), v.hideMargins);
  paintControls();
  for (const node of $('settings').querySelectorAll('.english-only')) node.hidden = !english();
  const font = document.querySelector(`#settings [data-key=font] [data-value="${fontNow()}"]`);
  $('font-name').textContent = font?.textContent ?? '';
}

// 여백을 조절하는 동안에는 시트를 작게 줄이고 막대를 치운 뒤, 비워 두는 자리를 칠해 보인다.
const MARGINS = new Set(['side', 'edge']);
function paintGuide() {
  const guide = $('margin-guide');
  if (guide.hidden) return;
  const node = $('content'), box = node.getBoundingClientRect(), pad = getComputedStyle(node);
  const paged = node.classList.contains('columns');
  const left = box.left + parseFloat(pad.paddingLeft), right = box.right - parseFloat(pad.paddingRight);
  // 스크롤 보기에는 위아래 여백이 없다. 테두리 선은 화면 밖으로 보낸다.
  const top = paged ? box.top + parseFloat(pad.paddingTop) : -2;
  const bottom = paged ? box.bottom - parseFloat(pad.paddingBottom) : innerHeight + 2;
  Object.assign(guide.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
}
// 작은 판에서는 바깥 누르기와 끌어 내리기로 닫지 않는다(sheet()의 busy). 같은 자리를 한 번 더 눌러도 닫히면 안 된다.
let kept = [0, 0]; // 작은 판에 다녀와도 보던 자리를 지킨다.
function margins(on) {
  const dialog = $('settings'), list = dialog.querySelector('[data-panel=main]');
  if (on && !dialog.classList.contains('margins')) kept = [list.scrollTop, dialog.scrollTop];
  dialog.classList.toggle('margins', on);
  if (!on) {
    [list.scrollTop, dialog.scrollTop] = kept;
    return endGuide();
  }
  dialog.dataset.busy = '';
  root.classList.add('margin-edit');
  $('margin-guide').hidden = false;
  paintGuide();
}
function endGuide() {
  delete $('settings').dataset.busy;
  root.classList.remove('margin-edit');
  $('margin-guide').hidden = true;
}

async function change(key, value) {
  const open = ctx.open();
  if (!open) return;
  const pos = open.reader?.anchor();
  if (key !== 'font') setView({ [key]: value });
  else if (ENGLISH_FONTS[value]) setView({ fontEn: value });
  // 영어 문서에서 다른 글꼴을 고르면 영문 전용 글꼴은 그만 쓴다.
  else setView(english() ? { font: value, fontEn: '' } : { font: value });
  apply();
  paintGuide();
  if (PAINT.has(key) || !pos) return;
  if (REBUILD.has(key)) await ctx.rebuild(pos);
  else await ctx.relayout(pos);
}

const panel = (name) => {
  for (const p of $('settings').querySelectorAll('[data-panel]')) {
    p.hidden = p.dataset.panel !== name;
    p.scrollTop = 0;
  }
  $('settings').scrollTop = 0; // 가로 화면에서는 창 전체가 스크롤된다.
};

// 리플로우와 EPUB 본문을 두 손가락으로 벌리거나 오므리면 화면 대신 글자 크기가 바뀐다. 보기 설정의 '글자 크기'와 같은 값이다.
function pinchSize() {
  let from = null; // { distance, size, pos, on }
  let queue = Promise.resolve(); // 다시 흘리기는 한 번에 하나씩
  const spread = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  // 이미 확대한 화면(원본에서 키운 채 넘어온 경우)에서는 두 손가락으로 되돌릴 수 있게 둔다(css).
  const zoom = () => root.classList.toggle('zoomed', (window.visualViewport?.scale ?? 1) > 1.05);
  window.visualViewport?.addEventListener('resize', zoom);
  const reflowed = () => ctx.reading() && !$('content').classList.contains('pages') && !root.classList.contains('zoomed') && !document.querySelector('dialog[open]');
  document.addEventListener('touchstart', (e) => {
    const both = e.touches.length === 2 && [...e.touches].every((t) => onPage(t.target)) && reflowed();
    from = both ? { distance: spread(e.touches) || 1, size: current().size } : null;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!from || e.touches.length !== 2) return;
    const now = spread(e.touches);
    if (!from.on && Math.abs(now - from.distance) < 24) return; // 두 손가락을 댄 채 넘기는 것은 글자를 바꾸지 않는다.
    from.on = true;
    const [min, max] = LIMITS.size;
    const size = Math.min(max, Math.max(min, Math.round((from.size * now) / from.distance)));
    toast(`글자 크기 ${size}`, 1200);
    if (size === current().size) return;
    from.pos ??= ctx.open()?.reader?.anchor(); // 손짓을 시작할 때 보던 곳을 끝까지 지킨다.
    const pos = from.pos;
    setView({ size });
    apply();
    if (pos) queue = queue.then(() => ctx.relayout(pos)).catch(console.error);
  }, { passive: true });
  for (const type of ['touchend', 'touchcancel']) document.addEventListener(type, () => { from = null; });
}

export function show() {
  // 표, 그림 크기, 머리말 숨김은 PDF를 다시 배열할 때만 있는 설정이고, 넘김 방식은 EPUB에만 있다.
  for (const row of $('settings').querySelectorAll('.reflow-only')) row.hidden = !!ctx.open()?.book;
  for (const row of $('settings').querySelectorAll('.book-only')) row.hidden = !ctx.open()?.book;
  margins(false); // 줄 가운데 넘김 방식에 따라 보이는 것은 paintControls가 정한다.
  panel('main');
  paint(current());
  $('settings').showModal();
}

export function init(actions) {
  ctx = actions;
  // 종이 사진은 사진의 한 점을 화면의 한 점에 그린다. 화면 배율은 창 크기가 바뀔 때 다시 읽는다.
  const ratio = () => root.style.setProperty('--dpr', window.devicePixelRatio);
  ratio();
  window.addEventListener('resize', ratio);
  sheet($('settings'));
  pinchSize();
  for (const b of $('settings').querySelectorAll('[data-open]')) b.addEventListener('click', () => panel(b.dataset.open));
  for (const group of $('settings').querySelectorAll('[data-key]')) {
    group.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-value]');
      if (!b) return;
      // 넘김 방식을 바꾸면 위의 줄이 늘거나 줄어든다. 누른 단추는 제자리에 둔다.
      const y = () => b.getBoundingClientRect().top, from = y();
      change(group.dataset.key, b.dataset.value);
      for (const box of [$('settings').querySelector('[data-panel=main]'), $('settings')]) box.scrollTop += y() - from;
      // 종이를 고르면 아래에 생긴 견본 줄까지 보이게 한다.
      if (b.dataset.value === 'paper') $('settings').querySelector('.papers').scrollIntoView({ block: 'nearest' });
    });
  }
  for (const stepper of $('settings').querySelectorAll('[data-step]')) {
    const key = stepper.dataset.step, [min, max, step] = LIMITS[key];
    const [less, , more] = stepper.children;
    const move = (d) => {
      // PDF 원본 화면은 이 여백을 쓰지 않는다.
      if (MARGINS.has(key) && !$('content').classList.contains('pages')) margins(true);
      change(key, Math.round(Math.min(max, Math.max(min, current()[key] + d * step)) * 100) / 100);
    };
    less.addEventListener('click', () => move(-1));
    more.addEventListener('click', () => move(1));
  }
  const dialog = $('settings');
  $('margin-done').firstElementChild.addEventListener('click', () => margins(false));
  // 닫히는 동안 판이 큰 창으로 바뀌어 보이지 않게, 모양은 다음에 열 때 되돌린다.
  dialog.addEventListener('close', endGuide);
  addEventListener('resize', paintGuide);
  $('justify').addEventListener('click', () => change('align', isOn($('justify')) ? 'left' : 'justify'));
  $('hide-margins').addEventListener('click', () => change('hideMargins', !isOn($('hide-margins'))));
  $('brightness').addEventListener('input', () => {
    if (android) return;
    const value = Number($('brightness').value);
    dim(value);
    $('brightness').style.setProperty('--fill', `${((value - 30) / 70) * 100}%`);
  });
  $('brightness').addEventListener('change', () => { if (!android) change('brightness', Number($('brightness').value)); });
  const pick = (selector, apply) => {
    for (const group of document.querySelectorAll(selector)) group.addEventListener('click', (e) => {
      const value = e.target.closest('button[data-value]')?.dataset.value;
      if (value) apply(value);
    });
  };
  pick('.tap-seg', (tap) => { setApp({ tap }); paintControls(); });
  pick('.volume-seg', (volumeKeys) => {
    setApp({ volumeKeys });
    if (android) light();
    paintControls();
  });
  for (const b of document.querySelectorAll('.swipe-light')) b.addEventListener('click', () => {
    setApp({ swipeLight: !isOn(b) });
    paintControls();
  });
  for (const bar of bars()) slideOnly(bar);
  if (!android) return;
  Object.assign($('brightness'), { min: 1, max: 100, step: 1 });
  for (const row of document.querySelectorAll('.screen-row, .volume-row')) row.hidden = false;
  for (const bar of bars()) bar.addEventListener('input', () => setLight(Number(bar.value)));
  for (const seg of document.querySelectorAll('.screen-seg')) seg.hidden = false;
  pick('.screen-seg', (source) => setLight(source === 'own' ? level() : null));
  let turnedAt = 0;
  // 볼륨키(앱이 부른다). dir은 1이 위, -1이 아래. 밝기는 위가 밝게, 넘김은 위가 이전 쪽이다.
  window.pdfVolume = (dir) => {
    if (app.volumeKeys === 'page') {
      if (performance.now() - turnedAt < 300) return; // 누르고 있으면 되풀이해 들어온다.
      turnedAt = performance.now();
      return ctx.turnKey(-dir);
    }
    const value = Math.min(100, Math.max(1, level() + dir * 5));
    setLight(value);
    toast(`화면 밝기 ${value}%`, 1200);
  };
}
