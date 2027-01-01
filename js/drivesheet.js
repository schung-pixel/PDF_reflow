// 설정의 '백업과 복원' 행과 그 창의 구글 드라이브 부분. 저절로 하는 백업도 여기서 때를 잡는다.
import { $, el, icon, sheet, setSwitch, isOn, toast, day } from './ui.js';
import { app } from './settings.js';
import * as store from './store.js';
import * as drive from './drive.js';

const clock = (time) => new Date(time).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const when = (time) => `${drive.dayOf(time) === drive.dayOf(Date.now()) ? '오늘' : day(time)} ${clock(time)}`;

const WHY = {
  auth: '구글 연결이 풀림. 이전 백업은 그대로 있음',
  account: '연결한 것과 다른 구글 계정. 이전 백업은 그대로 있음',
  quota: '드라이브 저장 공간이 부족함',
  disabled: '구글에 등록한 앱에서 드라이브 사용이 꺼져 있음',
  setup: '구글에 등록한 앱 정보가 이 앱과 맞지 않음',
  server: '구글 서버가 응답하지 않음. 나중에 다시 시도',
  phone: '폰의 저장 공간이 부족함',
  other: '알 수 없는 오류. 나중에 다시 시도',
};
export const reason = (e) => (e.code === 'offline' ? '인터넷에 연결되어 있지 않습니다.'
  : WHY[e.code] ? `${WHY[e.code]}.` : /[가-힣]/.test(e.message ?? '') ? e.message : '');

let cut = false; // 연결 해제를 한 번 눌렀는지
let working = false; // 창에서 시킨 일을 하는 중

// 창이 열려 있으면 아래 알림이 가려져 창 안에 적는다.
const say = (text) => { $('drive-say').textContent = text; };

export function paint() {
  const s = drive.state, busy = drive.busy() || working;
  const relink = drive.RELINK.includes(s.error), failing = !!(s.account && s.error);
  const line = $('backup-state');
  line.textContent = !drive.available ? (app.backedUp ? `마지막 백업 ${day(app.backedUp)}` : '아직 만든 적 없음')
    : failing ? `드라이브에 ${day(s.failSince)}부터 저장 못 함`
      : !s.account || !s.auto ? '드라이브 자동 백업 꺼짐'
        : s.okAt ? `드라이브에 ${when(s.okAt)} 저장함` : '드라이브에 아직 저장하지 않음';
  line.classList.toggle('bad', drive.available && failing);
  $('backup-last').textContent = app.backedUp ? `마지막 ${day(app.backedUp)}` : '아직 만든 적 없음';
  $('drive').hidden = !drive.available;
  if (!drive.available) return;
  $('drive-off').hidden = !!s.account;
  $('drive-on').hidden = !s.account;
  $('drive-connect').disabled = working;
  if (!s.account) return;
  $('drive-auto-row').hidden = $('drive-now').hidden = relink;
  $('drive-failed').hidden = !relink;
  setSwitch($('drive-auto'), s.auto);
  const note = $('drive-auto-note');
  const stuck = !!s.error && !drive.busy();
  note.textContent = drive.progress ? `문서 올리는 중… ${drive.progress[0]}/${drive.progress[1]}`
    : drive.busy() ? '저장 중…'
      : stuck ? `${day(s.failSince)}부터 저장 못 함. ${WHY[s.error] ?? WHY.other}`
        : s.okAt ? `${when(s.okAt)}, 문서 ${s.docs}개${!s.pending ? '' : s.wifiOnly && drive.network() !== 'wifi' ? ', 일부는 Wi-Fi를 기다림' : ', 일부 문서는 아직'}` : '아직 저장하지 않음';
  note.classList.toggle('bad', stuck);
  if (relink) {
    $('drive-failed-name').textContent = `${day(s.failSince)}부터 저장 못 함`;
    $('drive-failed-why').textContent = WHY[s.error];
  }
  $('drive-again').disabled = working;
  $('drive-now').disabled = busy;
  $('drive-now-note').textContent = drive.busy() ? '저장 중…' : '';
  setSwitch($('drive-wifi'), s.wifiOnly);
  $('drive-restore').disabled = relink || working;
  $('drive-restore-note').textContent = relink ? '다시 연결하면 쓸 수 있음' : s.days ? `저장된 날짜 ${s.days}개` : '저장된 백업 없음';
  $('drive-account').textContent = cut ? '드라이브의 백업은 지우지 않음' : s.account;
  $('drive-cut').textContent = cut ? '해제 확인' : '연결 해제';
  $('drive-cut').disabled = busy;
}

