// 서재를 파일 하나로 묶고 다시 푼다. 문서가 커도 한 번에 한 문서만 메모리에 올린다.
// 모양: 'PDFRBAK1' + 목록 길이(4바이트) + 목록(JSON) + 문서들을 차례로 이어 붙인 것.
import * as store from './store.js';
import { app, view, setApp, setView } from './settings.js';

const MAGIC = 'PDFRBAK1';
export const EXTENSION = 'rbak';

export const hash = async (blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');

const pack = (body, parts) => {
  const list = new TextEncoder().encode(JSON.stringify(body));
  const length = new DataView(new ArrayBuffer(4));
  length.setUint32(0, list.length);
  return new Blob([MAGIC, length, list, ...parts], { type: 'application/octet-stream' });
};

// say(n, total)은 진행을 알린다. 그만뒀으면(stopped) null.
// sum(id)을 주면 문서를 담지 않고 지문과 크기(file)만 적는다. 문서를 따로 올리는 드라이브 백업에 쓴다.
export async function make(withFiles, say, stopped, sum) {
  // 추가한 순서대로 담아야 되돌린 뒤에도 '추가 날짜' 정렬이 같다.
  const records = (await store.list()).sort((a, b) => a.id - b.id);
  const docs = [], parts = [];
  for (const [i, { id, ...record }] of records.entries()) {
    if (stopped()) return null;
    say(i + 1, records.length);
    const doc = { record };
    const file = sum && await sum(id);
    if (file) doc.file = file;
    if (withFiles) {
      const blob = await store.data(id);
      if (blob) {
        Object.assign(doc, { size: blob.size, sha256: await hash(blob) });
        parts.push(blob); // 이어 붙일 때 내용을 메모리에 복사하지 않는다.
      }
    }
    docs.push(doc);
  }
  return pack({ version: 1, made: Date.now(), settings: { app, view }, docs }, parts);
}

// 따로 받은 문서를 목록에 이어 붙여 문서가 담긴 백업으로 만든다. blobs[i]는 docs[i]의 문서이고 없으면 비운다.
export function assemble(list, docs, blobs) {
  const parts = [];
  const out = docs.map(({ at, size, sha256, ...doc }, i) => {
    const blob = blobs[i];
    if (!blob) return doc;
    parts.push(blob);
    return { ...doc, size: blob.size, sha256: doc.file.sha256 };
  });
  return pack({ ...list, docs: out }, parts);
}

const broken = () => new Error('백업 파일이 아니거나 깨졌습니다.');
const isList = (v) => v === undefined || (Array.isArray(v) && v.every((x) => x && typeof x === 'object'));

// 목록을 읽고 모양과 길이를 확인한다. 아직 아무것도 쓰지 않는다.
export async function inspect(file) {
  const top = await file.slice(0, 12).arrayBuffer();
  if (top.byteLength < 12 || new TextDecoder().decode(top.slice(0, 8)) !== MAGIC) throw broken();
  const length = new DataView(top).getUint32(8);
  let list;
  try {
    list = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.slice(12, 12 + length).arrayBuffer()));
  } catch (e) {
    console.error(e);
    throw broken();
  }
  if (list?.version > 1) throw new Error('더 새로운 앱에서 만든 백업입니다. 앱을 새로 설치해 주세요.');
  if (list?.version !== 1 || !Number.isFinite(list.made) || !Array.isArray(list.docs)) throw broken();
  let at = 12 + length;
  for (const doc of list.docs) {
    const r = doc?.record;
    if (typeof r?.name !== 'string' || !Number.isFinite(r.size) || !isList(r.notes) || !isList(r.bookmarks)) throw broken();
    if (doc.size === undefined) continue;
    if (!Number.isInteger(doc.size) || doc.size < 0 || typeof doc.sha256 !== 'string') throw broken();
    doc.at = at;
    at += doc.size;
  }
  if (at !== file.size) throw broken();
  return list;
}

