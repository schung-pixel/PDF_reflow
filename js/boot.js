// 첫 화면을 그리기 전에 앱 테마를 정한다. 다크로 열 때 흰 화면이 번쩍이지 않게 head에서 바로 실행한다(모듈이 아니다).
(() => {
  let chosen;
  try {
    chosen = JSON.parse(localStorage.getItem('app'))?.theme;
    // 테마를 나누기 전에 저장한 값
    if (!chosen) chosen = { light: 'light', paper: 'light', green: 'light', gray: 'light', dark: 'dark', black: 'dark' }[localStorage.getItem('theme')];
  } catch (e) { console.error(e); }
  const dark = chosen === 'dark' || (chosen !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = dark ? '#0B0B0B' : '#F4F4F1';
})();
