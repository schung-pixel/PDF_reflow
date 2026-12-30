// 쪽 넘김. 본문은 스크롤 방식과 똑같이 두고, 한 화면씩 줄에 맞춰 옮긴 뒤 위아래 남는 곳을 가린다.
// 그래서 읽던 위치, 검색, 표시는 스크롤 방식과 같이 동작한다. 지금 보는 화면만 계산하므로 긴 문서도 늦지 않는다.
import { $, onPage } from './ui.js';
import { openViewer } from './render.js';

const BOTTOM = 24; // 화면 아래에 비워 두는 높이
const EDGE = 24; // 화면 좌우 끝은 휴대폰의 뒤로 가기 몸짓에 맡긴다.
let on = false, edge = () => 0, top = () => 0, jumped = () => {}, turned = () => {}, turning = () => {}, light = null; // { enabled(), range(), set(value, done) }
let timer = 0;

// PDF 원본은 아래를 비우지 않고 화면을 다 쓴다.
const bottom = () => window.innerHeight - ($('content').matches('.pages') ? 0 : BOTTOM + edge());
const height = () => bottom() - top();
const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.05;
export const paged = () => on;
export const turnable = () => on && !zoomed();

// 장과 원본의 쪽, 단 맞춤의 오른쪽 단은 새 화면에서 시작한다. 리플로우는 이어 붙인다.
// 첫 장의 시작은 문서의 처음이라 나눌 자리가 아니다.
// 왼쪽 단이 화면 반도 안 되면 오른쪽 단을 이어 보여 빈 화면이 생기지 않게 한다.
const breaks = () => ($('content').matches('.pages, .book')
  ? [...[...$('content').children].slice(1),
    ...[...$('content').querySelectorAll('.original[data-side=right]')].filter((b) => b.previousElementSibling?.offsetHeight > height() * 0.5),
  ].map((s) => s.getBoundingClientRect().top)
  : []);

// y 선에 걸친 것들: 글줄, 그림, 표의 줄
function crossing(y) {
  const found = [];
  const add = (r) => { if (r.top < y - 1 && r.bottom > y + 1 && r.height <= height()) found.push(r); };
  for (const section of $('content').children) {
    const s = section.getBoundingClientRect();
    if (s.bottom < y || s.top > y) continue;
    for (const node of section.querySelectorAll('img, tr, .table-box, .book-table, hr')) add(node.getBoundingClientRect());
    const range = document.createRange();
    const walk = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const box = n.parentElement.getBoundingClientRect();
      // 원본의 글층은 글자 조각의 상자를 본다. 안드로이드 글꼴은 글자 영역이 줄 간격보다 커서,
      // 글자 영역으로 보면 줄마다 겹쳐 화면 끝이 첫 줄까지 올라간다.
      if (n.parentElement.closest('.textLayer')) {
        add(box);
        continue;
      }
      if (box.bottom < y - 1 || box.top > y + 1) continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) add(r);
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
  // 제목만 남기고 넘어가지 않는다.
  for (const h of $('content').querySelectorAll('h1, h2, h3, h4, .page-mark')) {
    const r = h.getBoundingClientRect();
    if (r.top > top() + height() * 0.5 && r.top < end && end - r.bottom < 32) end = r.top;
  }
  return end;
}

const move = (dy) => {
  jumped(); // 손으로 스크롤한 것으로 보고 막대를 바꾸지 않는다.
  window.scrollBy(0, dy);
};

// 표는 옆으로도 아래로도 밀 수 없으므로 한 화면에 들어가게 줄인다. 누르면 크게 본다.
const TABLES = '.table-box, .book-table';
function shrink() {
  for (const box of $('content').querySelectorAll(TABLES)) {
    const table = box.querySelector('table');
    if (!table || table.style.zoom) continue;
    const scroll = box.querySelector('.table-scroll') ?? box;
    const fit = Math.min((height() - 48) / box.getBoundingClientRect().height, scroll.clientWidth / table.scrollWidth);
    if (fit >= 0.995) continue;
    table.style.zoom = Math.max(0.35, fit);
    box.classList.add('shrunk');
  }
}
function enlarge(e) {
  const box = e.target.closest('.shrunk');
  if (!box || e.turns || !window.getSelection().isCollapsed || e.target.closest('button, [data-go]')) return;
  e.preventDefault();
  const table = box.querySelector('table').cloneNode(true);
  table.style.zoom = '';
  openViewer(table, true);
}

function mask() {
  const root = document.documentElement;
  const end = on && !zoomed() ? pageEnd() : window.innerHeight;
  for (const [id, y, h] of [['page-top', 0, on && !zoomed() ? top() : 0], ['page-bottom', end, window.innerHeight - end]]) {
    const node = $(id);
    node.hidden = !on || h <= 0;
    node.style.top = `${y}px`;
    node.style.height = `${Math.max(0, h)}px`;
    // 종이 질감은 바탕(문서의 처음부터 깔린다)과 이어지게 놓는다.
    node.style.backgroundPosition = `0 ${((-window.scrollY - y) % 256).toFixed(1)}px`;
  }
  root.style.setProperty('--page', `${height()}px`);
}

// 옮겨 간 뒤: 첫 줄이 잘렸으면 다 보이게 하고 가릴 곳을 정한다.
function settle() {
  if (!on || $('content').hidden) return mask();
  shrink();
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

// 찾아간 자리(y)가 다음 화면에 가려지면 그 화면이 시작하는 곳부터 보인다.
export function reveal(y) {
  if (!on) return;
  const start = Math.max(0, ...breaks().filter((b) => b > top() + 8 && b <= y));
  if (start) move(start - top());
}

// 글자 크기나 여백이 바뀌면 표를 다시 맞춘다.
export function remeasure() {
  if (!on) return;
  for (const table of $('content').querySelectorAll('.shrunk table')) table.style.zoom = '';
  for (const box of $('content').querySelectorAll('.shrunk')) box.classList.remove('shrunk');
  shrink();
}

export function set(next) {
  on = next;
  $('content').classList.toggle('paged', on);
  if (!on) {
    for (const table of $('content').querySelectorAll('.shrunk table')) table.style.zoom = '';
    for (const box of $('content').querySelectorAll('.shrunk')) box.classList.remove('shrunk');
  }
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
  ({ top, edge, jumped, turned, turning, light } = actions);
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
