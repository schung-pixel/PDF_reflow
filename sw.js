// 앱 파일을 모두 저장해 인터넷 없이 열고, 다른 앱에서 공유한 PDF를 받는다.
import { VERSION, FILES, HASHES } from './sw-files.js';
import { receive } from './js/store.js';

const CACHE = `pdf-reflow-${VERSION}`;
// 글자 인식 파일은 커서 처음 쓸 때 받아 따로 둔다. 파일을 바꾸면 이름의 번호를 올린다.
const OCR = 'ocr-v1';
// 조선일보명조도 커서(23MB) 처음 고를 때 받는다.
const FONT = 'font-v1';

const hashOf = async (response) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await response.arrayBuffer()))]
  .slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');

// 이전 판에서 받아 둔 것 중 내용이 같은 파일은 옮겨 쓰고, 바뀐 것만 새로 받는다.
async function fill() {
  const cache = await caches.open(CACHE);
  const before = await Promise.all((await caches.keys()).filter((key) => key.startsWith('pdf-reflow-') && key !== CACHE).map((key) => caches.open(key)));
  const one = async (file) => {
    for (const old of before) {
      const hit = await old.match(file, { ignoreVary: true });
      if (hit && await hashOf(hit.clone()) === HASHES[file]) return cache.put(file, hit);
    }
    const res = await fetch(new Request(file, { cache: 'reload' }));
    if (!res.ok) throw new Error(`${file}: ${res.status}`);
    return cache.put(file, res);
  };
  // 한꺼번에 읽으면 메모리를 많이 써 몇 개씩 한다.
  for (let i = 0; i < FILES.length; i += 8) await Promise.all(FILES.slice(i, i + 8).map(one));
}

self.addEventListener('install', (e) => e.waitUntil(fill()));

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('pdf-reflow-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

// 공유받은 파일은 서버로 보내지 않고 이 기기에 넣은 뒤 앱을 연다.
async function share(request) {
  try {
    const files = (await request.formData()).getAll('pdf').filter((f) => f.size);
    await receive(files);
    return Response.redirect('./', 303);
  } catch (e) {
    console.error(e);
    return Response.redirect('./?shared=fail', 303);
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) return e.respondWith(share(e.request));
  if (e.request.method !== 'GET') return;
  const later = url.pathname.includes('/vendor/ocr/') ? OCR : url.pathname.includes('/vendor/chosun-myeongjo/') ? FONT : null;
  if (later) {
    return e.respondWith((async () => {
      const cache = await caches.open(later);
      const hit = await cache.match(e.request, { ignoreVary: true });
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) await cache.put(e.request, res.clone()).catch(console.error);
      return res;
    })());
  }
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreVary: true });
    return hit ?? fetch(e.request);
  })());
});
