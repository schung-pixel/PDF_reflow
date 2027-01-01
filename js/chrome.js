// 읽는 화면의 막대: 위(뒤로, 제목)와 아래(막대, 진행 슬라이더, 이전 위치로). 읽는 동안에는 숨긴다.
import { $, el, dock, onPage } from './ui.js';

let act = {}; // app.js가 주는 동작
// column은 단 맞춤의 켜짐 여부, turn은 방향 단추가 돌려 놓을 쪽('landscape'나 'portrait'). 쓸 수 없으면 null.
// side는 막대를 옆에 세우는 가로 화면.
const state = { mode: 'pdf', face: 'base', bookmarked: false, ready: false, info: null, side: false, column: null, turn: null, fixed: false };
let drawn = '';

const root = document.documentElement;
export const barsShown = () => !root.classList.contains('bars-off');
export const setBars = (on) => root.classList.toggle('bars-off', !on);

// ── 아래 막대의 모양 ──
function faces() {
  const { mode, face, bookmarked, ready, info } = state;
  const item = (icon, label, key, more) => ({ icon, label, run: () => act[key](), ...more });
  if (face === 'place') return { info: el('span', 'info', '메모할 곳을 누르세요'), round: item('x', '메모 그만두기', 'stopPlacing') };
  if (face === 'results') {
    const text = el('span', 'info');
    text.append(el('b', null, info.query), el('small', null, `${info.count}건 중 ${info.index + 1}번째`));
    return { info: text, items: [item('up', '이전 결과', 'previous'), item('down', '다음 결과', 'next')], round: item('x', '검색 닫기', 'endSearch') };
  }
  const round = mode === 'epub'
    ? item(bookmarked ? 'bookmark-on' : 'bookmark', bookmarked ? '책갈피 해제' : '책갈피 추가', 'bookmark', { pressed: bookmarked })
    : item(mode === 'pdf' ? 'reflow' : 'page', mode === 'pdf' ? '리플로우로 전환' : '원본으로 전환', 'toggle');
  const { column } = state, turn = turnButton();
  // 옆 막대에서는 뒤로 버튼을 맨 위에 둔다. 왼쪽 위에 따로 두면 첫 줄이 가린다.
  const back = { icon: 'back', label: '목록으로', run: () => $('back').click(), cls: 'rail-back' };
  return {
    items: [item('toc', '목차', 'toc'), item('search', '검색', 'search'),
      ...(mode === 'pdf' && column != null ? [item(column ? 'columns-on' : 'columns', '단 맞춤', 'column', { pressed: column })] : []),
      mode === 'pdf' ? item('fit', '화면 맞춤', 'fit') : item('aa', '보기 설정', 'view'),
      item('more', '더보기', 'more')],
    // 가로의 옆 막대에서는 리플로우 대신 방향 단추를 막대 바로 위에 둔다.
    lead: state.side ? [back, ...(turn ? [item(turn.icon, turn.label, 'landscape', { cls: 'turn' })] : [])] : null,
    // 화면을 돌릴 수 없는 곳에서는 세로로 갈 길이 없으므로 리플로우를 남긴다.
    round: state.side && !state.fixed ? null : round,
    ready,
  };
}

// 방향 단추(PDF 원본). 세로에서는 위 막대의 오른쪽 끝, 가로에서는 옆 막대 위에 둔다.
const turnButton = () => (state.mode === 'pdf' && state.turn ? { icon: state.turn, label: state.turn === 'portrait' ? '세로 보기' : '가로 보기' } : null);

// 옆 막대가 비좁으면(낮은 화면, 리플로우 단추까지 있을 때) 뒤로 버튼은 왼쪽 위에 그대로 둔다.
function fitRail() {
  const back = $('dock').querySelector('.rail-back');
  if (back) back.hidden = false;
  const roomy = !!back && root.classList.contains('side-dock')
    && [...$('dock').querySelectorAll('.pill button')].every((b) => b.offsetHeight >= 44);
  if (back) back.hidden = !roomy;
  root.classList.toggle('side-back', roomy);
}

