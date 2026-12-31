// 구글 드라이브 자동 백업. 언제 무엇을 올리고 지울지는 여기서 정하고, 드라이브와 주고받는 일은 안드로이드가 맡는다.
// window.Android에 driveCall이 없으면(웹 앱, 이 기능이 없는 APK) 아무것도 하지 않는다.
//
// 안드로이드에 바라는 것:
//   driveCall(번호, 일, JSON)  끝나면 window.pdfDrive(번호, { value } 또는 { error, message })를 반드시 한 번 부른다.
//     답이 없으면 백업이 '저장 중'에 머문다. 통신에는 시간 제한을 두고, 계정 창을 닫으면 error: cancelled.
//     connect → { email }, disconnect, list → [{ id, created, props }] (휴지통 것은 뺌), download { id } → { path },
//     drop { path }, trash { id }, upload { name, folder, props } → { id, created, props }
//     created는 1970년부터의 밀리초 숫자다. 드라이브의 createdTime(글자)을 바꿔서 준다.
//   driveBegin(), driveChunk(base64)  upload 직전에 올릴 내용을 넘긴다.
//   driveNetwork()  'wifi' | 'mobile' | 'none'
//   error: offline, auth, account, quota, disabled, setup, server, 그 밖. (안드로이드 쪽은 android/…/Drive.java)
import * as store from './store.js';
import * as backup from './backup.js';
import { android } from './native.js';

export const available = !!android?.driveCall;

// ── 상태. 백업에 담기는 앱 설정과 따로 둔다. ──
// account, auto, wifiOnly, device, okAt, okDay, docs, days, pending, error, failSince, triedAt, told
const KEY = 'drive';
function read() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? {};
  } catch (e) {
    console.error(e);
    return {};
  }
}
export const state = read();
let changed = () => {};
function set(patch) {
  Object.assign(state, patch);
  localStorage.setItem(KEY, JSON.stringify(state)); // undefined인 값은 저장되지 않는다.
  changed();
}
export const watch = (fn) => { changed = fn; };

// 진행 중인 백업의 '몇 번째 / 모두'. 없으면 null.
export let progress = null;

