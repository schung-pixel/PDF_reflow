// 글자를 고르면 그 곁에 뜨는 팝업: 형광펜 색 넷, 밑줄, 메모, 복사.
import { $ } from './ui.js';
import { textRects } from './marks.js';
import { barsShown } from './chrome.js';
import { android } from './native.js';

// HANDLE은 휴대폰의 선택 손잡이, MENU는 휴대폰의 기본 선택 메뉴 높이. 앱(APK)은 본문에서 기본 메뉴를 띄우지 않는다.
const GAP = 8, HANDLE = 28, MENU = android?.ownMenu ? 0 : 60;
let range = null;

export function initPick(run) {
  const box = $('pick');
  // 누를 때 선택이 풀리지 않게 한다.
  for (const type of ['pointerdown', 'mousedown']) box.addEventListener(type, (e) => e.preventDefault());
  box.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (button) run(button.dataset.act, button.dataset.value);
  });
  window.addEventListener('scroll', place, { passive: true });
  window.addEventListener('resize', place);
  window.visualViewport?.addEventListener('scroll', place);
  window.visualViewport?.addEventListener('resize', place);
  // 글자 크기나 보기를 바꿔 글이 움직이거나 사라져도 따라간다.
  new ResizeObserver(place).observe($('content'));
  new MutationObserver(() => range && requestAnimationFrame(place)).observe($('content'), { childList: true, subtree: true });
}

export function showPick(next, canMark) {
  range = next.cloneRange();
  for (const node of $('pick').children) node.hidden = !canMark && node.dataset.act !== 'copy';
  $('pick').hidden = false;
  place();
}

export function hidePick() {
  range = null;
  $('pick').hidden = true;
}

// 고른 글 바로 아래, 자리가 없으면 위. 휴대폰의 기본 메뉴(위, 위가 좁으면 아래)와 손잡이를 비켜 간다.
// 두 손가락으로 확대한 화면에서도 제 크기로, 보이는 곳 안에 둔다.
function place() {
  if (!range) return;
  const box = $('pick');
  const rects = range.startContainer.isConnected && !range.collapsed ? textRects(range).map((r) => r.rect) : [];
  if (!rects.length) return hidePick();
  const top = Math.min(...rects.map((r) => r.top)), bottom = Math.max(...rects.map((r) => r.bottom));
  const left = Math.min(...rects.map((r) => r.left)), right = Math.max(...rects.map((r) => r.right));
  const view = window.visualViewport;
  const [x0, y0, width, height] = view ? [view.offsetLeft, view.offsetTop, view.width, view.height] : [0, 0, innerWidth, innerHeight];
  const unit = 1 / (view?.scale ?? 1); // 화면에 보이는 1px
  const gap = GAP * unit, menu = MENU * unit;
  const w = box.offsetWidth * unit, h = box.offsetHeight * unit;
  const shown = barsShown();
  const ceil = Math.max(y0, shown ? $('bar').getBoundingClientRect().bottom : 0) + gap;
  const floor = Math.min(y0 + height, ...[$('dock'), $('seek')].filter((n) => shown && !n.hidden).map((n) => n.getBoundingClientRect().top || Infinity)) - gap;
  const touch = matchMedia('(pointer: coarse)').matches;
  const menuAbove = touch && top - y0 > menu + gap;
  // 고른 글이 화면 밖으로 나가면 함께 숨긴다. 돌아오면 다시 보인다.
  box.style.visibility = bottom < ceil || top > floor ? 'hidden' : '';
  let y = bottom + (touch ? HANDLE * unit : gap) + (touch && !menuAbove ? menu : 0);
  if (y + h > floor) y = top - gap - h - (menuAbove ? menu : 0);
  box.style.transform = unit === 1 ? '' : `scale(${unit})`;
  box.style.top = `${Math.max(ceil, Math.min(y, floor - h))}px`;
  box.style.left = `${Math.max(x0 + gap, Math.min((left + right - w) / 2, x0 + width - w - gap))}px`;
}
