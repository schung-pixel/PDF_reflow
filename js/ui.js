// 화면에서 함께 쓰는 조각: 요소 만들기, 아이콘, 길게 누르기, 아래 막대, 아래 시트, 잠깐 알림.
export const $ = (id) => document.getElementById(id);

export const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const SVG = 'http://www.w3.org/2000/svg';
// 아이콘 그림은 index.html에 있다.
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// 읽는 본문이나 그 좌우 여백(가로 화면)을 누른 것인지
export const onPage = (target) => target === document.body || target === document.documentElement || $('content').contains(target);

// 길게 누르면 fn. 그때는 뒤따라오는 누르기를 버린다. end는 손을 떼거나 벗어나면 불린다.
export function longPress(node, fn, end) {
  let timer = 0, fired = false, x = 0, y = 0;
  const stop = () => {
    clearTimeout(timer);
    if (fired) end?.();
  };
  node.addEventListener('pointerdown', (e) => {
    fired = false;
    ({ clientX: x, clientY: y } = e);
    clearTimeout(timer);
    if (e.button === 0) timer = setTimeout(() => { fired = true; fn(e); }, 500);
  });
  node.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) clearTimeout(timer); });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) node.addEventListener(type, stop);
  node.addEventListener('click', (e) => {
    if (!fired) return;
    fired = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  // 마우스 오른쪽 버튼, 키보드의 메뉴 키. 터치로 길게 눌러 생긴 것은 위에서 이미 다뤘다.
  node.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!fired) { clearTimeout(timer); fn(e); }
  });
}

// 아이콘만 있는 버튼. 이름은 화면 읽기 프로그램에 알려주고, 길게 누르면 보여준다.
export function iconButton({ icon: name, label, run, current, pressed, cls }) {
  const b = el('button', cls);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  if (current) b.setAttribute('aria-current', 'page');
  if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
  b.append(icon(name));
  let tip = null;
  longPress(b, () => {
    tip = el('span', 'tip', label);
    document.body.append(tip);
    const r = b.getBoundingClientRect(), w = tip.offsetWidth;
    tip.style.left = `${Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2))}px`;
    tip.style.top = `${r.top - tip.offsetHeight - 8}px`;
  }, () => setTimeout(() => tip?.remove(), 600));
  // 눌러도 고른 글자가 풀리지 않게 한다.
  b.addEventListener('pointerdown', (e) => e.preventDefault());
  if (run) b.addEventListener('click', run);
  return b;
}

// 아래 막대: 알약 모양 막대(items)와 떨어진 원형 버튼(round). info가 있으면 막대 앞쪽에 글을 둔다.
export function dock({ items = [], round = null, info = null } = {}) {
  const pill = el('div', 'pill');
  if (info) {
    pill.classList.add('has-info');
    pill.append(info);
  }
  pill.append(...items.map(iconButton));
  const parts = [pill];
  if (round) parts.push(iconButton({ ...round, cls: 'round' }));
  $('dock').replaceChildren(...parts);
}

// 아래 시트: 쓸어내리거나 바깥을 누르면 닫는다. 안드로이드 뒤로 가기는 native.js가 맡는다.
export function sheet(dialog) {
  // 열 때 첫 버튼에 초점 테두리가 생기지 않게 시트 자체가 초점을 받는다. autofocus 속성은 듣지 않는 브라우저가 있다.
  dialog.tabIndex = -1;
  const show = dialog.showModal.bind(dialog);
  dialog.showModal = () => {
    show();
    dialog.focus({ preventScroll: true });
  };
  const shut = () => { if (!('busy' in dialog.dataset)) dialog.close(); };
  // 길게 눌러 연 시트는 손을 뗄 때의 누르기가 바깥에 닿는다. 바깥에서 시작한 누르기만 닫는다.
  let outside = false;
  const above = (e) => e.target === dialog && e.clientY < dialog.getBoundingClientRect().top;
  dialog.addEventListener('pointerdown', (e) => { outside = above(e); });
  dialog.addEventListener('click', (e) => {
    if (outside && above(e)) shut();
    outside = false;
  });
  let from = null, pulled = 0;
  dialog.addEventListener('touchstart', (e) => {
    // 안에서 스크롤할 것이 남았거나 막대를 끌 때는 건드리지 않는다.
    let n = e.target;
    while (n !== dialog && !n.scrollTop) n = n.parentElement;
    from = n === dialog && !dialog.scrollTop && !e.target.closest('input, textarea') ? e.touches[0] : null;
    pulled = 0;
  }, { passive: true });
  dialog.addEventListener('touchmove', (e) => {
    if (!from) return;
    const dy = e.touches[0].clientY - from.clientY, dx = e.touches[0].clientX - from.clientX;
    if (!pulled && (dy < 6 || Math.abs(dx) > dy)) {
      if (dy < -6 || Math.abs(dx) > 10) from = null;
      return;
    }
    e.preventDefault();
    pulled = Math.max(0, dy);
    dialog.style.translate = `0 ${pulled}px`;
  }, { passive: false });
  const done = () => {
    from = null;
    dialog.style.translate = '';
    if (pulled > 80) shut();
    pulled = 0;
  };
  dialog.addEventListener('touchend', done);
  dialog.addEventListener('touchcancel', done);
}

// 켜고 끄는 스위치
export const setSwitch = (button, on) => button.setAttribute('aria-checked', String(!!on));
export const isOn = (button) => button.getAttribute('aria-checked') === 'true';

let toastTimer = 0;
// 아래 막대 위에 잠깐 알린다. ms가 0이면 다음 알림까지 남는다.
export function toast(text, ms = 4000) {
  const node = $('toast');
  clearTimeout(toastTimer);
  node.textContent = text;
  if (text && ms) toastTimer = setTimeout(() => { node.textContent = ''; }, ms);
}
