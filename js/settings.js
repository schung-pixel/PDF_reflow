// 설정은 이 기기에만 남긴다.
// 앱 전체의 것(app)과 보기 설정(view)이 있다. 보기 설정은 하나뿐이고 모든 PDF 리플로우와 EPUB에 똑같이 적용한다.
const stored = (key) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? undefined; } catch (e) { console.error(e); return undefined; }
};
const keep = (key, value) => localStorage.setItem(key, JSON.stringify(value));

const APP = {
  theme: 'system', leftHand: false, awake: true, fit: 'width', trim: false, landscape: false, invert: false,
  // 서재: 보고 있는 칸(pdf, epub), 칸마다의 정렬(libSort는 PDF), PDF 보기, EPUB 보기
  libFilter: 'pdf', hlColor: 'yellow',
  // 쪽 넘김에서 왼쪽을 눌렀을 때(split: 이전, next: 다음)와 가운데를 위아래로 밀어 밝기를 바꿀지.
  tap: 'split', swipeLight: true,
  // 안드로이드 앱: 읽는 동안의 화면 밝기(%). null이면 폰 설정을 따른다. 볼륨키의 역할(light, page, off).
  screen: null, volumeKeys: 'light', libSort: 'opened', epubSort: 'name', libReverse: false, epubReverse: false, pdfView: 'thumbs', epubView: 'grid',
  // 백업에 문서 파일도 넣을지, 마지막으로 백업을 내보낸 때.
  backupFiles: true, backedUp: 0, reminded: 0,
};
const VIEW = {
  flip: 'scroll', brightness: 100, theme: 'auto', paper: 'plain', size: 17, font: 'sans', fontEn: '', weight: 'normal', line: 1.75, para: 14, side: 24, edge: 0,
  align: 'left', tables: 'flow', figures: 'normal', hideMargins: true,
};

// 예전에는 모두 따로 저장한 한 벌의 설정이었다. 한 번만 새 형태로 옮긴다. 예전 값은 지우지 않는다.
function migrate() {
  if (['app', 'view', 'view.reflow', 'view.epub'].some((k) => localStorage.getItem(k))) return;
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
  if (Object.keys(view).length) keep('view', view);
}
migrate();

const saved = stored('app');
export const app = { ...APP, ...saved };
// 예전의 '볼륨키로 밝기 조절' 끔은 이어받는다.
if (saved?.volumeLight === false && !saved.volumeKeys) app.volumeKeys = 'off';
export function setApp(patch) {
  Object.assign(app, patch);
  keep('app', app);
}

// 리플로우와 EPUB을 따로 저장하던 때의 값은 리플로우 것을 먼저 이어받는다.
export const view = { ...VIEW, ...(stored('view') ?? { ...stored('view.epub'), ...stored('view.reflow') }) };
// 영문 전용 글꼴은 영어만 있는 문서의 글꼴(fontEn)로 따로 둔다. 다른 문서는 font를 쓴다.
export const ENGLISH_FONTS = { inter: 'sans', plex: 'sans', literata: 'serif', source: 'serif' };
if (ENGLISH_FONTS[view.font]) Object.assign(view, { fontEn: view.font, font: ENGLISH_FONTS[view.font] });
export function setView(patch) {
  Object.assign(view, patch);
  keep('view', view);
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
  root.dataset.paper = view?.paper ?? ''; // 종이 테마의 종류
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(root).getPropertyValue('--bg').trim();
}