// 같은 모양이면 다시 만들지 않는다. 스크롤할 때마다 버튼이 바뀌면 길게 누르기가 끊긴다.
function draw() {
  if (!state.on) return;
  const key = JSON.stringify([state.mode, state.face, state.bookmarked, state.ready, state.info, state.side, state.column, state.turn, state.fixed]);
  if (key === drawn) return;
  drawn = key;
  const face = faces();
  dock(face);
  const turn = state.side ? null : turnButton();
  $('tool-turn').hidden = !turn;
  if (turn) {
    $('tool-turn').setAttribute('aria-label', turn.label);
    $('tool-turn').querySelector('use').setAttribute('href', `#i-${turn.icon}`);
  }
  // 검색 결과나 안내의 막대는 글이 있어 가로로 눕힌 채 둔다.
  root.classList.toggle('side-dock', state.side && state.face === 'base');
  fitRail();
  $('seek').hidden = state.face === 'results';
  if (face.round && face.ready === false && state.mode !== 'epub') $('dock').lastElementChild.disabled = true;
}

export function reading(on) {
  state.on = on;
  yieldBar(false);
  drawn = '';
  for (const id of ['above', 'seek']) $(id).hidden = !on;
  if (on) {
    $('dock').hidden = false;
    draw();
  } else {
    state.face = 'base';
    root.classList.remove('side-dock', 'side-back');
    hideReturn();
  }
  // 보기를 바꿀 때는 막대를 그대로 둔다. 서재에서 문서를 열 때 숨기는 것은 app.js가 한다.
  if (!on) setBars(true);
}
// 위 막대만 잠깐 비킨다(그 밑의 글을 더 내릴 수 없을 때).
export const yieldBar = (on) => $('bar').classList.toggle('yield', on);

export function set(patch) {
  Object.assign(state, patch);
  draw();
}
export const face = () => state.face;
export function setFace(next, info = null) {
  yieldBar(false);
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
// keep이면 누르거나 닫을 때까지 남는다(검색, 글 속 링크).
export function offerReturn(go, keep = false) {
  clearTimeout(returnTimer);
  goBack = go;
  $('return').hidden = false;
  if (!keep) returnTimer = setTimeout(hideReturn, 6000);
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
    const dy = window.scrollY - lastY;
    lastY = window.scrollY;
    if (!state.on || state.face !== 'base' || performance.now() < quiet || performance.now() - touched > 2500) return;
    // 아래로 조금 넘게 내렸을 때 숨긴다. 올리거나 맨 위에 닿아도 다시 띄우지 않는다(가운데를 눌러 띄운다).
    run = Math.sign(dy) === Math.sign(run) ? run + dy : dy;
    if (run > 24) setBars(false);
  }, { passive: true });

  // 화면 가운데를 누르면 막대를 보이거나 숨긴다.
  let had = false;
  document.addEventListener('pointerdown', () => { had = !window.getSelection().isCollapsed; });
  // 쪽 넘김의 좌우는 넘기는 자리다. 거기의 그림과 줄인 표는 크게 보지 않게, 본문의 처리보다 먼저 표시해 둔다.
  const sideOf = (x) => (x < window.innerWidth * 0.3 ? -1 : x > window.innerWidth * 0.7 ? 1 : 0);
  document.addEventListener('click', (e) => {
    const picture = e.target.closest?.('figure > button, .shrunk') && !e.target.closest('.table-original, a, [data-go]');
    e.turns = Boolean(picture && e.detail && sideOf(e.clientX) && state.on && state.face === 'base' && act.turnable()); // detail 0은 자판
  }, true);
  // 문서에 걸어, 본문의 누르기 처리(표시 열기, 표 크게 보기)가 먼저 일어나게 한다.
  document.addEventListener('click', (e) => {
    if (!state.on || !onPage(e.target)) return;
    // 띠는 글을 고를 수 없는 곳이라 눌러도 선택이 안 풀린다. 옆 여백처럼 풀리게 한다.
    if (e.target.classList?.contains('page-mask')) window.getSelection().removeAllRanges();
    if (had || !window.getSelection().isCollapsed || state.face !== 'base' || e.defaultPrevented) return;
    // 누르면 하는 일이 있는 것만 뺀다. 그림까지 빼면 그림만 있는 책에서 막대를 띄울 수 없다.
    if ((!e.turns && e.target.closest('button, a, input, [data-go]')) || document.querySelector('dialog[open]')) return;
    // 쪽 넘김에서는 왼쪽과 오른쪽을 눌러 넘긴다.
    const side = sideOf(e.clientX);
    if (side && act.turn(side)) return;
    if (e.clientX < window.innerWidth * 0.2 || e.clientX > window.innerWidth * 0.8) return;
    setBars(!barsShown());
  });

  $('tool-turn').addEventListener('click', () => act.landscape());
  window.addEventListener('resize', fitRail);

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
  $('return-close').addEventListener('click', hideReturn);
  $('return-go').addEventListener('click', () => {
    const go = goBack;
    hideReturn();
    go?.();
  });
}
