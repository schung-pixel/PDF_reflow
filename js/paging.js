// 쪽 넘김의 손짓(누르기, 밀기, 휠, 자판)과 PDF 원본의 쪽 넘김.
// 원본은 스크롤 방식과 똑같이 두고, 한 화면씩 줄에 맞춰 옮긴 뒤 위아래 남는 곳을 가린다.
// EPUB은 책의 글을 화면 크기의 단으로 나눠 옆으로 옮긴다(js/pager.js). PDF 리플로우는 스크롤만 한다.
import { $, onPage } from './ui.js';
import { openViewer } from './render.js';

const EDGE = 24; // 화면 좌우 끝은 휴대폰의 뒤로 가기 몸짓에 맡긴다.
// window.innerHeight는 정수라 화면이 1px쯤 더 길 수 있다. 아래 가림막은 화면 밖까지 내린다.
const SPILL = 16;
let on = false, pages = () => null, top = () => 0, jumped = () => {}, turned = () => {}, turning = () => {}, light = null; // { enabled(), range(), set(value, done) }
let timer = 0;

const original = () => $('content').matches('.pages');
const bottom = () => window.innerHeight;
const height = () => bottom() - top();
const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.05;
export const paged = () => on;
export const turnable = () => on && !zoomed();

// 원본의 쪽과 단 맞춤의 오른쪽 단은 새 화면에서 시작한다.
// 왼쪽 단이 화면 반도 안 되면 오른쪽 단을 이어 보여 빈 화면이 생기지 않게 한다.
const breaks = () => [...[...$('content').children].slice(1),
  ...[...$('content').querySelectorAll('.original[data-side=right]')].filter((b) => b.previousElementSibling?.offsetHeight > height() * 0.5),
].map((s) => s.getBoundingClientRect().top);

// y 선에 걸친 글줄. 글자층의 글자 조각 상자를 본다. 안드로이드 글꼴은 글자 영역이 줄 간격보다 커서,
// 글자 영역으로 보면 줄마다 겹쳐 화면 끝이 첫 줄까지 올라간다.
function crossing(y) {
  const found = [];
  for (const section of $('content').children) {
    const s = section.getBoundingClientRect();
    if (s.bottom < y || s.top > y) continue;
    for (const span of section.querySelectorAll('.textLayer span')) {
      const r = span.getBoundingClientRect();
      if (r.top < y - 1 && r.bottom > y + 1 && r.height <= height()) found.push(r);
    }
  }
  return found;
}

// 지금 화면이 어디에서 끝나는지
function pageEnd() {
  let end = bottom();
  for (const y of breaks()) if (y > top() + 8 && y < end) end = y;
  for (let i = 0; i < 12; i++) {
    const cut = crossing(end).map((r) => r.top).filter((y) => y > top() + 1);
    if (!cut.length) break;
    end = Math.min(...cut);
  }
  return end;
}

const move = (dy) => {
  jumped(); // 손으로 스크롤한 것으로 보고 막대를 바꾸지 않는다.
  window.scrollBy(0, dy);
};

// EPUB에서 한 쪽에 맞게 줄인 표를 누르면 크게 본다.
function enlarge(e) {
  const box = e.target.closest('.shrunk');
  if (!box || e.turns || !window.getSelection().isCollapsed || e.target.closest('button, [data-go]')) return;
  e.preventDefault();
  const table = box.querySelector('table').cloneNode(true);
  table.style.zoom = '';
  openViewer(table, true);
}

function mask() {
  const cover = on && original() && !zoomed();
  const end = cover ? pageEnd() : window.innerHeight;
  for (const [id, y, h] of [['page-top', 0, cover ? top() : 0], ['page-bottom', end, cover ? window.innerHeight - end + SPILL : 0]]) {
    const node = $(id);
    node.hidden = h <= 0;
    node.style.top = `${y}px`;
    node.style.height = `${Math.max(0, h)}px`;
  }
  // 원본의 '쪽 맞춤'이 한 화면 높이를 쓴다. EPUB의 높이는 js/pager.js가 정한다.
  if (original()) document.documentElement.style.setProperty('--page', `${height()}px`);
}

// 옮겨 간 뒤: 첫 줄이 잘렸으면 다 보이게 하고 가릴 곳을 정한다.
function settle() {
  if (!on || !original() || $('content').hidden) return mask();
  if (!zoomed()) {
    const cut = crossing(top()).map((r) => r.top);
    if (cut.length && window.scrollY > 0) move(Math.min(...cut) - top());
  }
  mask();
}
export function refresh(wait = 60) {
  clearTimeout(timer);
  timer = setTimeout(settle, wait);
}

export function turn(direction) {
  if (!on || zoomed()) return false;
  if (!original()) {
    pages()?.turn(direction, turned);
    return true;
  }
  if (direction > 0) {
    const end = pageEnd();
    const last = $('content').lastElementChild?.getBoundingClientRect().bottom ?? 0;
    if (last <= end + 8) return true; // 마지막 화면
    const whole = end - top() < 8;
    turning(); // 여기부터 새 화면이 시작하는 높이가 달라질 수 있다.
    move(whole ? height() : end - top());
  } else {
    if (window.scrollY <= 0) return true;
    const from = top(); // 지금 화면의 첫 줄이 앞 화면의 끝이 된다.
    turning();
    let to = from - height();
    for (const y of breaks()) if (y < from - 8 && y > to) to = y;
    move(to - top());
    const cut = crossing(top()).map((r) => r.bottom);
    if (cut.length && window.scrollY > 0) move(Math.max(...cut) - top());
  }
  mask();
  turned();
  return true;
}