export const summary = (list) => ({
  made: list.made,
  docs: list.docs.length,
  notes: list.docs.reduce((n, d) => n + (d.record.notes?.length ?? 0), 0),
  files: list.docs.filter((d) => d.size !== undefined).length,
});

const sorted = (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v);
// 번호, 색, 묶음 번호, 고친 시각을 뺀 내용. 색을 다시 고르면 항목 순서가 바뀌어 순서도 맞춘다.
const content = ({ id, color, group, edited, ...rest }) => JSON.stringify(rest, sorted);
const free = (taken, base) => {
  let name = base;
  for (let n = 1; taken.has(name); n++) name = `${base}-${n}`;
  return name;
};

// 양쪽 것을 합친다. 번호가 같은 것은 나중에 고친 쪽 하나만 남기고, 이 폰에서 지운 것(gone)은 되살리지 않는다.
// 고친 시각이 양쪽 다 없는데 내용이 다르면(이전 앱에서 고친 것) 어느 쪽이 새것인지 몰라 번호를 새로 붙여 둘 다 남긴다.
function union(mine = [], theirs = [], gone = {}) {
  const out = [...mine], seen = new Set(mine.map(content)), ids = new Set(mine.map((x) => x.id));
  const groups = new Set(mine.map((x) => x.group).filter(Boolean)), renamed = new Map();
  const at = new Map(mine.map((x, i) => [x.id, i]));
  for (const x of theirs) {
    if (gone[x.id] > (x.edited ?? 0)) continue;
    const i = at.get(x.id);
    if (i !== undefined && out[i].page === x.page) {
      const old = out[i], same = content(old) === content(x);
      if ((x.edited ?? 0) > (old.edited ?? 0)) out[i] = { ...x, ...(old.group ? { group: old.group } : {}) };
      if (same || old.edited || x.edited) continue;
    }
    if (seen.has(content(x))) continue;
    const next = { ...x, id: free(ids, x.id) };
    // 두 쪽에 걸친 주석은 묶음 번호가 같다. 이 폰 것과 겹치면 새로 묶어야 따로 고치고 지운다.
    if (x.group && groups.has(x.group)) {
      if (!renamed.has(x.group)) renamed.set(x.group, free(groups, x.group));
      next.group = renamed.get(x.group);
    }
    ids.add(next.id);
    seen.add(content(x));
    out.push(next);
  }
  return out;
}

// 막 추가해 첫머리에 있는 것은 읽은 것으로 치지 않는다.
const atStart = (p) => !p || (p.page <= 1 && !p.i && !(p.f > 0.05) && !p.end);

// 같은 문서가 이 폰에 있을 때. replace면 주석과 책갈피를 백업 것으로 바꾸고, 아니면 모두 남긴다.
// 읽던 곳은 더 나중에 연 쪽을 따르되 첫머리인 쪽은 지고, 바꾼 이름과 읽음 표시는 이 폰에 없을 때만 가져온다.
function merged(old, record, replace) {
  // 지운 기록: 덮어쓰기는 백업의 것을 따르고, 합치기는 양쪽을 모은다.
  const gone = { ...record.gone };
  if (!replace) for (const [id, time] of Object.entries(old.gone ?? {})) gone[id] = Math.max(time, gone[id] ?? 0);
  const theirs = !atStart(record.pos) && (atStart(old.pos) || (record.opened ?? 0) > (old.opened ?? 0));
  const next = {
    ...record, ...old,
    notes: replace ? record.notes ?? [] : union(old.notes, record.notes, old.gone),
    bookmarks: replace ? record.bookmarks ?? [] : union(old.bookmarks, record.bookmarks, old.gone),
    pos: theirs ? record.pos : old.pos ?? record.pos,
    opened: Math.max(old.opened ?? 0, record.opened ?? 0),
  };
  if (!next.pos) delete next.pos;
  for (const x of [...next.notes, ...next.bookmarks]) delete gone[x.id];
  if (Object.keys(gone).length) next.gone = gone;
  else delete next.gone;
  return next;
}

