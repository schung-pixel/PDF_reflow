// 연 PDF와 읽던 위치를 이 기기의 IndexedDB에만 둔다. 서비스 워커도 함께 쓴다.
const NAME = 'pdf-reflow';
let opening;

const db = () => (opening ??= new Promise((resolve, reject) => {
  const req = indexedDB.open(NAME, 1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true }); // 이름, 크기, 읽던 곳
    req.result.createObjectStore('data'); // id → PDF
    req.result.createObjectStore('inbox', { autoIncrement: true }); // 공유받아 아직 안 연 것
  };
  req.onsuccess = () => {
    // 브라우저가 연결을 닫으면 다음 일에서 다시 연다.
    req.result.onclose = req.result.onversionchange = () => { req.result.close(); opening = null; };
    resolve(req.result);
  };
  req.onerror = () => { opening = null; reject(req.error); };
}));

// 끊긴 연결 때문일 수 있는 실패는 새로 이어 한 번 더 한다. 실패한 거래는 아무것도 쓰지 않았으므로 다시 해도 된다.
const LOST = ['InvalidStateError', 'UnknownError', 'AbortError', 'TransactionInactiveError'];
const again = (run) => run().catch((e) => {
  if (e && !LOST.includes(e.name)) throw e;
  opening = null;
  return run();
});

const tx = (stores, mode, work) => again(async () => {
  const t = (await db()).transaction(stores, mode);
  const result = work((name) => t.objectStore(name));
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(result?.result);
    t.onerror = t.onabort = () => reject(t.error);
  });
});

export const list = async () => (await tx(['files'], 'readonly', (s) => s('files').getAll())).sort((a, b) => b.opened - a.opened);
export const get = (id) => tx(['files'], 'readonly', (s) => s('files').get(id));
export const data = (id) => tx(['data'], 'readonly', (s) => s('data').get(id));
// 지운 파일이 늦게 온 저장으로 되살아나지 않게, 있을 때만 고친다.
const update = (id, next) => tx(['files'], 'readwrite', (s) => {
  const req = s('files').get(id);
  req.onsuccess = () => { if (req.result) s('files').put(next(req.result)); };
});
// 읽던 곳을 저장할 때 주석은 건드리지 않는다. 다른 창의 낡은 기록이 덮어쓸 수 있다.
export const save = (file) => update(file.id, (old) => {
  const next = { ...file, notes: old.notes, bookmarks: old.bookmarks };
  if (old.gone) next.gone = old.gone;
  else delete next.gone;
  return next;
});
// 서재에서 고친 것(이름, 읽음 표시). 값이 undefined인 것은 지운다.
export const edit = (id, patch) => update(id, (old) => {
  const next = { ...old, ...patch };
  for (const key of Object.keys(patch)) if (patch[key] === undefined) delete next[key];
  return next;
});
// 주석은 저장된 목록에 이번 변경(추가, 수정, 삭제)만 적용한다.
// 백업을 합칠 때 쓰도록 고친 시각(edited)과 지운 것의 번호(gone)를 남긴다.
const editList = (key) => (id, mutate) => update(id, (old) => {
  const before = old[key] ?? [], now = Date.now(), gone = { ...old.gone };
  const was = new Map(before.map((x) => [x.id, x]));
  const after = mutate(before).map((x) => {
    const b = was.get(x.id);
    return b && (b.comment !== x.comment || b.kind !== x.kind || b.color !== x.color) ? { ...x, edited: now } : x;
  });
  const kept = new Set(after.map((x) => x.id));
  for (const x of before) if (!kept.has(x.id)) gone[x.id] = now;
  for (const x of kept) delete gone[x];
  const next = { ...old, [key]: after, gone };
  if (!Object.keys(gone).length) delete next.gone;
  return next;
});
export const editNotes = editList('notes');
export const editBookmarks = editList('bookmarks');
// 서재에 보이는 첫 쪽 그림과 표지. 문서와 같은 곳(data)에 'cover-<id>'로 둔다.
const coverKey = (id) => `cover-${id}`;
export const covers = async () => new Map((await tx(['data'], 'readonly', (s) => s('data').getAll(IDBKeyRange.bound('cover-', 'cover-\uffff')))).map((c) => [c.id, c]));
// 그 사이에 지운 문서에는 저장하지 않는다.
export const saveCover = (cover) => tx(['files', 'data'], 'readwrite', (s) => {
  const req = s('files').get(cover.id);
  req.onsuccess = () => { if (req.result) s('data').put(cover, coverKey(cover.id)); };
});
// 본문 검색에 쓰는 글도 같은 곳에 'text-<id>'로 둔다.
const textKey = (id) => `text-${id}`;
export const text = (id) => tx(['data'], 'readonly', (s) => s('data').get(textKey(id)));
export const saveText = (id, pages) => tx(['files', 'data'], 'readwrite', (s) => {
  const req = s('files').get(id);
  req.onsuccess = () => { if (req.result) s('data').put(pages, textKey(id)); };
});
export const dropText = (id) => tx(['data'], 'readwrite', (s) => s('data').delete(textKey(id)));
// 문서의 지문(sha256)과 크기. 문서는 바뀌지 않으므로 한 번만 계산해 'sum-<id>'로 둔다.
const sumKey = (id) => `sum-${id}`;
export const sum = (id) => tx(['data'], 'readonly', (s) => s('data').get(sumKey(id)));
export const saveSum = (id, value) => tx(['files', 'data'], 'readwrite', (s) => {
  const req = s('files').get(id);
  req.onsuccess = () => { if (req.result) s('data').put(value, sumKey(id)); };
});
// 리플로우 분석 결과(js/reflow/document.js)는 'prep-<id>'로 둔다. 지워도 다시 만들 수 있다.
const prepKey = (id) => `prep-${id}`;
export const prep = (id) => tx(['data'], 'readonly', (s) => s('data').get(prepKey(id)));
export const savePrep = (id, value) => tx(['files', 'data'], 'readwrite', (s) => {
  const req = s('files').get(id);
  req.onsuccess = () => { if (req.result) s('data').put(value, prepKey(id)); };
});
export const remove = (id) => tx(['files', 'data'], 'readwrite', (s) => {
  s('files').delete(id);
  for (const key of [id, coverKey(id), textKey(id), sumKey(id), prepKey(id)]) s('data').delete(key);
});

