// 읽는 화면의 막대: 위(뒤로, 제목)와 아래(막대, 진행 슬라이더, 이전 위치로). 읽는 동안에는 숨긴다.
import { $, el, dock, onPage } from './ui.js';

let act = {}; // app.js가 주는 동작
const state = { mode: 'pdf', face: 'base', bookmarked: false, ready: false, info: null };
let drawn = '';

const root = document.documentElement;
export const barsShown = () => !root.classList.contains('bars-off');
export const setBars = (on) => root.classList.toggle('bars-off', !on);

// ── 아래 막대의 모양 ──
function faces() {
  const { mode, face, bookmarked, ready, info } = state;
  const item = (icon, label, key, more) => ({ icon, label, run: () => act[key](), ...more });
  if (face === 'select') {
    return {
      items: [
        ...(act.canMark() ? [item('highlighter', '형광펜', 'highlight'), item('memo', '메모', 'memo')] : []),
        item('copy', '복사', 'copy'), item('search', '고른 글 검색', 'searchSelection'),
      ],
      round: item('x', '선택 취소', 'unselect'),
    };
  }
  if (face === 'place') return { info: el('span', 'info', '메모할 곳을 누르세요'), round: item('x', '메모 그만두기', 'stopPlacing') };
  if (face === 'results') {
    const text = el('span', 'info');
    text.append(el('b', null, info.query), el('small', null, `${info.count}건 중 ${info.index + 1}번째`));
    return { info: text, items: [item('up', '이전 결과', 'previous'), item('down', '다음 결과', 'next')], round: item('x', '검색 닫기', 'endSearch') };
  }
  const round = mode === 'epub'
    ? item(bookmarked ? 'bookmark-on' : 'bookmark', bookmarked ? '책갈피 해제' : '책갈피 추가', 'bookmark', { pressed: bookmarked })
    : item(mode === 'pdf' ? 'reflow' : 'page', mode === 'pdf' ? '리플로우로 전환' : '원본으로 전환', 'toggle');
  return {
    items: [item('toc', '목차', 'toc'), item('search', '검색', 'search'),
      mode === 'pdf' ? item('fit', '화면 맞춤', 'fit') : item('aa', '보기 설정', 'view'),
      item('more', '더보기', 'more')],
    round,
    ready,
  };
}

// 같은 모양이면 다시 만들지 않는다. 스크롤할 때마다 버튼이 바뀌면 길게 누르기가 끊긴다.
function draw() {
  if (!state.on) return;
  const key = JSON.stringify([state.mode, state.face, state.bookmarked, state.ready, state.info]);
  if (key === drawn) return;
  drawn = key;
  const face = faces();
  dock(face);
  $('seek').hidden = state.face === 'results' || state.face === 'select';
  if (face.ready === false && state.mode !== 'epub') $('dock').querySelector('.round').disabled = true;
}

export function reading(on) {
  state.on = on;
  drawn = '';
  for (const id of ['above', 'seek']) $(id).hidden = !on;
  if (on) {
    $('dock').hidden = false;
    draw();
  } else {
    state.face = 'base';
    hideReturn();
  }
  setBars(true);
}

export function set(patch) {
  Object.assign(state, patch);
  draw();
}
export const face = () => state.face;
export function setFace(next, info = null) {
  state.face = next;
  state.info = info;
  if (next !== 'base') setBars(true);
  draw();
}

// ── 진행 슬라이더 ──
let dragging = false;
export function setPosition({ value, max, min, from, to }) {
  if (dragging) return;
  const range = $('seek-range');
  Object.assign(range, { min, max });
  range.value = value;
  range.style.setProperty('--fill', `${max > min ? ((value - min) / (max - min)) * 100 : 100}%`);
  $('seek-from').textContent = from;
  $('seek-to').textContent = to;
}

// ── 이전 위치로 ──
let returnTimer = 0, goBack = null;
// keep이면 누르거나 닫을 때까지 남는다(검색).
export function offerReturn(go, keep = false, wait = 6000) {
  clearTimeout(returnTimer);
  goBack = go;
  $('return').hidden = false;
  if (!keep) returnTimer = setTimeout(hideReturn, wait);
}
// 남겨 두었던 '이전 위치로'를 잠시 뒤에 치운다.
export function expireReturn() {
  if (goBack) offerReturn(goBack);
}
export function hideReturn() {
  clearTimeout(returnTimer);
  goBack = null;
  $('return').hidden = true;
}

// ── 숨기고 보이기 ──
let touched = 0, lastY = 0, run = 0, quiet = 0;
// 옮겨 간 것은 손으로 넘긴 것이 아니므로 막대를 건드리지 않는다.
export const jumped = () => { touched = 0; quiet = performance.now() + 200; };

export function init(actions) {
  act = actions;
  const touch = () => { touched = performance.now(); };
  for (const type of ['touchmove', 'touchend', 'wheel', 'keydown']) window.addEventListener(type, touch, { passive: true });
  window.addEventListener('scroll', () => {
    const y = window.scrollY, dy = y - lastY;
    lastY = y;
    if (!state.on || state.face !== 'base' || performance.now() < quiet || performance.now() - touched > 2500) return;
    // 같은 방향으로 조금 넘게 움직였을 때만 바꾼다.
    run = Math.sign(dy) === Math.sign(run) ? run + dy : dy;
    if (y < 8 || run < -24) setBars(true);
    else if (run > 24) setBars(false);
  }, { passive: true });

  // 화면 가운데를 누르면 막대를 보이거나 숨긴다.
  let had = false;
  document.addEventListener('pointerdown', () => { had = !window.getSelection().isCollapsed; });
  // 문서에 걸어, 본문의 누르기 처리(표시 열기, 표 크게 보기)가 먼저 일어나게 한다.
  document.addEventListener('click', (e) => {
    if (!state.on || !onPage(e.target)) return;
    if (had || !window.getSelection().isCollapsed || state.face !== 'base' || e.defaultPrevented) return;
    if (e.target.closest('button, a, input, [data-go], figure') || document.querySelector('dialog[open]')) return;
    // 쪽 넘김에서는 왼쪽과 오른쪽을 눌러 넘긴다.
    const side = e.clientX < window.innerWidth * 0.3 ? -1 : e.clientX > window.innerWidth * 0.7 ? 1 : 0;
    if (side && act.turn(side)) return;
    if (e.clientX < window.innerWidth * 0.2 || e.clientX > window.innerWidth * 0.8) return;
    setBars(!barsShown());
  });

  const range = $('seek-range');
  range.addEventListener('input', () => {
    dragging = true;
    range.style.setProperty('--fill', `${((range.value - range.min) / (range.max - range.min || 1)) * 100}%`);
    $('seek-from').textContent = act.label(Number(range.value));
  });
  range.addEventListener('change', () => {
    dragging = false;
    act.seek(Number(range.value));
  });
  $('seek-from').addEventListener('click', () => act.goto());
  $('return').addEventListener('click', () => {
    const go = goBack;
    hideReturn();
    go?.();
  });
}
