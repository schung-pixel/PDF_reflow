// EPUB의 쪽 넘김. 지금 장만 화면 크기의 단으로 흘려 옆으로 늘어놓고(CSS 다단), 한 단씩 옮겨 보인다.
// 줄과 그림을 어디에서 나눌지는 브라우저가 정하므로 가릴 것이 없고, 같은 설정이면 쪽이 늘 같은 곳에서 나뉜다.
import { balance } from './justify.js';

// 표는 옆으로도 아래로도 밀 수 없으므로 한 쪽에 들어가게 줄인다. 누르면 크게 본다(js/paging.js).
// 가장 작게 줄여도 한 쪽을 넘는 긴 표는 폭만 맞춰 여러 쪽에 이어 보인다.
const SMALLEST = 0.35;
function fitTables(section, height) {
  for (const table of section.querySelectorAll('.shrunk table')) table.style.zoom = '';
  for (const box of section.querySelectorAll('.book-table')) box.classList.remove('shrunk', 'long');
  for (const box of section.querySelectorAll('.book-table')) {
    const table = box.querySelector('table');
    if (!table) continue;
    const tall = (height - 48) / box.getBoundingClientRect().height, wide = box.clientWidth / table.scrollWidth;
    const long = tall < SMALLEST;
    box.classList.toggle('long', long);
    const fit = long ? wide : Math.min(tall, wide);
    if (fit >= 0.995) continue;
    table.style.zoom = Math.max(SMALLEST, fit);
    box.classList.add('shrunk');
  }
}

const rects = (node) => [...node.getClientRects()];
const nodesOf = (section) => [...section.children].filter((c) => !c.classList.contains('hit'));
// 벗긴 상자의 id를 대신하는 빈 표지(js/epub/read.js)는 앞 단 끝에 남을 수 있어, 뒤따르는 내용의 자리로 본다.
function body(node) {
  while (node.localName === 'div' && !node.firstChild && node.nextElementSibling) node = node.nextElementSibling;
  return node;
}

export function createPager(root) {
  let section = null, index = 0, count = 1, step = 1;
  // 읽던 자리: 몇째 덩어리의 어느 높이인지. 화면 크기나 글자가 바뀌어도 이 자리가 있는 쪽을 보인다.
  let spot = { i: 0, f: 0 };
  root.classList.add('columns');
  window.scrollTo(0, 0);

  const columnOf = (rect) => Math.max(0, Math.floor((rect.left - section.getBoundingClientRect().left + step / 4) / step));
  const paint = () => { section.style.transform = index ? `translateX(${-index * step}px)` : ''; };

  // 덩어리에서 이 쪽보다 앞에 있는 만큼(높이 비율)
  function fraction(node) {
    let total = 0, before = 0;
    for (const r of rects(node)) {
      total += r.height;
      if (columnOf(r) < index) before += r.height;
    }
    return total ? before / total : 0;
  }
  // 덩어리의 그 높이가 있는 쪽
  function columnAt(node, f) {
    const all = rects(node);
    let left = f * all.reduce((sum, r) => sum + r.height, 0) + 1;
    for (const r of all) {
      if (left <= r.height) return columnOf(r);
      left -= r.height;
    }
    return all.length ? columnOf(all.at(-1)) : 0;
  }
  // 지금 쪽의 첫 덩어리와 그 안의 높이
  function read() {
    const nodes = nodesOf(section);
    const i = Math.max(0, nodes.findIndex((e) => rects(e).some((r) => r.height && columnOf(r) >= index)));
    return { i, f: nodes[i] ? fraction(nodes[i]) : 0 };
  }

  function move(to) {
    index = Math.min(count - 1, Math.max(0, to));
    spot = read();
    paint();
  }

  // 장을 채웠거나 화면, 글자가 바뀌면 다시 나눈다. 읽던 자리가 있는 쪽을 보인다.
  function layout() {
    if (!section?.getClientRects().length) return; // 서재에 가 있으면 잴 수 없다.
    const style = getComputedStyle(root);
    const height = root.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    document.documentElement.style.setProperty('--page', `${height}px`);
    section.style.transform = '';
    section.classList.remove('plate');
    // 표를 맞추고 정렬을 손볼 때는 이어진 한 단으로 둔다. 폭이 같아 줄바꿈은 같다.
    root.classList.add('flat');
    fitTables(section, height);
    balance(section);
    root.classList.remove('flat');
    step = section.getBoundingClientRect().width + (parseFloat(getComputedStyle(section).columnGap) || 0);
    let last = 0;
    for (const node of nodesOf(section)) for (const r of rects(node)) if (r.height) last = Math.max(last, columnOf(r));
    count = last + 1;
    // 그림 하나만 있는 한 쪽짜리 장(표지, 삽화)은 가운데에 둔다.
    const plate = count === 1 && !section.textContent.trim() && section.querySelectorAll('img').length === 1 && !section.querySelector('table');
    section.classList.toggle('plate', plate);
    const node = nodesOf(section)[spot.i];
    index = node ? Math.min(count - 1, columnAt(node, spot.f)) : 0;
    paint();
  }

  return {
    layout,
    // 그 장을 펴고 그 자리를 보인다.
    show(next, i = 0, f = 0) {
      if (section && section !== next) {
        section.classList.remove('now');
        section.style.transform = '';
      }
      section = next;
      section.classList.add('now');
      spot = { i, f };
      layout();
    },
    // 장 안의 쪽을 옮긴다. 장의 끝이면 false.
    turn(direction) {
      const to = index + direction;
      if (to < 0 || to >= count) return false;
      move(to);
      return true;
    },
    last: () => move(count - 1),
    seek: (f) => move(Math.floor(f * count)),
    spot: () => spot,
    // 글의 범위나 요소가 있는 쪽으로
    reveal(target) {
      const r = body(target).getClientRects()[0];
      if (r) move(columnOf(r));
    },
    visible: (node) => rects(body(node)).some((r) => columnOf(r) === index),
    // 지금 화면의 윗부분까지 읽어 온 곳에 있는가
    reached(node) {
      const r = body(node).getClientRects()[0];
      if (!r) return false;
      const c = columnOf(r);
      return c < index || (c === index && (section.classList.contains('plate') || r.top < window.innerHeight * 0.4));
    },
    progress: () => index / count,
    atLast: () => index === count - 1,
    destroy() {
      root.classList.remove('columns', 'flat');
      section = null;
    },
  };
}