// 찾아간 자리가 다음 화면에 가려지면 그 화면이 시작하는 곳부터 보인다. EPUB은 그 자리가 있는 쪽을 편다.
export function reveal(y, range) {
  if (!on) return;
  if (!original()) return void (range && pages()?.reveal(range));
  const start = Math.max(0, ...breaks().filter((b) => b > top() + 8 && b <= y));
  if (start) move(start - top());
}

export function set(next) {
  on = next;
  $('content').classList.toggle('paged', on);
  refresh(0);
}

// 화면 가운데를 위아래로 밀면 밝기가 바뀐다. 쪽 넘김에서는 손가락 스크롤이 없어 비어 있는 몸짓이다.
// 좌우는 넘기는 자리라 밝기를 바꾸지 않는다. 누르기와 옆으로 밀기는 넘김에, 길게 누르기는 글자 선택에 남긴다.
const SLOP = 16, HOLD = 450;
let turnFrom = null; // 옆으로 밀어 넘기기의 시작점
function slideLight() {
  let from = null; // { id, x, y, time, value, min, max, active, last }
  const show = () => {
    const bar = $('light-bar');
    bar.hidden = false;
    bar.querySelector('output').textContent = from.last;
    bar.querySelector('i').style.height = `${((from.last - from.min) / (from.max - from.min)) * 100}%`;
  };
  const end = () => {
    if (from?.active) {
      // 그사이 문서를 나갔으면 서재를 어둡게 하지 않는다. 값이 그대로면 폰 설정을 따르던 것을 바꾸지 않는다.
      if (on && from.last !== from.value) light.set(from.last, true);
      // 밀고 난 손을 떼는 것이 누르기로 읽히지 않게 한다.
      const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 100);
    }
    from = null;
    $('light-bar').hidden = true;
  };
  document.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return end(); // 두 손가락은 확대다.
    end();
    if (!on || !light.enabled() || zoomed() || e.pointerType === 'mouse' || !onPage(e.target)) return;
    if (e.clientX < window.innerWidth * 0.3 || e.clientX > window.innerWidth * 0.7 || !window.getSelection().isCollapsed) return;
    from = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp, active: false };
  });
  document.addEventListener('pointermove', (e) => {
    if (!from || e.pointerId !== from.id) return;
    if (!on) return end();
    const dx = e.clientX - from.x, dy = e.clientY - from.y;
    if (!from.active) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) return;
      if (Math.abs(dy) <= Math.abs(dx) * 1.5 || e.timeStamp - from.time > HOLD || !window.getSelection().isCollapsed) return void (from = null);
      const range = light.range();
      Object.assign(from, { active: true, y: e.clientY, last: range.value }, range);
      turnFrom = null; // 밝기를 바꾼 손짓으로는 쪽을 넘기지 않는다.
      return show();
    }
    // 화면 높이의 6할을 밀면 처음부터 끝까지 바뀐다.
    const value = Math.round(from.value - ((e.clientY - from.y) / (window.innerHeight * 0.6)) * (from.max - from.min));
    const next = Math.min(from.max, Math.max(from.min, value));
    if (next !== from.last) from.last = light.set(next) ?? next;
    show();
  });
  document.addEventListener('pointerup', (e) => { if (e.pointerId === from?.id) end(); });
  document.addEventListener('pointercancel', (e) => { if (e.pointerId === from?.id) end(); });
}

export function init(actions) {
  ({ top, pages, jumped, turned, turning, light } = actions);
  slideLight();
  window.addEventListener('scroll', () => { if (on) refresh(120); }, { passive: true });
  window.addEventListener('resize', () => { if (on) refresh(); });
  window.visualViewport?.addEventListener('resize', () => {
    if (!on) return;
    // 확대한 동안에는 손가락으로 움직일 수 있게 하고 넘기지 않는다.
    $('content').classList.toggle('zoomed', zoomed());
    refresh();
  });
  // 늦게 채워지는 쪽과 그림에 맞춰 다시 잰다.
  new MutationObserver(() => { if (on) refresh(); }).observe($('content'), { childList: true, subtree: true });
  $('content').addEventListener('load', () => { if (on) refresh(); }, true);

  $('content').addEventListener('click', enlarge);
  document.addEventListener('pointerdown', (e) => {
    turnFrom = on && onPage(e.target) && e.pointerType !== 'mouse' && e.clientX > EDGE && e.clientX < window.innerWidth - EDGE && window.getSelection().isCollapsed ? e : null;
  });
  document.addEventListener('pointerup', (e) => {
    const start = turnFrom;
    turnFrom = null;
    if (!start || !window.getSelection().isCollapsed) return;
    const dx = e.clientX - start.clientX, dy = e.clientY - start.clientY;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) turn(dx < 0 ? 1 : -1);
  });
  let wheeled = 0;
  window.addEventListener('wheel', (e) => {
    if (!on || e.ctrlKey || $('content').hidden || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    if (performance.now() - wheeled < 300 || Math.abs(e.deltaY) + Math.abs(e.deltaX) < 8) return;
    wheeled = performance.now();
    turn(e.deltaY + e.deltaX > 0 ? 1 : -1);
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    if (!on || $('content').hidden || document.querySelector('dialog[open]') || e.target.closest('input, textarea, button')) return;
    const d = { ArrowRight: 1, PageDown: 1, ' ': 1, ArrowDown: 1, ArrowLeft: -1, PageUp: -1, ArrowUp: -1 }[e.key];
    if (d && turn(d)) e.preventDefault();
  });
}
