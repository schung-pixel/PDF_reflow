// Word 파일을 PDF로 바꾼다. 문서를 가져오고 결과를 넣는 일은 Word.java가 하고, 여기는 변환기만 다룬다.
// 변환기: @matbee/libreoffice-converter(LibreOffice를 WebAssembly로 옮긴 것).
const $ = (id) => document.getElementById(id);
const PHASES = { 'download-wasm': '변환기 읽는 중', compile: '변환기 준비 중', filesystem: '변환기 준비 중', 'lok-init': '문서 엔진 켜는 중', ready: '문서 엔진 켜는 중' };
const FONTS = ['NotoSansCJK-Regular.ttc', 'NotoSerifCJK-Regular.ttc']; // 휴대폰에 있는 한글 글꼴
const START_LIMIT = 90000, SLOW = 90;

let worker, ready, next = 0, job, clock, stepText = '';
const waiting = new Map();

function step(text) {
  stepText = text;
  paint();
}
let began = 0;
function paint() {
  const secs = Math.round((Date.now() - began) / 1000);
  $('w-step').textContent = `${stepText}… ${secs}초${secs >= SLOW ? ' · 큰 문서는 몇 분 걸릴 수 있습니다.' : ''}`;
}

function stop() {
  worker?.terminate();
  worker = ready = undefined;
  drop(new Error('멈춤'));
}
const drop = (error) => { for (const p of waiting.values()) p.fail(error); waiting.clear(); };

function ask(type, body) {
  const id = ++next;
  return new Promise((ok, fail) => { waiting.set(id, { ok, fail }); worker.postMessage({ type, id, ...body }); });
}

async function fonts() {
  const list = [];
  for (const name of FONTS) {
    const res = await fetch(`font/${name}`);
    if (res.ok) list.push({ filename: name, data: new Uint8Array(await res.arrayBuffer()) });
  }
  return list;
}

async function start() {
  const mine = worker = new Worker('start.js');
  await new Promise((ok, fail) => {
    mine.onmessage = (e) => { if (e.data.type === 'loaded') ok(); };
    mine.onerror = (e) => fail(new Error(e.message || '변환기를 시작하지 못함'));
  });
  mine.onmessage = ({ data }) => {
    if (data.type === 'crash') return drop(new Error(data.error));
    if (data.type === 'progress') {
      const now = PHASES[data.progress?.phase];
      if (now) step(now);
      return;
    }
    const p = waiting.get(data.id);
    if (!p) return;
    waiting.delete(data.id);
    data.type === 'error' ? p.fail(new Error(data.error)) : p.ok(data);
  };
  mine.onerror = (e) => drop(new Error(e.message || '변환기가 멈춤'));
  // 안쪽 작업 흐름은 주소에서 바로 불러오지 못하는 환경이 있어, 받아 둔 내용(blob)으로 시작한다.
  const script = URL.createObjectURL(await (await fetch('soffice.js')).blob());
  const at = (f) => new URL(f, location.href).href;
  await ask('init', { sofficeJs: script, sofficeWasm: at('soffice.wasm'), sofficeData: at('soffice.data'), sofficeWorkerJs: at('soffice.worker.js'), fonts: await fonts() });
}

// 엔진이 켜지다 멈추는 일이 드물게 있어, 한 번은 새로 켠다.
async function engine() {
  for (let again = 0; ; again++) {
    let timer;
    try {
      ready ??= start();
      await Promise.race([ready, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error('문서 엔진이 켜지지 않음')), START_LIMIT); })]);
      return;
    } catch (e) {
      stop();
      if (again) throw e;
      console.error(e);
    } finally {
      clearTimeout(timer);
    }
  }
}

// 한 번에 넘기는 인자가 많으면 실패하므로 32KB씩 나눠 넘긴다.
function hand(data) {
  Word.begin();
  for (let i = 0; i < data.length; i += 32768) Word.chunk(btoa(String.fromCharCode.apply(null, data.subarray(i, i + 32768))));
  if (!Word.end(job.name, job.source)) throw new Error('저장 실패');
}

function busy(on) {
  $('w-bar').hidden = !on;
  $('w-retry').hidden = on;
  $('w-close').textContent = on ? '취소' : '닫기';
}

function failed(title, text, again) {
  clearInterval(clock);
  busy(false);
  $('w-retry').hidden = !again;
  $('w-title').textContent = title;
  $('w-step').textContent = text;
}

async function run() {
  const { id, name, ext, count } = job;
  busy(true);
  $('w-title').textContent = 'PDF로 바꾸는 중';
  $('w-name').textContent = count > 1 ? `${name} (${count}개 남음)` : name;
  began = Date.now();
  step('변환기 준비 중');
  clearInterval(clock);
  clock = setInterval(paint, 1000);
  try {
    await engine();
    step('바꾸는 중');
    const res = await fetch(`doc/${id}`);
    if (!res.ok) throw new Error('파일을 읽지 못함');
    const inputData = new Uint8Array(await res.arrayBuffer());
    const { data } = await ask('convert', { inputData, inputExt: ext, outputFormat: 'pdf', filterOptions: '' });
    if (!data?.length) throw new Error('빈 결과');
    step('저장하는 중');
    hand(data);
    clearInterval(clock);
  } catch (e) {
    console.error(e);
    stop();
    failed('바꾸지 못했습니다', '파일이 깨졌거나 암호가 걸려 있을 수 있습니다. 메모리나 저장 공간이 모자라도 실패합니다.', true);
  }
}

// Word.java가 바꿀 문서를 하나씩 넘긴다.
window.convert = (next) => { job = next; run(); };
window.unreadable = () => failed('파일을 가져오지 못했습니다', '파일을 다시 열어 주세요.', false);

$('w-retry').addEventListener('click', run);
$('w-close').addEventListener('click', () => {
  // 바꾸는 중의 '취소'는 전부 그만두고, 실패한 뒤의 '닫기'는 그 문서만 넘어간다.
  if ($('w-bar').hidden) Word.skip();
  else Word.cancel();
});

const back = Word.theme();
const [r, g, b] = [1, 3, 5].map((i) => parseInt(back.slice(i, i + 2), 16));
// Read의 테마를 바탕색으로 알아낸다(css/app.css의 --bg).
const PAPERS = { '#F3E7CF': '', '#D3CDBD': 'recycled', '#D9D9D4': 'hanji' };
const root = document.documentElement;
if (back in PAPERS) {
  root.dataset.theme = 'paper';
  if (PAPERS[back]) root.dataset.paper = PAPERS[back];
} else {
  root.dataset.theme = r * 299 + g * 587 + b * 114 < 128000 ? 'dark' : back === '#FFFFFF' ? 'white' : 'light';
}

if (crossOriginIsolated) Word.ready();
else failed('이 휴대폰에서는 바꿀 수 없습니다', 'Play 스토어에서 Android System WebView를 업데이트한 뒤 파일을 다시 열어 주세요.', false);
