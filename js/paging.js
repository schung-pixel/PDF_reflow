// EPUB 쪽 넘김의 손짓(누르기, 밀기, 휠, 자판). 글을 단으로 나눠 옆으로 옮기는 일은 js/pager.js가 한다.
// PDF는 원본과 리플로우 모두 스크롤만 한다.
import { $, onPage } from './ui.js';
import { openViewer } from './render.js';

const EDGE = 24; // 화면 좌우 끝은 휴대폰의 뒤로 가기 몸짓에 맡긴다.
let on = false, pages = () => null, turned = () => {}, light = null; // { enabled(), range(), set(value, done) }

const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.05;
export const paged = () => on;
export const turnable = () => on && !zoomed();

// EPUB에서 한 쪽에 맞게 줄인 표를 누르면 크게 본다.
function enlarge(e) {
  const box = e.target.closest('.shrunk');
  if (!box || e.turns || !window.getSelection().isCollapsed || e.target.closest('button, [data-go]')) return;
  e.preventDefault();
  const table = box.querySelector('table').cloneNode(true);
  table.style.zoom = '';
  openViewer(table, true);
}

export function turn(direction) {
  if (!on || zoomed()) return false;
  pages()?.turn(direction, turned);
  return true;
}

// 찾아간 자리가 있는 쪽을 편다.
export function reveal(y, range) {
  if (on && range) pages()?.reveal(range);
}

export function set(next) {
  on = next;
  $('content').classList.toggle('paged', on);
  $('content').classList.toggle('zoomed', on && zoomed()); // 다른 화면에서 확대한 채 넘어왔으면 되돌릴 수 있게 둔다.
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
    if (!e.isPrimary) return end(); // 두 손가락은 글자 크기다.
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
  ({ pages, turned, light } = actions);
  slideLight();
  // 확대한 동안에는 손가락으로 움직일 수 있게 하고 넘기지 않는다.
  window.visualViewport?.addEventListener('resize', () => { if (on) $('content').classList.toggle('zoomed', zoomed()); });

  $('content').addEventListener('click', enlarge);
  document.addEventListener('pointerdown', (e) => {
    turnFrom = e.isPrimary && on && onPage(e.target) && e.pointerType !== 'mouse' && e.clientX > EDGE && e.clientX < window.innerWidth - EDGE && window.getSelection().isCollapsed ? e : null;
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