// 맥에서 만든 한글 파일 이름은 자모가 풀려 있어(NFD), 같은 이름도 다르게 보일 수 있다.
export const nameKey = (name) => name.normalize('NFC');
const STEP = 1 << 20;
async function sameBytes(a, b) {
  if (a.size !== b.size) return false;
  for (let at = 0; at < a.size; at += STEP) {
    const [x, y] = await Promise.all([a.slice(at, at + STEP).arrayBuffer(), b.slice(at, at + STEP).arrayBuffer()]);
    if (indexedDB.cmp(x, y) !== 0) return false;
  }
  return true;
}

// 이름, 크기, 내용이 모두 같으면 이미 있는 것을 돌려준다. 이름과 크기만 같은 것은 다른 문서다.
// Word 파일에서 바꾼 PDF는 바꿀 때마다 내용이 조금씩 달라, 원래 파일의 지문(source)이 같으면 같은 문서다.
export async function add(blob, name, source) {
  for (const f of await list()) {
    if (source && f.source === source) return { id: f.id, fresh: false };
    if (f.size !== blob.size || nameKey(f.name) !== nameKey(name)) continue;
    const old = await data(f.id);
    if (old && await sameBytes(old, blob)) return { id: f.id, fresh: false };
  }
  const bytes = await blob.arrayBuffer();
  const type = new Uint8Array(bytes, 0, 2).join() === '80,75' ? 'application/epub+zip' : 'application/pdf';
  return again(async () => {
    const t = (await db()).transaction(['files', 'data'], 'readwrite');
    const req = t.objectStore('files').add({ name: nameKey(name), size: blob.size, opened: Date.now(), ...(source && { source }) });
    req.onsuccess = () => t.objectStore('data').add(new Blob([bytes], { type }), req.result);
    return new Promise((resolve, reject) => {
      t.oncomplete = () => resolve({ id: req.result, fresh: true });
      t.onerror = t.onabort = () => reject(t.error);
    });
  });
}

// 백업에서 되돌린다. 한 번에 모두 쓰거나, 하나도 쓰지 않는다. 새로 넣은 문서의 id를 돌려준다.
export async function restore(added, changed) {
  const t = (await db()).transaction(['files', 'data'], 'readwrite');
  const files = t.objectStore('files'), data = t.objectStore('data');
  const ids = [];
  const done = new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(ids);
    t.onerror = t.onabort = () => reject(t.error ?? new Error('저장하지 못했습니다.'));
  });
  try {
    for (const { record, blob } of added) {
      const req = files.add(record);
      req.onsuccess = () => { data.put(blob, req.result); ids.push(req.result); };
    }
    for (const { id, next } of changed) {
      const req = files.get(id);
      req.onsuccess = () => { if (req.result) files.put({ ...next(req.result), id }); };
    }
  } catch (e) {
    done.catch(() => {});
    t.abort();
    throw e;
  }
  return done;
}

export const receive = (files) => tx(['inbox'], 'readwrite', (s) => files.forEach((f) => s('inbox').add({ name: f.name, blob: f })));

// 공유받은 것은 저장에 성공한 뒤에 하나씩 지운다. 중간에 꺼져도 잃지 않는다.
export async function inbox() {
  let values, keys;
  await tx(['inbox'], 'readonly', (s) => { values = s('inbox').getAll(); keys = s('inbox').getAllKeys(); });
  return values.result.map((v, i) => ({ ...v, key: keys.result[i] }));
}
export const removeInbox = (key) => tx(['inbox'], 'readwrite', (s) => s('inbox').delete(key));
// 넣기를 시작한 횟수. 넣다가 앱이 죽으면 남아 있다.
const setTries = (key, next) => tx(['inbox'], 'readwrite', (s) => {
  const req = s('inbox').get(key);
  req.onsuccess = () => { if (req.result) s('inbox').put({ ...req.result, tries: next(req.result.tries ?? 0) }, key); };
});
export const tryInbox = (key) => setTries(key, (n) => n + 1);
export const untryInbox = (key) => setTries(key, () => 0);
