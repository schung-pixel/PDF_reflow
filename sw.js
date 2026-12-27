// 앱 파일을 모두 저장해 인터넷 없이 열고, 다른 앱에서 공유한 PDF를 받는다.
import { VERSION, FILES } from './sw-files.js';
import { receive } from './js/store.js';

const CACHE = `pdf-reflow-${VERSION}`;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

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
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreVary: true });
    return hit ?? fetch(e.request);
  })());
});
