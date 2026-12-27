// 보기 설정 시트(리플로우, EPUB)와 그 설정을 화면에 반영하는 일.
import { $, el, sheet, setSwitch, isOn } from './ui.js';
import { viewOf, setView, localize, paintTheme, appDark } from './settings.js';

const LIMITS = { size: [14, 24, 1], line: [1.4, 2.2, 0.05], para: [0, 32, 2], side: [8, 48, 4] };
const FIGURES = { small: 0.7, normal: 1, large: 1.4 };
const REBUILD = new Set(['tables', 'hideMargins', 'bookStyle', 'flip']); // 본문을 새로 만들어야 하는 것
const PAINT = new Set(['theme', 'brightness']); // 색만 바뀌어 위치가 그대로인 것

let ctx; // { open(), reading(), relayout(), rebuild(), save() }
const root = document.documentElement;
export const kind = () => (ctx.open()?.book ? 'epub' : 'reflow');
export const current = () => viewOf(kind(), ctx.open()?.file);

// 지금 화면의 색과 읽는 본문의 모양을 맞춘다. PDF 원본과 서재는 앱 테마를 따른다.
export function apply() {
  const v = current();
  const body = ctx.reading() && !$('content').classList.contains('pages');
  paintTheme(body ? v : null);
  for (const [name, value] of [['--size', `${v.size}px`], ['--line-height', v.line], ['--para', `${v.para}px`], ['--side', `${v.side}px`], ['--figure', FIGURES[v.figures]]]) {
    root.style.setProperty(name, value);
  }
  Object.assign(root.dataset, { align: v.align, font: v.font, weight: v.weight });
  dim(body ? v.brightness : 100);
  // 양쪽 정렬에서는 긴 영어 단어를 하이픈으로 나눈다. 브라우저의 영어 사전은 lang=en일 때만 쓰인다.
  for (const node of [$('content'), $('zoom')]) node.lang = v.align === 'justify' ? 'en' : 'ko';
  paint(v);
}
// 화면 밝기: 본문 위에 어두운 막을 씌운다.
const dim = (brightness) => { $('dim').style.opacity = String((100 - brightness) / 100); };

// 시트의 조절 단추를 지금 값에 맞춘다.
function paint(v) {
  for (const group of document.querySelectorAll('#settings [data-key]')) {
    for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === v[group.dataset.key]));
  }
  for (const stepper of document.querySelectorAll('#settings [data-step]')) {
    const key = stepper.dataset.step, [min, max] = LIMITS[key];
    const [less, out, more] = stepper.children;
    out.textContent = v[key];
    less.disabled = v[key] <= min;
    more.disabled = v[key] >= max;
  }
  document.querySelector('#settings [data-value=auto]').dataset.swatch = appDark() ? 'auto-dark' : 'auto-light';
  setSwitch($('own'), !!ctx.open()?.file.view);
  setSwitch($('justify'), v.align === 'justify');
  setSwitch($('hide-margins'), v.hideMargins);
  setSwitch($('book-style'), v.bookStyle);
  $('brightness').value = v.brightness;
  $('brightness').style.setProperty('--fill', `${((v.brightness - 30) / 70) * 100}%`);
  const font = document.querySelector(`#settings [data-key=font] [data-value="${v.font}"]`);
  $('font-name').textContent = font?.textContent ?? '';
}

async function change(key, value) {
  const open = ctx.open();
  if (!open) return;
  const pos = open.reader?.anchor();
  setView(kind(), open.file, { [key]: value });
  if (open.file.view) ctx.save();
  apply();
  if (PAINT.has(key) || !pos) return;
  if (REBUILD.has(key)) await ctx.rebuild(pos);
  else await ctx.relayout(pos);
}

const panel = (name) => {
  for (const p of $('settings').querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== name;
  $('settings').classList.toggle('tall', name !== 'main');
  $('settings').scrollTop = 0;
};

export function show() {
  const epub = kind() === 'epub';
  for (const row of $('settings').querySelectorAll('.reflow-only')) row.hidden = epub;
  for (const row of $('settings').querySelectorAll('.epub-only')) row.hidden = !epub;
  panel('main');
  paint(current());
  $('settings').showModal();
}

export function init(actions) {
  ctx = actions;
  sheet($('settings'));
  for (const b of $('settings').querySelectorAll('[data-open]')) b.addEventListener('click', () => panel(b.dataset.open));
  for (const group of $('settings').querySelectorAll('[data-key]')) {
    group.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-value]');
      if (b) change(group.dataset.key, b.dataset.value);
    });
  }
  for (const stepper of $('settings').querySelectorAll('[data-step]')) {
    const key = stepper.dataset.step, [min, max, step] = LIMITS[key];
    const [less, , more] = stepper.children;
    const move = (d) => change(key, Math.round(Math.min(max, Math.max(min, current()[key] + d * step)) * 100) / 100);
    less.addEventListener('click', () => move(-1));
    more.addEventListener('click', () => move(1));
  }
  $('justify').addEventListener('click', () => change('align', isOn($('justify')) ? 'left' : 'justify'));
  $('hide-margins').addEventListener('click', () => change('hideMargins', !isOn($('hide-margins'))));
  $('book-style').addEventListener('click', () => change('bookStyle', !isOn($('book-style'))));
  $('brightness').addEventListener('input', () => {
    dim(Number($('brightness').value));
    $('brightness').style.setProperty('--fill', `${(($('brightness').value - 30) / 70) * 100}%`);
  });
  $('brightness').addEventListener('change', () => change('brightness', Number($('brightness').value)));
  // 이 문서에만 적용: 켜면 지금 설정을 이 문서 것으로 떠 두고, 끄면 공통 설정으로 돌아간다.
  $('own').addEventListener('click', async () => {
    const open = ctx.open();
    if (!open) return;
    const pos = open.reader?.anchor();
    localize(kind(), open.file, !isOn($('own')));
    ctx.save();
    apply();
    if (pos) await ctx.rebuild(pos);
  });
}