// 창에서 시킨 일. 하는 동안 다시 누르지 못하게 하고, 실패는 창 안에 적는다.
async function guard(work) {
  if (working) return;
  working = true;
  say('');
  paint();
  try {
    await work();
  } catch (e) {
    console.error(e);
    if (e.code !== 'cancelled') say(reason(e) || '하지 못했습니다. 잠시 뒤 다시 해 주세요.');
  } finally {
    working = false;
    paint();
  }
}

let hooks = { busy: () => false, restore() {} };

// 드라이브의 주석 백업 하나를 읽어 복원 창을 연다.
async function offer(entry) {
  say('백업을 읽는 중…');
  const list = await drive.open(entry);
  say('');
  const note = drive.network() === 'mobile' ? '문서는 모바일 데이터로 받습니다.' : '';
  hooks.restore(list, (replace, count, ready) => drive.restore(list, replace, count, ready), note);
}

async function connect() {
  const found = await drive.connect();
  // 새 폰(빈 서재)이면 바로 복원할지 묻는다. 서재가 비어 있으면 저절로 올리는 일은 없다.
  if (!(await store.list()).length) {
    if (found.length) await offer(found[0]);
  } else if (drive.state.auto) drive.run();
}

async function pickDay() {
  const found = await drive.saved();
  $('drive-list').replaceChildren(...found.length ? found.map((f) => {
    const row = el('button', 'row'), text = el('span', null, day(f.created));
    row.type = 'button';
    const other = f.props.device !== drive.state.device ? ', 다른 폰' : '';
    text.append(el('small', null, `${clock(f.created)}, 문서 ${f.props.docs}개${other}`));
    row.append(text, icon('chevron'));
    row.addEventListener('click', () => {
      $('drive-days').close();
      guard(() => offer(f));
    });
    return row;
  }) : [el('p', 'hint', '저장된 백업이 없습니다.')]);
  $('drive-days').showModal();
}

async function now() {
  if (drive.network() === 'none') return say('인터넷에 연결되어 있지 않습니다.');
  say('');
  const done = drive.run();
  paint();
  await done;
}

function tell() {
  // 서재를 보고 있고 열린 창이 없을 때만 알린다.
  if (!$('home').hidden && !document.querySelector('dialog[open]') && drive.mustTell()) {
    toast('드라이브 백업을 못 하고 있습니다. 설정의 ‘백업과 복원’을 확인해 주세요.', 8000);
  }
}

let timer = 0;
// 앱을 열거나 앞으로 돌아오면 몇 초 뒤에 오늘 할 백업이 있는지 본다.
const later = (ms = 3000) => {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (hooks.busy() || working) return later(10000);
    if (drive.due()) await drive.run();
    tell();
  }, ms);
};

// 복원을 마친 뒤
export const restored = () => later();

export function init(given) {
  hooks = given;
  sheet($('backup'));
  sheet($('drive-days'));
  $('backup-row').addEventListener('click', () => {
    cut = false;
    say('');
    paint();
    $('backup').showModal();
  });
  if (!drive.available) return;
  $('empty').textContent = $('empty').textContent.replace('파일은', '드라이브 백업을 켜지 않으면 파일은');
  drive.watch(paint);
  $('drive-connect').addEventListener('click', () => guard(connect));
  $('drive-again').addEventListener('click', () => guard(connect));
  $('drive-now').addEventListener('click', now);
  $('drive-auto').addEventListener('click', () => {
    drive.setAuto(!isOn($('drive-auto')));
    if (drive.state.auto) later(0);
  });
  $('drive-wifi').addEventListener('click', () => {
    drive.setWifiOnly(!isOn($('drive-wifi')));
    if (!drive.state.wifiOnly) later(0);
  });
  $('drive-restore').addEventListener('click', () => guard(pickDay));
  $('drive-cut').addEventListener('click', () => {
    if (!cut) {
      cut = true;
      return paint();
    }
    cut = false;
    guard(drive.disconnect);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) later(); });
  later();
}