const two = (n) => String(n).padStart(2, '0');
export const dayOf = (time) => {
  const d = new Date(time);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

// ── 안드로이드 연결 ──
const waiting = new Map();
let asked = 0;
if (available) {
  window.pdfDrive = (id, reply) => {
    const wait = waiting.get(id);
    if (!wait) return;
    waiting.delete(id);
    if (reply.error) wait.reject(Object.assign(new Error(reply.message ?? reply.error), { code: reply.error }));
    else wait.resolve(reply.value);
  };
}
const once = (op, args = {}) => new Promise((resolve, reject) => {
  const id = ++asked;
  waiting.set(id, { resolve, reject });
  android.driveCall(id, op, JSON.stringify(args));
});
const RETRY = [1000, 4000, 15000];
// 드라이브가 잠깐 바쁜 것(429, 5xx)은 간격을 늘려 다시 한다.
async function call(op, args) {
  for (let i = 0; ; i++) {
    try {
      return await once(op, args);
    } catch (e) {
      if (e.code !== 'server' || i >= RETRY.length) throw e;
      await new Promise((r) => setTimeout(r, RETRY[i]));
    }
  }
}

async function upload(blob, meta) {
  for (let i = 0; ; i++) {
    android.driveBegin();
    const step = 3 << 18; // 3의 배수라 조각마다 base64를 따로 풀 수 있다.
    for (let at = 0; at < blob.size; at += step) {
      const bytes = new Uint8Array(await blob.slice(at, at + step).arrayBuffer());
      let text = '';
      for (let j = 0; j < bytes.length; j += 0x8000) text += String.fromCharCode(...bytes.subarray(j, j + 0x8000));
      android.driveChunk(btoa(text));
    }
    try {
      return await once('upload', meta);
    } catch (e) {
      if (e.code !== 'server' || i >= RETRY.length) throw e;
      await new Promise((r) => setTimeout(r, RETRY[i]));
    }
  }
}

async function download(id) {
  const { path } = await call('download', { id });
  try {
    const res = await fetch(path);
    if (!res.ok) throw new Error('드라이브에서 받은 파일을 읽지 못했습니다.');
    return await res.blob();
  } finally {
    await call('drop', { path }).catch(console.error);
  }
}

export const network = () => android.driveNetwork?.() ?? 'wifi';

// ── 올리기 ──
async function sum(id) {
  let known = await store.sum(id);
  if (!known) {
    const blob = await store.data(id);
    if (!blob) return null;
    known = { sha256: await backup.hash(blob), size: blob.size };
    await store.saveSum(id, known);
  }
  return known;
}

const newest = (a, b) => b.created - a.created;
const notesIn = (files) => files.filter((f) => f.props.kind === 'notes').sort(newest);

const docsIn = (f) => Number(f.props.docs ?? 0);

// 날짜마다 마지막 것을 최근 7일, 달마다 첫 것을 최근 12달 남기고 나머지를 돌려준다. files는 이 폰의 주석 백업.
// 그날 마지막 것의 문서 수가 절반 아래로 줄었으면 가장 많던 것도 남긴다.
export function surplus(files) {
  const keep = new Set(), days = new Map(), first = new Map();
  for (const f of [...files].sort(newest)) {
    const day = days.get(f.props.day);
    if (!day) days.set(f.props.day, { last: f, most: f });
    else if (docsIn(f) > docsIn(day.most)) day.most = f;
    first.set(f.props.day.slice(0, 7), f.id); // 뒤에 오는 것이 더 이른 것
  }
  for (const { last, most } of [...days.values()].slice(0, 7)) {
    keep.add(last.id);
    if (docsIn(last) * 2 < docsIn(most)) keep.add(most.id);
  }
  for (const id of [...first.values()].slice(0, 12)) keep.add(id);
  return files.filter((f) => !keep.has(f.id));
}

// 다음 문서를 올려도 똑같이 실패할 것
const STOP = ['offline', 'auth', 'account', 'quota', 'disabled', 'setup'];

async function save() {
  if (network() === 'none' || !(await store.list()).length) return; // 빈 서재로는 올리지도 지우지도 않는다.
  set({ triedAt: Date.now() });
  const copy = await backup.make(false, () => {}, () => false, sum);
  const list = await backup.inspect(copy);
  const count = list.docs.length;
  if (!count) return; // 그 사이에 모두 지웠어도 빈 백업은 올리지 않는다.
  // 만든 시각과 앱 설정만 달라진 것은 같은 내용으로 본다.
  const digest = await backup.hash(new Blob([JSON.stringify([list.docs, list.settings.view])]));
  const remote = await call('list');
  const day = dayOf(Date.now());
  let mine = notesIn(remote).filter((f) => f.props.device === state.device);
  if (mine[0]?.props.sha256 !== digest) {
    const made = await upload(copy, {
      name: `Read_주석_${day}.${backup.EXTENSION}`,
      folder: 'notes',
      props: { kind: 'notes', device: state.device, day, sha256: digest, docs: String(count) },
    });
    mine = [made, ...mine];
  }
  // 새 백업을 올린 뒤에만 옛것을 버린다. 문서가 갑자기 절반 아래로 줄었으면 이번에는 두어 되돌릴 수 있게 한다.
  const old = count * 2 < (state.docs ?? 0) ? [] : surplus(mine);
  for (const f of old) await call('trash', { id: f.id });
  const gone = new Set(old.map((f) => f.id));
  const left = [...notesIn(remote).filter((f) => f.props.device !== state.device), ...mine.filter((f) => !gone.has(f.id))];

  // 문서는 한 번만 올린다. 다른 폰이 올린 같은 내용도 다시 올리지 않는다.
  const have = new Set(remote.filter((f) => f.props.kind === 'doc').map((f) => f.props.sha256));
  const rest = [];
  for (const record of await store.list()) {
    const sha256 = (await sum(record.id))?.sha256;
    if (!sha256 || have.has(sha256)) continue;
    have.add(sha256);
    rest.push({ record, sha256 });
  }
  // 주석은 저장됐다. 문서를 올리다 멈춰도 이것은 남긴다.
  set({ okAt: Date.now(), docs: count, days: new Set(left.map((f) => f.props.day)).size, pending: rest.length > 0 });
  let failed = null, waiting = false;
  for (const [i, { record, sha256 }] of rest.entries()) {
    // 도중에 Wi-Fi를 벗어날 수 있어 문서마다 본다. 남은 것은 pending으로 남는다.
    if (state.wifiOnly && network() !== 'wifi') { waiting = true; break; }
    progress = [i + 1, rest.length];
    changed();
    const blob = await store.data(record.id);
    if (!blob) continue; // 그 사이에 지운 문서
    try {
      await upload(blob, { name: record.name, folder: 'docs', props: { kind: 'doc', device: state.device, sha256 } });
    } catch (e) {
      // 서버 오류는 한 문서의 문제일 수도 있지만, 두 번째면 드라이브가 아픈 것으로 보고 멈춘다.
      if (STOP.includes(e.code) || (e.code === 'server' && failed?.code === 'server')) throw e;
      console.error(e);
      failed = e; // 이 문서만의 문제일 수 있어 나머지는 올린다.
    }
  }
  if (failed) throw failed;
  set({ okDay: day, pending: waiting, error: undefined, failSince: undefined });
}

let running = null;
export const busy = () => !!running;
// 지금 백업한다. 실패는 상태(error)에 남긴다. 연결이 없는 것은 실패로 치지 않는다.
export function run() {
  return (running ??= save().catch((e) => {
    console.error(e);
    if (e.code === 'offline') return;
    set({ error: e.code ?? (e.name === 'QuotaExceededError' ? 'phone' : 'other'), failSince: state.failSince ?? Date.now() });
  }).finally(() => {
    running = null;
    progress = null;
    changed();
  }));
}

const HOUR = 3600 * 1000;
// 다시 연결해야 풀리는 것
export const RELINK = ['auth', 'account'];
// 저절로 백업할 때인지. 하루 한 번이고, Wi-Fi를 기다리던 문서는 올릴 수 있게 되면 한 번 더 한다.
export function due(now = Date.now()) {
  if (!available || !state.account || !state.auto || RELINK.includes(state.error)) return false;
  if (state.error && now - (state.triedAt ?? 0) < HOUR) return false;
  if (network() === 'none') return false;
  return state.okDay !== dayOf(now) || (!!state.pending && (!state.wifiOnly || network() === 'wifi'));
}

// 서재에서 하루 한 번 알릴 일이 있으면 true. 다시 연결해야 하면 바로, 그 밖에는 사흘 넘게 실패했을 때.
export function mustTell(now = Date.now()) {
  if (!available || !state.account || !state.auto || !state.error) return false;
  if (!RELINK.includes(state.error) && now - state.failSince < 72 * HOUR) return false;
  if (state.told === dayOf(now)) return false;
  set({ told: dayOf(now) });
  return true;
}

// ── 연결 ──
// 연결하고, 드라이브에 있는 주석 백업을 최근 것부터 돌려준다.
export async function connect() {
  const { email } = await call('connect');
  const found = await saved(); // 목록까지 읽어야 연결한 것으로 친다. 아니면 새 폰에서 복원을 묻지 못한다.
  // 다른 계정으로 바꾸면 앞 계정에 저장한 기록은 버린다.
  if (state.account && state.account !== email) set({ okAt: undefined, okDay: undefined, docs: undefined, pending: undefined });
  set({
    account: email, auto: state.auto ?? true, wifiOnly: state.wifiOnly ?? true, device: state.device ?? crypto.randomUUID(),
    days: new Set(found.map((f) => f.props.day)).size, error: undefined, failSince: undefined, triedAt: undefined,
  });
  return found;
}

export async function disconnect() {
  await call('disconnect');
  // 드라이브의 백업은 지우지 않는다. 다시 연결해도 같은 폰으로 이어 가게 device는 남긴다.
  set({
    account: undefined, okAt: undefined, okDay: undefined, docs: undefined, days: undefined,
    pending: undefined, error: undefined, failSince: undefined, triedAt: undefined, told: undefined,
  });
}

export const setAuto = (auto) => set({ auto });
export const setWifiOnly = (wifiOnly) => set({ wifiOnly });

// ── 복원 ──
// 복원할 수 있는 주석 백업, 새것부터. 폰과 날짜마다 마지막 것 하나.
// 그것의 문서 수가 절반 아래로 줄었으면 그날 가장 많던 것도 보여 준다.
export async function saved() {
  const days = new Map();
  for (const f of notesIn(await call('list'))) {
    const key = `${f.props.device}/${f.props.day}`, day = days.get(key);
    if (!day) days.set(key, { last: f, most: f });
    else if (docsIn(f) > docsIn(day.most)) day.most = f;
  }
  return [...days.values()].flatMap(({ last, most }) => (docsIn(last) * 2 < docsIn(most) ? [last, most] : [last])).sort(newest);
}

export async function open(entry) {
  const file = await download(entry.id);
  return backup.inspect(file);
}

const BATCH = 100e6;
// 없는 문서만 받아 100MB 안팎씩 묶어 되돌린다. 이름과 크기가 같은 문서는 한 묶음에 둔다.
export async function restore(list, replace, say, ready) {
  const remote = new Map((await call('list')).filter((f) => f.props.kind === 'doc').map((f) => [f.props.sha256, f.id]));
  const here = new Map(), sizes = new Set(list.docs.map((d) => d.file?.size));
  for (const r of await store.list()) {
    if (!sizes.has(r.size)) continue;
    const known = await sum(r.id);
    if (known) here.set(known.sha256, r.id);
  }
  const groups = new Map();
  for (const doc of list.docs) {
    const key = `${doc.record.size}/${store.nameKey(doc.record.name)}`;
    groups.set(key, [...(groups.get(key) ?? []), doc]);
  }
  const batches = [[]];
  let bytes = 0;
  for (const group of groups.values()) {
    const size = group.reduce((n, d) => n + (d.file && !here.has(d.file.sha256) ? d.file.size : 0), 0);
    if (bytes && bytes + size > BATCH) {
      batches.push([]);
      bytes = 0;
    }
    batches.at(-1).push(...group);
    bytes += size;
  }
  const total = { ids: [], added: 0, changed: 0, skipped: 0 };
  let at = 0;
  for (const docs of batches) {
    const blobs = [];
    for (const doc of docs) {
      say(++at, list.docs.length);
      const sha = doc.file?.sha256;
      blobs.push(here.has(sha) ? await store.data(here.get(sha)) : remote.has(sha) ? await download(remote.get(sha)) : null);
    }
    const file = backup.assemble(list, docs, blobs);
    const done = await backup.restore(file, await backup.inspect(file), replace, () => {}, ready);
    total.ids.push(...done.ids);
    total.added += done.added;
    total.changed += done.changed;
    total.skipped += done.skipped;
  }
  return total;
}
