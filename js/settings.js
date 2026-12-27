// 설정은 이 기기에만 남긴다.
// 앱 전체의 것(app)과, 리플로우와 EPUB이 따로 갖는 보기 설정(view)이 있다. 보기 설정은 문서 하나에만 적용할 수도 있다.
const stored = (key) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? undefined; } catch (e) { console.error(e); return undefined; }
};
const keep = (key, value) => localStorage.setItem(key, JSON.stringify(value));

const APP = { theme: 'system', leftHand: false, awake: true, flip: 'scroll', fit: 'width', trim: false, landscape: false, invert: false };
const VIEW = {
  flip: 'scroll', brightness: 100, theme: 'auto', size: 17, font: 'sans', weight: 'normal', line: 1.75, para: 14, side: 24,
  align: 'left', tables: 'flow', figures: 'normal', hideMargins: true, bookStyle: false,
};
const DEFAULTS = { reflow: VIEW, epub: { ...VIEW, flip: 'page', font: 'serif' } };

// 예전에는 모두 따로 저장한 한 벌의 설정이었다. 한 번만 새 형태로 옮긴다. 예전 값은 지우지 않는다.
function migrate() {
  if (localStorage.getItem('app') || localStorage.getItem('view.reflow')) return;
  const old = (k) => localStorage.getItem(k);
  const view = {};
  if (old('size')) view.size = Number(old('size'));
  if (old('line')) view.line = { tight: 1.5, normal: 1.75, wide: 2 }[old('line')] ?? VIEW.line;
  for (const k of ['align', 'font', 'weight']) if (old(k)) view[k] = old(k);
  // 연두는 종이, 회색은 흰색으로 옮긴다.
  const theme = old('theme');
  const reading = { paper: 'paper', green: 'paper', gray: 'white' }[theme];
  if (reading) view.theme = reading;
  if (theme) keep('app', { theme: theme === 'dark' || theme === 'black' ? 'dark' : 'light' });
  if (Object.keys(view).length) {
    keep('view.reflow', view);
    keep('view.epub', view);
  }
}
migrate();

export const app = { ...APP, ...stored('app') };
export function setApp(patch) {
  Object.assign(app, patch);
  keep('app', app);
}

const shared = { reflow: { ...DEFAULTS.reflow, ...stored('view.reflow') }, epub: { ...DEFAULTS.epub, ...stored('view.epub') } };
export const viewOf = (kind, file) => (file?.view ? { ...DEFAULTS[kind], ...file.view } : shared[kind]);
// 이 문서만의 설정이 있으면 거기에, 없으면 그 종류의 공통 설정에 남긴다. 문서 기록은 부른 쪽이 저장한다.
export function setView(kind, file, patch) {
  if (file?.view) file.view = { ...file.view, ...patch };
  else {
    Object.assign(shared[kind], patch);
    keep(`view.${kind}`, shared[kind]);
  }
}

// 이 문서에만 적용을 켜고 끈다. 문서 기록은 부른 쪽이 저장한다.
export function localize(kind, file, on) {
  if (on) file.view = { ...shared[kind] };
  else delete file.view;
}

const system = matchMedia('(prefers-color-scheme: dark)');
export const appDark = () => app.theme === 'dark' || (app.theme === 'system' && system.matches);
export const onSystemTheme = (fn) => system.addEventListener('change', fn);

// 화면 색은 html의 data-theme 하나로 정한다. view가 있으면 읽는 본문(리플로우, EPUB)이고, 없으면 앱 테마다.
export function paintTheme(view) {
  const choice = view?.theme;
  const theme = !view || choice === 'auto' ? (appDark() ? 'dark' : view ? 'white' : 'light')
    : { white: 'white', paper: 'paper', black: 'dark' }[choice];
  const root = document.documentElement;
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(root).getPropertyValue('--bg').trim();
}
