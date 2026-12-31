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
// 쪽 넘김의 빈 띠(.page-mask)도 화면의 빈 곳이다. 띠가 누름을 받아, 가려진 글의 주석·그림이 눌리지 않게 한다.
export const onPage = (target) => target === document.body || target === document.documentElement || $('content').contains(target) || !!target.classList?.contains('page-mask');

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
export function iconButton({ icon: name, text, label, run, current, pressed, cls }) {
  const b = el('button', cls);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  if (current) b.setAttribute('aria-current', 'page');
  if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
  b.append(text ? el('span', 'slot', text) : icon(name));
  let tip = null;
  longPress(b, () => {
    tip = el('span', 'tip', label);
    document.body.append(tip);
    const r = b.getBoundingClientRect(), w = tip.offsetWidth;
    tip.style.left = `${Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2))}px`;
    const above = r.top - tip.offsetHeight - 8;
    tip.style.top = `${above < 8 ? r.bottom + 8 : above}px`; // 맨 위 단추는 아래에 보인다.
  }, () => setTimeout(() => tip?.remove(), 600));
  // 눌러도 고른 글자가 풀리지 않게 한다.
  b.addEventListener('pointerdown', (e) => e.preventDefault());
  if (run) b.addEventListener('click', run);
  return b;
}

// ── 전환 효과 ──
// 쪽 넘김에는 효과를 넣지 않는다. 기기에서 움직임 줄이기를 켜면 모두 끈다.
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// run이 화면을 바꾸는 동안 앞 화면을 두었다가 새 화면으로 서서히 넘긴다.
// 오래 걸리는 일(글자 인식 따위)은 limit 뒤에 기다리지 않는다. 멈춘 것처럼 보이면 안 된다.
export function crossfade(run, limit = 500) {
  if (still() || !document.startViewTransition || document.hidden) return run();
  let done;
  const transition = document.startViewTransition(() => {
    done = run();
    return Promise.race([done, new Promise((resolve) => setTimeout(resolve, limit))]);
  });
  transition.ready.catch(() => {});
  transition.finished.catch(() => {});
  return transition.updateCallbackDone.then(() => done);
}

export const fadeIn = (node, duration = 100) => { if (!still()) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration }); };

// 고른 칸의 바탕(::before)이 앞서 고른 자리에서 미끄러져 온다.
// 옮기기는 transform만 쓴다. 화면을 다시 그리느라 바빠도 따로 움직여 끊기지 않는다. 폭은 칸 너비가 다를 때만 바꾼다.
function slide(from, node) {
  if (still() || !node) return;
  const to = node.getBoundingClientRect();
  if (!from.width || !to.width) return;
  const start = { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, end = { transform: 'translate(0px, 0px)' };
  if (Math.abs(from.width - to.width) > 0.5) Object.assign(start, { width: `${from.width}px` }), Object.assign(end, { width: `${to.width}px` });
  node.animate([start, end], { duration: 260, easing: 'cubic-bezier(.3, .7, .2, 1)', pseudoElement: '::before' });
}
// 여러 칸 중 하나를 고르는 자리(.seg)는 어디서 바꾸든 같게 움직인다.
new MutationObserver((records) => {
  for (const { target, oldValue } of records) {
    if (oldValue !== 'true' || target.getAttribute('aria-pressed') !== 'false') continue;
    const seg = target.closest('.seg');
    // 창이 열리면서 맞춰 두는 선택은 움직이지 않는다.
    if (seg && !seg.closest('dialog')?.getAnimations().length) slide(target.getBoundingClientRect(), seg.querySelector('[aria-pressed=true]'));
  }
}).observe(document.documentElement, { subtree: true, attributeFilter: ['aria-pressed'], attributeOldValue: true });

// 아래 막대: 알약 모양 막대(items)와 떨어진 원형 버튼(round). info가 있으면 막대 앞쪽에 글을 둔다.
// lead는 알약 앞의 둥근 버튼, cls는 화면마다 다른 막대 모양이다(서재는 home).
export function dock({ items = [], round = null, info = null, lead = null, cls = '' } = {}) {
  const pill = el('div', 'pill');
  if (info) {
    pill.classList.add('has-info');
    pill.append(info);
  }
  pill.append(...items.map(iconButton));
  const parts = [pill];
  if (lead) parts.unshift(...[lead].flat().map((b) => iconButton({ ...b, cls: b.cls ? `round ${b.cls}` : 'round' })));
  if (round) parts.push(iconButton({ ...round, cls: 'round' }));
  const was = $('dock').querySelector('[aria-current]');
  const from = was?.getBoundingClientRect(), name = was?.getAttribute('aria-label');
  $('dock').replaceChildren(...parts);
  $('dock').className = cls;
  const now = $('dock').querySelector('[aria-current]');
  if (from && now && now.getAttribute('aria-label') !== name) slide(from, now);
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
    dialog.style.transition = 'none'; // 끄는 동안에는 손가락을 바로 따라간다.
    dialog.style.translate = `0 ${pulled}px`;
  }, { passive: false });
  const done = () => {
    from = null;
    dialog.style.transition = '';
    dialog.style.translate = '';
    if (pulled > Math.min(80, dialog.offsetHeight / 2)) shut(); // 낮은 시트는 80px를 끌 자리가 없다.
    pulled = 0;
  };
  dialog.addEventListener('touchend', done);
  dialog.addEventListener('touchcancel', done);
}

// 켜고 끄는 스위치
export const setSwitch = (button, on) => button.setAttribute('aria-checked', String(!!on));
export const isOn = (button) => button.getAttribute('aria-checked') === 'true';

// 올해가 아니면 해도 적는다.
export function day(time) {
  const d = new Date(time);
  const year = d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}년 `;
  return `${year}${d.getMonth() + 1}월 ${d.getDate()}일`;
}

let toastTimer = 0;
// 아래 막대 위에 잠깐 알린다. ms가 0이면 다음 알림까지 남는다.
export function toast(text, ms = 4000) {
  const node = $('toast');
  clearTimeout(toastTimer);
  node.textContent = text;
  if (text && ms) toastTimer = setTimeout(() => { node.textContent = ''; }, ms);
}