const keyOf = (r) => `${r.size}/${store.nameKey(r.name)}`;

// 백업의 문서가 이 폰의 어느 것인지 찾는다. 파일이 담겨 있으면 내용이 같아야 하고, 없으면 이름과 크기가
// 같은 것 중에서 PDF 지문과 쪽 수로 고른다. 이 폰에 하나뿐인데 백업에 같은 문서가 둘이면 둘 다 거기에 합친다.
async function matcher(here) {
  const all = new Map(), used = new Map(), hashes = new Map(); // used: 이 폰 문서 id → 그것을 고른 기록의 이름
  for (const r of [...here].sort((a, b) => a.id - b.id)) all.set(keyOf(r), [...(all.get(keyOf(r)) ?? []), r]);
  const hashOf = async (id) => {
    if (!hashes.has(id)) {
      const blob = await store.data(id);
      hashes.set(id, blob ? await hash(blob) : null);
    }
    return hashes.get(id);
  };
  const fits = (a, b) => !(a && b && a !== b); // 한쪽에 없으면 다르다고 할 수 없다.
  return async (record, doc) => {
    const named = all.get(keyOf(record)) ?? [], same = [];
    for (const r of named) {
      if (doc.size !== undefined ? await hashOf(r.id) === doc.sha256 : record.fingerprint && r.fingerprint === record.fingerprint) same.push(r);
    }
    let found = same.find((r) => !used.has(r.id)) ?? same[0];
    if (!found && doc.size === undefined) {
      const near = named.filter((r) => fits(r.fingerprint, record.fingerprint) && fits(r.pages, record.pages));
      // 이름의 풀어쓰기만 다른 기록(EPUB은 지문이 없다)은 이미 고른 문서에 함께 합친다.
      found = near.find((r) => !used.has(r.id)) ?? near.find((r) => used.get(r.id) !== record.name);
    }
    if (found) used.set(found.id, record.name);
    return found?.id;
  };
}

// 문서를 모두 확인한 다음에 한꺼번에 쓴다. 어디서 실패하든 서재는 그대로다.
export async function restore(file, list, replace, say, ready) {
  for (const [i, doc] of list.docs.entries()) {
    say(i + 1, list.docs.length);
    if (doc.size !== undefined && await hash(file.slice(doc.at, doc.at + doc.size)) !== doc.sha256) throw broken();
  }
  await ready?.(); // 열린 문서를 닫는 일처럼 쓰기 직전에 할 일.
  const here = await store.list();
  const match = await matcher(here);
  const added = [], changed = [];
  let skipped = 0;
  for (const doc of list.docs) {
    const { record, size, at } = doc;
    const { id: _, ...rest } = record;
    const id = await match(rest, doc);
    const same = id !== undefined && changed.find((c) => c.id === id);
    // 같은 문서에 두 번 합칠 때는 한 번의 고침으로 잇는다. 뒤의 것이 앞의 것을 지우지 않게 모두 남긴다.
    if (same) {
      const before = same.next;
      same.next = (old) => merged(before(old), rest, false);
    } else if (id !== undefined) changed.push({ id, next: (old) => merged(old, rest, replace) });
    else if (size !== undefined) {
      const epub = new Uint8Array(await file.slice(at, at + 2).arrayBuffer()).join() === '80,75';
      added.push({ record: rest, blob: file.slice(at, at + size, epub ? 'application/epub+zip' : 'application/pdf') });
    } else skipped++;
  }
  const ids = await store.restore(added, changed);
  // 설정은 새 폰(빈 서재)에서만 가져온다. 쓰던 폰의 설정은 바꾸지 않는다.
  if (!here.length) {
    const known = (mine, theirs) => Object.fromEntries(Object.keys(mine).filter((k) => theirs && k in theirs).map((k) => [k, theirs[k]]));
    setApp(known(app, list.settings?.app));
    setView(known(view, list.settings?.view));
  }
  return { ids, added: added.length, changed: changed.length, skipped };
}
